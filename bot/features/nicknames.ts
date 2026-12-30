// The nickname ladder: once a day every member's nickname becomes the format ("đẹp trai {n}") with
// their place on the leaderboard: 1 for the most beans in the last `windowDays`, then the next, and
// everyone without activity after them in random order. The server owner (whom no bot can rename),
// bots and `exclude` are left alone; `pinned` members keep a fixed number (or the last one).
//
// Members can leave the ladder themselves, either by giving themselves a nickname that isn't a ladder
// name or with `/<command> off` (which also gives their own nickname back), and come back by naming
// themselves "đẹp trai …" again or with `/<command> on`. Each member's own nickname is saved before
// the first change and put back when the feature is switched off or they're excluded, unless they've
// chosen a new one since.

import { Events, type GuildMember, MessageFlags, SlashCommandBuilder } from "discord.js";
import type { BotConfig } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { climb, dayKey, daysBefore, hourIn, isLadderNick, ladder, ladderNick, looksLikeLadder } from "../logic.ts";
import { t } from "../words.ts";

const ORIGINALS = "nicknames.originals";
const OPTED_OUT = "nicknames.optout";
const NUMBERS = "nicknames.numbers";

/** The settings a run depends on: when they change, the ladder is redone the same day. */
const fingerprint = (n: BotConfig["nicknames"]) =>
  JSON.stringify([n.format, n.windowDays, [...n.exclude].sort(), Object.entries(n.pinned).sort()]);

let busy = false;
/** Members the bot is renaming right now, so its own changes aren't taken for a member's choice. */
const renaming = new Set<string>();

