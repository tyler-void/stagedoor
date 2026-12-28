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

const on = (ctx: Ctx) => {
  const c = ctx.config();
  return c.voice.enabled && c.wrapped.enabled && c.table.enabled && c.table.lastOut.enabled;
};
/** A night is counted from 18:00, so the small hours belong to the evening before. */
const nightOf = (ctx: Ctx, at: number) => dayKey(new Date(at - 18 * HOUR), ctx.config().timeZone);
const clock = (ctx: Ctx, at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: ctx.config().timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** Someone left `roomId` for home. `seated`: everyone else in voice at that moment, bots left out. */
export async function goneHome(ctx: Ctx, userId: string, roomId: string, seated: { id: string; channelId: string }[]): Promise<void> {
  const c = ctx.config();
  const at = ctx.now().getTime();
  if (!(await loadMembers(ctx))) return;
  const aside = new Set([ctx.guild().afkChannelId, c.voiceRooms.lobbyChannelId, ...c.voice.ignoreChannels]);
  const rooms = new Set(roomsFrom(ctx.guild(), c.wrapped.channelId).map((r) => r.id).filter((id) => !aside.has(id)));
  if (!rooms.has(roomId) || seated.some((s) => rooms.has(s.channelId))) return;

  const kept: Kept = JSON.parse(ctx.store.get(KEPT) ?? "{}");
  const night = nightOf(ctx, at);
  const companySince = (since: number) => ctx.store.currentSessionMs(userId, since) > 0;
  // There was company again after the one noted before: so that one wasn't the last.
  if (kept[night] && companySince(kept[night].at + 1)) delete kept[night];
  const hour = hourIn(new Date(at), c.timeZone);
  if ((hour >= 23 || hour < 8) && companySince(at - COMPANY_MS)) kept[night] = { id: userId, at };
  ctx.store.set(KEPT, JSON.stringify(Object.fromEntries(Object.entries(kept).filter(([, k]) => k.at > at - 8 * 24 * HOUR))));
}

/** Whose ticket lies on the table of the week that began on `firstDay`, and the time on it: the latest hour of its nights. */
export function lastOut(ctx: Ctx, firstDay: string): { id: string; time: string } | null {
  if (!on(ctx)) return null;
  const { timeZone } = ctx.config();
  const kept: Kept = JSON.parse(ctx.store.get(KEPT) ?? "{}");
  const late = (at: number) => {
    const [h, m] = clock(ctx, at).split(":").map(Number) as [number, number];
    return (h * 60 + m + 6 * 60) % (24 * 60); // minutes since 18:00
  };
  const [last] = Object.values(kept).filter((k) => dayKey(new Date(k.at), timeZone) >= firstDay).sort((a, b) => late(b.at) - late(a.at) || b.at - a.at);
  return last && !quiet(ctx).has(last.id) ? { id: last.id, time: clock(ctx, last.at) } : null;
}

export const lastOutFeature: Feature = {
  name: "lastOut",

  attach(ctx) {
    ctx.client.on(Events.VoiceStateUpdate, (before, now) => {
      const guild = ctx.guild();
      if (now.guild.id !== ctx.config().guildId || !on(ctx) || !before.channelId || before.channelId === now.channelId) return;
      // Walking to another room isn't going home; being put in the AFK room is.
      if (now.channelId && now.channelId !== guild.afkChannelId) return;
      const bot = (id: string) => Boolean(guild.members.cache.get(id)?.user.bot);
      if (bot(now.id)) return;
      // Who still sits there is read now: a moment later it may be different.
      const seated = [...guild.voiceStates.cache.values()].flatMap((s) => (s.channelId && s.id !== now.id && !bot(s.id) ? [{ id: s.id, channelId: s.channelId }] : []));
      void goneHome(ctx, now.id, before.channelId, seated).catch((err) => ctx.log(`lastOut: ${(err as Error).message}`));
    });
  },
};
