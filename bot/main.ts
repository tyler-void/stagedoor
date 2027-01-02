#!/usr/bin/env bun
// mini-monster: the always-on half of stagedoor. The CLI makes one-off changes to a server; this
// bot runs the features that need someone there all the time: café ranks from voice and chat,
// voice rooms, game roles, the best-brews board, the greeter, /order and the customer of the day.
//
//   DISCORD_TOKEN   the bot's token (required)
//   BOT_CONFIG      its settings file (default config/bot.json); reread when it changes
//   DATA_DIR        where it keeps bot.sqlite (default data)

import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client, Events, GatewayIntentBits, MessageFlags, Partials } from "discord.js";
import { type BotConfig, inScope, parseConfig, scopeToChannels } from "./config.ts";
import type { Ctx, Feature } from "./context.ts";
import { achievements } from "./features/achievements.ts";
import { barista } from "./features/barista.ts";
import { beans } from "./features/beans.ts";
import { bestBrews } from "./features/bestBrews.ts";
import { cafe } from "./features/cafe.ts";
import { drinks, menuOf } from "./features/drinks.ts";
import { evening } from "./features/evening.ts";
import { gameRoles } from "./features/gameRoles.ts";
import { hours } from "./features/hours.ts";
import { lastOutFeature } from "./features/lastOut.ts";
import { nicknames } from "./features/nicknames.ts";
import { notebook } from "./features/notebook.ts";
import { polls } from "./features/polls.ts";
import { roomLine } from "./features/roomLine.ts";
import { rooms } from "./features/rooms.ts";
import { scarf } from "./features/scarf.ts";
import { status } from "./features/status.ts";
import { tab } from "./features/tab.ts";
import { table } from "./features/table.ts";
import { valorant } from "./features/valorant.ts";
import { wrapped } from "./features/wrapped.ts";
import { Store } from "./store.ts";
import { t } from "./words.ts";

const FEATURES: Feature[] = [beans, achievements, rooms, gameRoles, bestBrews, cafe, nicknames, valorant, barista, table, scarf, wrapped, evening, polls, status, tab, drinks, lastOutFeature, roomLine, hours, notebook];

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Set DISCORD_TOKEN (the bot's token).");
  process.exit(1);
}
const configPath = process.env.BOT_CONFIG ?? "config/bot.json";
const dataDir = process.env.DATA_DIR ?? "data";
mkdirSync(dataDir, { recursive: true });

/** The settings, fenced in for a test bot; the notes say what the fence switched off. */
function readConfig(): BotConfig {
  const unscoped = parseConfig(JSON.parse(readFileSync(configPath, "utf8")), { scope: false });
  if (!unscoped.onlyChannels.length) return unscoped;
  const { config: scoped, notes } = scopeToChannels(unscoped);
  log(`test bot: only in ${scoped.onlyChannels.join(", ")}${scoped.commandPrefix ? `, commands /${scoped.commandPrefix}…` : ""}${notes.length ? `; switched off: ${notes.join(", ")}` : ""}`);
  return scoped;
}
let config: BotConfig;
try {
  config = readConfig();
} catch (err) {
  console.error(`${configPath}: ${(err as Error).message}`);
  process.exit(1);
}

const store = new Store(join(dataDir, "bot.sqlite"));
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessageReactions,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.Channel],
});

const ctx: Ctx = {
  client: client as Client<true>,
  store,
  config: () => config,
  guild() {
    const g = client.guilds.cache.get(config.guildId);
    if (!g) throw new Error(`the bot isn't in server ${config.guildId}`);
    return g;
  },
  log,
  now: () => new Date(),
  refreshCommands: () => registerCommands(),
};

