#!/usr/bin/env bun
// What the café looks like lately, as JSON, for an agent deciding what to propose: who's active in
// voice and chat, who has gone quiet, streaks and open voice rooms. Read-only: it opens the
// database without writing, so it's safe to run next to the running bot.
//
//   bun bot/report.ts [--days 30]          (DATA_DIR as for the bot)
//   ssh msi-server 'docker exec mini-monster bun bot/report.ts --days 14'

import { join } from "node:path";
import { daysBefore } from "./logic.ts";
import { Store } from "./store.ts";

const arg = process.argv.indexOf("--days");
const days = arg > 0 ? Number(process.argv[arg + 1]) : 30;
const timeZone = process.env.TZ || "UTC";
const store = new Store(join(process.env.DATA_DIR ?? "data", "bot.sqlite"), { readonly: true });
const now = new Date();
const since = daysBefore(now, timeZone, days - 1);
const week = daysBefore(now, timeZone, 6);

const rows = store.leaderboard("0000-00-00").map((all) => {
  const recent = store.totals(all.userId, since);
  const thisWeek = store.totals(all.userId, week);
  return {
    userId: all.userId,
    name: all.name,
    lastActiveDay: all.lastDay,
    [`last${days}Days`]: { beans: recent.beans, voiceMinutes: Math.round(recent.voiceSeconds / 60), messages: recent.messages },
    thisWeek: { beans: thisWeek.beans, voiceMinutes: Math.round(thisWeek.voiceSeconds / 60), messages: thisWeek.messages },
    allTime: { beans: all.beans, voiceMinutes: Math.round(all.voiceSeconds / 60), messages: all.messages },
    streak: store.checkin(all.userId),
  };
});

const startedAt = store.get("beans.startedAt");
console.log(
  JSON.stringify(
    {
      generatedAt: now.toISOString(),
      timeZone,
      days,
      watchingSince: startedAt ? new Date(Number(startedAt)).toISOString() : null,
      note: "Members with no row have done nothing the bot has seen since watchingSince. Activity counts only from then on.",
      members: rows,
      openVoiceRooms: store.voiceRooms(),
      customerOfTheDay: { userId: store.get("cotd.userId"), day: store.get("cotd.day") },
    },
    null,
    2,
  ),
);
store.close();
