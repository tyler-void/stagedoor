// The nickname ladder: once a day every member's nickname becomes the format ("đẹp trai {n}") with
// their place on the leaderboard: 1 for the most beans in the last `windowDays`, then the next, and
// everyone without activity after them in random order. The server owner (whom no bot can rename),
// bots and `exclude` are left alone; `pinned` members keep a fixed number (or the last one). Each member's own nickname is saved before the first change and
// put back when the feature is switched off or they're excluded, unless they've chosen a new one.

import type { GuildMember } from "discord.js";
import type { BotConfig } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, daysBefore, hourIn, isLadderNick, ladder, ladderNick } from "../logic.ts";

const ORIGINALS = "nicknames.originals";

/** The settings a run depends on: when they change, the ladder is redone the same day. */
const fingerprint = (n: BotConfig["nicknames"]) =>
  JSON.stringify([n.format, n.windowDays, [...n.exclude].sort(), Object.entries(n.pinned).sort()]);

let busy = false;

/** Each changed member's nickname from before the ladder (null: they had none). */
function originals(ctx: Ctx): Record<string, string | null> {
  try {
    return JSON.parse(ctx.store.get(ORIGINALS) ?? "{}");
  } catch {
    return {};
  }
}

const saveOriginals = (ctx: Ctx, o: Record<string, string | null>) => ctx.store.set(ORIGINALS, JSON.stringify(o));

/** Gives back saved nicknames to members not in `keep`, if they still carry a ladder name. */
async function restore(ctx: Ctx, members: Map<string, GuildMember>, keep: Set<string>) {
  const format = ctx.config().nicknames.format;
  const saved = originals(ctx);
  let restored = 0;
  for (const [id, nick] of Object.entries(saved)) {
    if (keep.has(id)) continue;
    const m = members.get(id);
    if (m && m.manageable && isLadderNick(format, m.nickname)) {
      try {
        await m.setNickname(nick, "nickname ladder: back to their own name");
        restored++;
      } catch (err) {
        ctx.log(`nicknames: couldn't restore ${m.user.username}: ${(err as Error).message}`);
        continue;
      }
    }
    delete saved[id];
    saveOriginals(ctx, saved);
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
  const skip = new Set(n.exclude);
  const people = members.filter((m) => !m.user.bot && m.id !== guild.ownerId && !skip.has(m.id));
  const active = ctx.store
    .leaderboard(daysBefore(ctx.now(), c.timeZone, n.windowDays - 1))
    .filter((r) => r.beans > 0)
    .map((r) => r.userId);
  const numbers = ladder(active, [...people.keys()], Math.random, n.pinned);
  await restore(ctx, new Map(members), new Set(numbers.keys()));

  const saved = originals(ctx);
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
    if (!(id in saved)) {
      saved[id] = m.nickname;
      saveOriginals(ctx, saved);
    }
    try {
      await m.setNickname(nick, "nickname ladder");
      changed++;
    } catch (err) {
      ctx.log(`nicknames: couldn't rename ${m.user.username}: ${(err as Error).message}`);
    }
  }
  const top = [...numbers].sort((x, y) => x[1] - y[1]).slice(0, 3).map(([id, num]) => `${num}. ${people.get(id)?.user.username}`).join(", ");
  ctx.log(`nicknames: ${numbers.size} on the ladder (${active.filter((id) => numbers.has(id)).length} by activity), ${changed} renamed, ${unreachable} out of the bot's reach; top: ${top}`);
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

export const nicknames: Feature = {
  name: "nicknames",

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
