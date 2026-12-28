// The parking ticket on Café Wrapped's finished table: whoever went home last this week forgot it
// there, with the time they left on it. It's noted the moment they leave, since voice only counts in
// company, and so the last two always seem to stop in the same minute.
//
// Only rooms that everyone who can read Wrapped sees in their channel list are looked at.

import { Events } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, hourIn } from "../logic.ts";
import { loadMembers, roomsFrom } from "../visibility.ts";
import { quiet } from "./tab.ts";

const HOUR = 3_600_000;
/** They must have had company this recently: whoever fell asleep alone in a room isn't the last guest. */
const COMPANY_MS = 30 * 60_000;
/** Per night (the day it began), who left last and when. */
const KEPT = "table.lastOut";
type Kept = Record<string, { id: string; at: number }>;

/** What was noted, without anything that makes no sense: a broken note may cost a ticket, never the table. */
function keptOf(ctx: Ctx): Kept {
  try {
    const kept = Object.entries(JSON.parse(ctx.store.get(KEPT) ?? "{}") ?? {}) as [string, { id?: unknown; at?: unknown } | null][];
    return Object.fromEntries(kept.filter(([, k]) => typeof k?.id === "string" && Number.isFinite(k.at))) as Kept;
  } catch {
    return {};
  }
}

const on = (ctx: Ctx) => {
  const c = ctx.config();
  return c.voice.enabled && c.wrapped.enabled && c.table.enabled && c.table.lastOut.enabled;
};
/** A night is counted from 18:00, so the small hours belong to the evening before. */
const nightOf = (ctx: Ctx, at: number) => dayKey(new Date(at - 18 * HOUR), ctx.config().timeZone);
const clock = (ctx: Ctx, at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: ctx.config().timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** Minutes since 18:00: the later in the night, the more. */
function late(ctx: Ctx, at: number): number {
  const [h, m] = clock(ctx, at).split(":").map(Number) as [number, number];
  return (h * 60 + m + 6 * 60) % (24 * 60);
}
/** 08:00 of the morning a night ends on. */
const morningAfter = (ctx: Ctx, at: number) => at + (14 * 60 - late(ctx, at)) * 60_000;

/** Someone left `roomId`. `seated`: everyone in voice right after that, bots left out; they too, if they only moved. */
export async function leftRoom(ctx: Ctx, userId: string, roomId: string, seated: { id: string; channelId: string }[]): Promise<void> {
  const c = ctx.config();
  const at = ctx.now().getTime();
  // Read before anything is waited for, if it can be: a room that empties may be deleted at once.
  let open = roomsFrom(ctx.guild(), c.wrapped.channelId);
  if (open.length === 0) {
    if (!(await loadMembers(ctx))) return;
    open = roomsFrom(ctx.guild(), c.wrapped.channelId);
  }
  const aside = new Set([ctx.guild().afkChannelId, c.voiceRooms.lobbyChannelId, ...c.voice.ignoreChannels]);
  const rooms = new Set(open.map((r) => r.id).filter((id) => !aside.has(id)));
  if (!rooms.has(roomId) || seated.some((s) => rooms.has(s.channelId))) return;

  const kept = keptOf(ctx);
  const night = nightOf(ctx, at);
  const noted = kept[night];
  // There was company again that same night, after the one noted before: so that one wasn't the last. Meeting the next afternoon doesn't count.
  if (noted && ctx.store.sessionsSince(noted.at + 1).some((s) => s.userId === userId && s.start < morningAfter(ctx, noted.at))) delete kept[night];
  const hour = hourIn(new Date(at), c.timeZone);
  if ((hour >= 23 || hour < 8) && ctx.store.currentSessionMs(userId, at - COMPANY_MS) > 0) kept[night] = { id: userId, at };
  ctx.store.set(KEPT, JSON.stringify(Object.fromEntries(Object.entries(kept).filter(([, k]) => k.at > at - 8 * 24 * HOUR))));
}

/** Whose ticket lies on the table of the week that began on `firstDay`, and the time on it: the latest hour of its nights. */
export function lastOut(ctx: Ctx, firstDay: string): { id: string; time: string } | null {
  if (!on(ctx)) return null;
  const { timeZone } = ctx.config();
  const [last] = Object.values(keptOf(ctx)).filter((k) => dayKey(new Date(k.at), timeZone) >= firstDay).sort((a, b) => late(ctx, b.at) - late(ctx, a.at) || b.at - a.at);
  return last && !quiet(ctx).has(last.id) ? { id: last.id, time: clock(ctx, last.at) } : null;
}

export const lastOutFeature: Feature = {
  name: "lastOut",

  attach(ctx) {
    ctx.client.on(Events.VoiceStateUpdate, (before, now) => {
      const guild = ctx.guild();
      if (now.guild.id !== ctx.config().guildId || !on(ctx) || !before.channelId || before.channelId === now.channelId) return;
      // The lobby only passes them on to a room of their own. Any other room not everyone sees counts as gone:
      // it's what everyone saw, and a missing ticket would tell that they went somewhere hidden.
      if (now.channelId && now.channelId === ctx.config().voiceRooms.lobbyChannelId) return;
      const bot = (id: string) => Boolean(guild.members.cache.get(id)?.user.bot);
      if (bot(now.id)) return;
      // Who still sits there is read now: a moment later it may be different.
      const seated = [...guild.voiceStates.cache.values()].flatMap((s) => (s.channelId && !bot(s.id) ? [{ id: s.id, channelId: s.channelId }] : []));
      void leftRoom(ctx, now.id, before.channelId, seated).catch((err) => ctx.log(`lastOut: ${(err as Error).message}`));
    });
  },
};