function read<T>(ctx: Ctx, key: string, fallback: T): T {
  try {
    return JSON.parse(ctx.store.get(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
const write = (ctx: Ctx, key: string, value: unknown) => ctx.store.set(key, JSON.stringify(value));

/** Each changed member's nickname from before the ladder (null: they had none). */
const originals = (ctx: Ctx) => read<Record<string, string | null>>(ctx, ORIGINALS, {});
const optedOut = (ctx: Ctx) => new Set(read<string[]>(ctx, OPTED_OUT, []));
const setOptedOut = (ctx: Ctx, ids: Set<string>) => write(ctx, OPTED_OUT, [...ids]);
/** Everyone's number from the last run (or since they joined with the command). */
const numbersNow = (ctx: Ctx) => read<Record<string, number>>(ctx, NUMBERS, {});

async function rename(m: GuildMember, nick: string | null, reason: string) {
  renaming.add(m.id);
  try {
    await m.setNickname(nick, reason);
  } finally {
    setTimeout(() => renaming.delete(m.id), 15_000); // the gateway's echo of our own change arrives after
  }
}

/** Saves a member's own nickname before their first rename (a ladder-looking one counts as none). */
function saveOriginal(ctx: Ctx, m: GuildMember) {
  const saved = originals(ctx);
  if (m.id in saved) return;
  saved[m.id] = looksLikeLadder(ctx.config().nicknames.format, m.nickname) ? null : m.nickname;
  write(ctx, ORIGINALS, saved);
}

function forgetOriginal(ctx: Ctx, id: string) {
  const saved = originals(ctx);
  delete saved[id];
  write(ctx, ORIGINALS, saved);
}

/** Gives back saved nicknames to members not in `keep`, if they still carry a ladder name. */
async function restore(ctx: Ctx, members: Map<string, GuildMember>, keep: Set<string>) {
  const format = ctx.config().nicknames.format;
  let restored = 0;
  for (const [id, nick] of Object.entries(originals(ctx))) {
    if (keep.has(id)) continue;
    const m = members.get(id);
    if (m && m.manageable && isLadderNick(format, m.nickname)) {
      try {
        await rename(m, nick, "nickname ladder: back to their own name");
        restored++;
      } catch (err) {
        ctx.log(`nicknames: couldn't restore ${m.user.username}: ${(err as Error).message}`);
        continue;
      }
    }
    forgetOriginal(ctx, id);
  }
  if (restored) ctx.log(`nicknames: ${restored} given back their own name`);
}

async function renumber(ctx: Ctx) {
  const c = ctx.config();
  const n = c.nicknames;
  const guild = ctx.guild();
  ctx.store.set("nicknames.day", dayKey(ctx.now(), c.timeZone)); // once a day, even if a change fails
  ctx.store.set("nicknames.settings", fingerprint(n));
  const members = await guild.members.fetch();
  const skip = new Set([...n.exclude, ...optedOut(ctx)]);
  const people = members.filter((m) => !m.user.bot && m.id !== guild.ownerId && !skip.has(m.id));
  const active = ctx.store
    .leaderboard(daysBefore(ctx.now(), c.timeZone, n.windowDays - 1))
    .filter((r) => r.beans > 0)
    .map((r) => r.userId);
  const numbers = ladder(active, [...people.keys()], Math.random, n.pinned);
  write(ctx, NUMBERS, Object.fromEntries(numbers));
  await restore(ctx, new Map(members), new Set(numbers.keys()));

  let changed = 0;
  let unreachable = 0;
  for (const [id, num] of numbers) {
    const m = people.get(id);
    if (!m) continue;
    const nick = ladderNick(n.format, num);
    if (m.nickname === nick) continue;
    if (!m.manageable) {
      unreachable++;
      continue;
    }
    saveOriginal(ctx, m);
    try {
      await rename(m, nick, "nickname ladder");
      changed++;
    } catch (err) {
      ctx.log(`nicknames: couldn't rename ${m.user.username}: ${(err as Error).message}`);
    }
  }
  const top = [...numbers].sort((x, y) => x[1] - y[1]).slice(0, 3).map(([id, num]) => `${num}. ${people.get(id)?.user.username}`).join(", ");
  ctx.log(`nicknames: ${numbers.size} on the ladder (${active.filter((id) => numbers.has(id)).length} by activity), ${skip.size} excluded or opted out, ${changed} renamed, ${unreachable} out of the bot's reach; top: ${top}`);
}

/** Runs one job at a time: a full rename can take longer than a minute. */
async function once(ctx: Ctx, job: () => Promise<void>) {
  if (busy) return;
  busy = true;
  try {
    await job();
  } catch (err) {
    ctx.log(`nicknames: ${(err as Error).message}`);
  } finally {
    busy = false;
  }
}

/** Whether the ladder would rename this member at all (opted out or not). */
function eligible(ctx: Ctx, m: GuildMember): boolean {
  const n = ctx.config().nicknames;
  return !m.user.bot && m.id !== m.guild.ownerId && !n.exclude.includes(m.id) && n.pinned[m.id] === undefined;
}

/** A member renamed themselves: away from the ladder means out, back to "đẹp trai …" means in. */
function nicknameChanged(ctx: Ctx, m: GuildMember) {
  const c = ctx.config();
  const n = c.nicknames;
  if (!n.enabled || m.guild.id !== c.guildId || renaming.has(m.id) || !eligible(ctx, m)) return;
  const out = optedOut(ctx);
  const ladderish = looksLikeLadder(n.format, m.nickname);
  if (out.has(m.id) && ladderish) {
    out.delete(m.id);
    setOptedOut(ctx, out);
    ctx.log(`nicknames: ${m.user.username} came back to the ladder by renaming themselves`);
  } else if (!out.has(m.id) && !ladderish && m.id in originals(ctx)) {
    out.add(m.id);
    setOptedOut(ctx, out);
    forgetOriginal(ctx, m.id); // they chose a name: nothing to give back over it
    ctx.log(`nicknames: ${m.user.username} left the ladder by renaming themselves`);
  }
}

/** The top of the ladder as it stands today, best first, for the bot's answers. Empty when it's off or hasn't run. */
export function ladderTop(ctx: Ctx, count: number): { userId: string; nick: string }[] {
  const n = ctx.config().nicknames;
  if (!n.enabled) return [];
  const out = optedOut(ctx);
  return Object.entries(numbersNow(ctx))
    .filter(([id]) => !out.has(id) && ctx.guild().members.cache.has(id))
    .sort((a, b) => a[1] - b[1])
    .slice(0, count)
    .map(([userId, place]) => ({ userId, nick: ladderNick(n.format, place) }));
}

/** One line for /beans: their place, and how far the next one up is. Null when the ladder is off. */
export function ladderLine(ctx: Ctx, userId: string): string | null {
  const c = ctx.config();
  const n = c.nicknames;
  if (!n.enabled) return null;
  const guild = ctx.guild();
  if (userId === guild.ownerId || n.exclude.includes(userId)) return t(c, "The owner's table: not on the ladder.");
  if (optedOut(ctx).has(userId)) return t(c, "Not on the ladder. `{command} on` (or a \"{nick}\" nickname) to join.", { command: `/${c.commandPrefix}${n.command}`, nick: ladderNick(n.format, 1).replace(/\d+$/, "…") });
  const stored = numbersNow(ctx);
  // Before the first run that stores numbers, read them off the nicknames the ladder gave.
  const numberOf = (id: string): number | undefined => {
    if (stored[id] !== undefined) return stored[id];
    const nick = guild.members.cache.get(id)?.nickname ?? null;
    return isLadderNick(n.format, nick) ? Number(nick?.match(/\d+/g)?.at(-1)) : undefined;
  };
  const numbers = new Proxy(stored, { get: (_, id: string) => numberOf(id) });
  const mine = numbers[userId];
  if (mine === undefined) return t(c, "Not on the ladder yet: you get a number at the next daily update.");
  const name = ladderNick(n.format, mine);
  if (n.pinned[userId] !== undefined) return t(c, "**{nick}** · 📌 pinned by the owner", { nick: name });
  const pins = new Set(Object.keys(n.pinned));
  const rows = ctx.store
    .leaderboard(daysBefore(ctx.now(), c.timeZone, n.windowDays - 1))
    .filter((r) => r.beans > 0 && numbers[r.userId] !== undefined && !pins.has(r.userId));
  const step = climb(rows, userId);
  if (step === "top") return t(c, "**{nick}** · top of the ladder 🏆", { nick: name });
  if (step === null) return t(c, "**{nick}** · earn your first bean (a message, voice with friends, /checkin) to climb above everyone who hasn't", { nick: name });
  return t(c, step.need === 1 ? "**{nick}** · {n} more bean to pass {ahead} (numbers update at {hour}:00)" : "**{nick}** · {n} more beans to pass {ahead} (numbers update at {hour}:00)", { nick: name, n: step.need, ahead: ladderNick(n.format, numbers[step.aheadId] ?? 0), hour: String(n.hour).padStart(2, "0") });
}

export const nicknames: Feature = {
  name: "nicknames",

  commands(config) {
    if (!config.nicknames.enabled) return [];
    return [
      new SlashCommandBuilder()
        .setName(config.nicknames.command)
        .setDescription(t(config, "Join or leave the \"{nick}\" nickname ladder", { nick: ladderNick(config.nicknames.format, 1).replace(/\d+$/, "N") }).slice(0, 100))
        .addStringOption((o) =>
          o.setName("choice").setDescription(t(config, "on: get a ladder nickname · off: your own nickname back")).setRequired(true).addChoices({ name: "on", value: "on" }, { name: "off", value: "off" }),
        )
        .toJSON(),
    ];
  },

  named(config, name) {
    if (!config.nicknames.enabled || name !== config.nicknames.command) return undefined;
    return async (ctx, i) => {
      const n = ctx.config().nicknames;
      const m = await ctx.guild().members.fetch(i.user.id);
      if (!eligible(ctx, m)) {
        await i.reply({ content: t(ctx.config(), "Your nickname isn't the ladder's to change (owner, pinned or excluded)."), flags: MessageFlags.Ephemeral });
        return;
      }
      const out = optedOut(ctx);
      if (i.options.getString("choice", true) === "off") {
        out.add(m.id);
        setOptedOut(ctx, out);
        const saved = originals(ctx);
        if (m.id in saved && isLadderNick(n.format, m.nickname) && m.manageable) await rename(m, saved[m.id] ?? null, "nickname ladder: left by command");
        forgetOriginal(ctx, m.id);
        ctx.log(`nicknames: ${m.user.username} left the ladder by command`);
        await i.reply({ content: t(ctx.config(), "Done: you're off the ladder and have your own nickname back. Change your mind with the same command and `on`."), flags: MessageFlags.Ephemeral });
        return;
      }
      out.delete(m.id);
      setOptedOut(ctx, out);
      const numbers = numbersNow(ctx);
      if (numbers[m.id] === undefined) numbers[m.id] = Math.max(0, ...Object.values(numbers)) + 1;
      write(ctx, NUMBERS, numbers);
      const nick = ladderNick(n.format, numbers[m.id] as number);
      if (m.nickname !== nick && m.manageable) {
        saveOriginal(ctx, m);
        await rename(m, nick, "nickname ladder: joined by command");
      }
      ctx.log(`nicknames: ${m.user.username} joined the ladder by command`);
      await i.reply({ content: t(ctx.config(), "Welcome to the ladder: you're **{nick}** for now. Your real place comes with the next daily update; `/beans` shows how to climb.", { nick }), flags: MessageFlags.Ephemeral });
    };
  },

  attach(ctx) {
    ctx.client.on(Events.GuildMemberUpdate, (_old, m) => nicknameChanged(ctx, m));
    // discord.js reports a change to a member it hadn't cached as "available", not as an update.
    ctx.client.on(Events.GuildMemberAvailable, (m) => nicknameChanged(ctx, m as GuildMember));
  },

  async sync(ctx) {
    if (ctx.config().nicknames.enabled || Object.keys(originals(ctx)).length === 0) return;
    await once(ctx, async () => restore(ctx, new Map(await ctx.guild().members.fetch()), new Set()));
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    if (!c.nicknames.enabled) return;
    if (hourIn(ctx.now(), c.timeZone) < c.nicknames.hour) return;
    const done = ctx.store.get("nicknames.day") === dayKey(ctx.now(), c.timeZone);
    if (done && ctx.store.get("nicknames.settings") === fingerprint(c.nicknames)) return;
    await once(ctx, () => renumber(ctx));
  },
};
