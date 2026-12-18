// Valorant matches from daily-drip: its match log (one JSON line per tracked player per match) is
// copied by the server into a folder this bot reads. Only that file crosses over, never daily-drip's
// own state. New matches go into the store, for Café Wrapped, and into the search index, for /ask.

import { readFileSync, statSync } from "node:fs";
import type { Ctx, Feature } from "../context.ts";
import { matchSentence, parseMatchLine } from "../logic.ts";

let lastStamp = 0;

export function importMatches(ctx: Ctx): number {
  const c = ctx.config();
  if (!c.valorant.enabled) return 0;
  let stamp: number;
  try {
    stamp = statSync(c.valorant.matchesFile).mtimeMs;
  } catch {
    return 0; // not there yet
  }
  if (stamp === lastStamp) return 0;
  lastStamp = stamp;
  let added = 0;
  for (const line of readFileSync(c.valorant.matchesFile, "utf8").split("\n")) {
    const m = parseMatchLine(line);
    if (!m || !ctx.store.addMatch(m)) continue;
    added++;
    if (c.ai.index.enabled) {
      ctx.store.indexMessage({ messageId: `match:${m.matchId}:${m.puuid}`, channelId: "valorant", authorId: m.puuid, author: m.riotName ?? "?", at: m.at, content: matchSentence(m, c.timeZone) });
    }
  }
  if (added) ctx.log(`valorant: ${added} new match rows`);
  return added;
}

export const valorant: Feature = {
  name: "valorant",
  async sync(ctx) {
    importMatches(ctx);
  },
  async everyMinute(ctx) {
    importMatches(ctx); // cheap: the file is reread only when it changed
  },
};
