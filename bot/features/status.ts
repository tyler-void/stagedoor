// The bot's own status in the member list: how many people are in voice right now, in the settings' words.

import { ActivityType } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, fill } from "../logic.ts";
import { hash } from "../table.ts";

/** Sent again this often even when it hasn't changed: Discord forgets it when the connection starts over. */
const AGAIN_MS = 15 * 60_000;
/** Discord's limit for a custom status. */
const LONGEST = 128;

let shown: { text: string; at: number } | null = null;

/** People in voice, bots and the AFK channel left out. */
function inVoice(ctx: Ctx): number {
  const g = ctx.guild();
  return g.voiceStates.cache.filter((v) => v.channelId && v.channelId !== g.afkChannelId && !v.member?.user.bot).size;
}

/** The line for now: another one each hour, and the same one all through it. */
export function statusLine(lines: string[], n: number, hour: string): string {
  const line = lines[hash(`status ${hour}`) % lines.length] ?? "";
  return fill(line, { n: String(n) }).slice(0, LONGEST);
}

async function show(ctx: Ctx): Promise<void> {
  const c = ctx.config();
  const now = ctx.now();
  if (!c.status.enabled) {
    if (shown) ctx.client.user.setPresence({ activities: [] });
    shown = null;
    return;
  }
  const n = inVoice(ctx);
  const text = statusLine(n > 0 ? c.status.busy : c.status.empty, n, `${dayKey(now, c.timeZone)} ${now.getUTCHours()}`);
  if (shown?.text === text && now.getTime() - shown.at < AGAIN_MS) return;
  ctx.client.user.setPresence({ activities: [{ name: "status", type: ActivityType.Custom, state: text }] });
  shown = { text, at: now.getTime() };
}

export const status: Feature = { name: "status", sync: show, everyMinute: show };