/** Registers this server's slash commands (a bulk overwrite: commands no feature offers go away). */
async function registerCommands() {
  menuOf(ctx); // /order lists the members' drinks too
  // A test bot's commands carry its prefix (/dev-ask), so they never sit next to the real ones under the same name.
  const commands = FEATURES.flatMap((f) => f.commands?.(config) ?? []).map((c) => ({ ...c, name: `${config.commandPrefix}${c.name}`.slice(0, 32) }));
  await ctx.guild().commands.set(commands);
  log(`commands: ${commands.map((c) => `/${c.name}`).join(" ") || "(none)"}`);
}

async function syncAll() {
  await registerCommands();
  for (const f of FEATURES) await f.sync?.(ctx).catch((err) => log(`${f.name}: ${(err as Error).message}`));
}

for (const f of FEATURES) f.attach?.(ctx);

client.on(Events.InteractionCreate, async (i) => {
  if (i.guildId !== config.guildId) return;
  const parentId = i.channel && "parentId" in i.channel ? i.channel.parentId : null;
  if (!inScope(config, i.channelId, parentId)) {
    if (i.isRepliable()) await i.reply({ content: t(config, "🧪 This is a test bot: it only works in {channels}.", { channels: config.onlyChannels.map((id) => `<#${id}>`).join(", ") }), flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  try {
    if (i.isChatInputCommand()) {
      const name = config.commandPrefix && i.commandName.startsWith(config.commandPrefix) ? i.commandName.slice(config.commandPrefix.length) : i.commandName;
      const run = FEATURES.find((f) => f.command?.[name])?.command?.[name] ?? FEATURES.map((f) => f.named?.(config, name)).find(Boolean);
      if (run) await run(ctx, i);
    } else if (i.isButton()) {
      const [prefix, value = ""] = i.customId.split(/:(.*)/s);
      const f = FEATURES.find((x) => x.button?.prefix === prefix);
      if (f?.button) await f.button.run(ctx, i, value);
    } else if (i.isModalSubmit()) {
      const [prefix, value = ""] = i.customId.split(/:(.*)/s);
      await FEATURES.find((x) => x.modal?.prefix === prefix)?.modal?.run(ctx, i, value);
    }
  } catch (err) {
    log(`interaction ${i.isChatInputCommand() ? `/${i.commandName}` : i.id}: ${(err as Error).message}`);
    if (i.isRepliable() && !i.replied && !i.deferred) await i.reply({ content: t(config, "Something spilled behind the counter. Try again in a moment."), flags: MessageFlags.Ephemeral }).catch(() => {});
  }
});

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  for (const f of FEATURES) await f.everyMinute?.(ctx).catch((err) => log(`${f.name}: ${(err as Error).message}`));
  ticking = false;
}

// The settings file is checked every 5 seconds (polling also works through a container's mount).
let configStamp = statSync(configPath).mtimeMs;
setInterval(async () => {
  let stamp: number;
  try {
    stamp = statSync(configPath).mtimeMs;
  } catch {
    return;
  }
  if (stamp === configStamp) return;
  configStamp = stamp;
  try {
    const next = readConfig();
    if (next.guildId !== config.guildId) throw new Error("guildId can't change while running; restart the bot");
    config = next;
    log("config: reloaded");
    await syncAll();
  } catch (err) {
    log(`config: kept the old settings: ${(err as Error).message}`);
  }
}, 5000);

client.once(Events.ClientReady, async (ready) => {
  try {
    const guild = ctx.guild();
    await guild.members.fetch();
    log(`ready as ${ready.user.tag} in ${guild.name} (${guild.memberCount} members)`);
    await syncAll();
  } catch (err) {
    log(`startup: ${(err as Error).message}`);
  }
  setInterval(tick, 60_000);
  // The deployer waits for this line before it calls a deploy good.
  log(`running; press Ctrl+C to stop${process.env.DEPLOY_SHA ? ` (commit ${process.env.DEPLOY_SHA.slice(0, 7)})` : ""}`);
});

async function shutdown(signal: string) {
  log(`${signal}: closing`);
  await client.destroy();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await client.login(token);
