// What mini-monster remembers, in one SQLite file: activity per member per day, check-ins, the
// voice rooms it made, the posts on the best-brews board, and a few settings of its own.

import { Database } from "bun:sqlite";
import { sameAnswer } from "./logic.ts";

export interface IndexEntry {
  messageId: string;
  channelId: string;
  authorId: string;
  author: string;
  /** Sent at, in ms. */
  at: number;
  content: string;
}

export interface ValorantMatch {
  matchId: string;
  puuid: string;
  /** Start time, in ms. */
  at: number;
  queue: string;
  map: string;
  riotName: string | null;
  agent: string;
  result: "win" | "loss" | "draw";
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  acs: number | null;
  rounds: number;
}

export interface Poll {
  messageId: string;
  channelId: string;
  question: string;
  endsAt: number;
  closed: boolean;
  options: { id: number; text: string; addedBy: string | null; votes: number }[];
}

export interface Totals {
  userId: string;
  name: string | null;
  beans: number;
  messages: number;
  voiceSeconds: number;
  lastDay: string | null;
}

/** How far back a channel's earlier questions and answers go along with a new one. */
export const ASK_MEMORY_MS = 2 * 3_600_000;

/** Only these channels: one JSON list, so its length never runs into SQLite's limit on parameters. */
const WITHIN = "channel_id IN (SELECT value FROM json_each(?))";

export class Store {
  readonly db: Database;

  constructor(path: string, options: { readonly?: boolean } = {}) {
    this.db = options.readonly ? new Database(path, { readonly: true }) : new Database(path, { create: true });
    if (options.readonly) return;
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activity (
        user_id TEXT NOT NULL, day TEXT NOT NULL,
        messages INTEGER NOT NULL DEFAULT 0, voice_seconds INTEGER NOT NULL DEFAULT 0, beans INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day)
      );
      CREATE INDEX IF NOT EXISTS activity_day ON activity (day);
      CREATE TABLE IF NOT EXISTS users (user_id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checkins (user_id TEXT PRIMARY KEY, last_day TEXT NOT NULL, streak INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS voice_rooms (channel_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS brews (message_id TEXT PRIMARY KEY, post_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS voice_pairs (
        a TEXT NOT NULL, b TEXT NOT NULL, day TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (a, b, day)
      );
      CREATE TABLE IF NOT EXISTS voice_sessions (user_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, PRIMARY KEY (user_id, start));
      CREATE INDEX IF NOT EXISTS voice_sessions_end ON voice_sessions (end);
      CREATE TABLE IF NOT EXISTS achievements (user_id TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, key));
      CREATE TABLE IF NOT EXISTS ai_usage (day TEXT PRIMARY KEY, calls INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS topics (at INTEGER NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS polls (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, question TEXT NOT NULL, ends_at INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS poll_options (message_id TEXT NOT NULL, id INTEGER NOT NULL, text TEXT NOT NULL, added_by TEXT, PRIMARY KEY (message_id, id));
      CREATE TABLE IF NOT EXISTS poll_votes (message_id TEXT NOT NULL, user_id TEXT NOT NULL, option_id INTEGER NOT NULL, PRIMARY KEY (message_id, user_id));
      CREATE TABLE IF NOT EXISTS orders (at INTEGER NOT NULL, by_id TEXT NOT NULL, for_id TEXT NOT NULL, drink TEXT NOT NULL, channel_id TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS orders_at ON orders (at);
      CREATE TABLE IF NOT EXISTS optout (user_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT, at INTEGER NOT NULL, fresh INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS notes_user ON notes (user_id);
      CREATE TABLE IF NOT EXISTS asks (at INTEGER NOT NULL, channel_id TEXT NOT NULL, user_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS asks_channel ON asks (channel_id, at);
      CREATE TABLE IF NOT EXISTS valorant_matches (
        match_id TEXT NOT NULL, puuid TEXT NOT NULL, at INTEGER NOT NULL, queue TEXT NOT NULL, map TEXT NOT NULL, riot_name TEXT,
        agent TEXT NOT NULL, result TEXT NOT NULL, kills INTEGER, deaths INTEGER, assists INTEGER, acs INTEGER, rounds INTEGER NOT NULL,
        PRIMARY KEY (match_id, puuid)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS msg_fts USING fts5(
        content, author UNINDEXED, author_id UNINDEXED, channel_id UNINDEXED, message_id UNINDEXED, at UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `);
    // Columns added after the first release.
    const columns = this.db.query<{ name: string }, []>("PRAGMA table_info(activity)").all().map((c) => c.name);
    if (!this.db.query<{ name: string }, []>("PRAGMA table_info(asks)").all().some((c) => c.name === "message_id")) this.db.exec("ALTER TABLE asks ADD COLUMN message_id TEXT");
    if (!columns.includes("night_seconds")) this.db.exec("ALTER TABLE activity ADD COLUMN night_seconds INTEGER NOT NULL DEFAULT 0");
    // The message-to-row lookup, added after the index; filled from the index once.
    this.db.exec("CREATE TABLE IF NOT EXISTS msg_rows (message_id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL)");
    const rows = this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM msg_rows").get()?.n ?? 0;
    if (rows === 0) this.db.exec("INSERT OR REPLACE INTO msg_rows (message_id, fts_rowid) SELECT message_id, rowid FROM msg_fts");
  }

  // ---- drinks

  addOrder(o: { at: number; by: string; for: string; drink: string; channelId: string }) {
    this.db.query("INSERT INTO orders (at, by_id, for_id, drink, channel_id) VALUES (?1, ?2, ?3, ?4, ?5)").run(o.at, o.by, o.for, o.drink, o.channelId);
  }

  orderedSince(userId: string, sinceMs: number): boolean {
    return this.db.query("SELECT 1 FROM orders WHERE for_id = ?1 AND at >= ?2 LIMIT 1").get(userId, sinceMs) !== null;
  }

  /** Newest first. */
  ordersSince(sinceMs: number): { at: number; by: string; for: string; drink: string; channelId: string }[] {
    return this.db.query<{ at: number; by: string; for: string; drink: string; channelId: string }, [number]>("SELECT at, by_id AS by, for_id AS for, drink, channel_id AS channelId FROM orders WHERE at >= ?1 ORDER BY at DESC").all(sinceMs);
  }

  // ---- voice: night time, who sat with whom, unbroken sessions

  addNight(userId: string, day: string, seconds: number) {
    this.db.query("UPDATE activity SET night_seconds = night_seconds + ?3 WHERE user_id = ?1 AND day = ?2").run(userId, day, seconds);
  }

  /** Time two people spent in the same voice channel; the pair is stored in ID order. */
  addPair(x: string, y: string, day: string, seconds: number) {
    const [a, b] = x < y ? [x, y] : [y, x];
    this.db.query("INSERT INTO voice_pairs (a, b, day, seconds) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (a, b, day) DO UPDATE SET seconds = seconds + ?4").run(a, b, day, seconds);
  }

  topPairs(sinceDay: string, limit: number): { a: string; b: string; seconds: number }[] {
    return this.db
      .query<{ a: string; b: string; seconds: number }, [string, number]>("SELECT a, b, SUM(seconds) AS seconds FROM voice_pairs WHERE day >= ?1 GROUP BY a, b ORDER BY seconds DESC LIMIT ?2")
      .all(sinceDay, limit);
  }

  /** Everyone `userId` has shared voice with, and for how long (all time). */
  companions(userId: string): { userId: string; seconds: number }[] {
    return this.db
      .query<{ other: string; seconds: number }, [string]>(
        "SELECT CASE WHEN a = ?1 THEN b ELSE a END AS other, SUM(seconds) AS seconds FROM voice_pairs WHERE a = ?1 OR b = ?1 GROUP BY other ORDER BY seconds DESC",
      )
      .all(userId)
      .map((r) => ({ userId: r.other, seconds: r.seconds }));
  }

  /** Extends the member's session if it was still going a minute ago, else starts one. Returns its length in ms. */
  extendSession(userId: string, now: number, gapMs = 150_000): number {
    const open = this.db.query<{ start: number; end: number }, [string]>("SELECT start, end FROM voice_sessions WHERE user_id = ?1 ORDER BY start DESC LIMIT 1").get(userId);
    if (open && now - open.end <= gapMs) {
      this.db.query("UPDATE voice_sessions SET end = ?3 WHERE user_id = ?1 AND start = ?2").run(userId, open.start, now);
      return now - open.start;
    }
    this.db.query("INSERT OR REPLACE INTO voice_sessions (user_id, start, end) VALUES (?1, ?2, ?3)").run(userId, now - 60_000, now);
    return 60_000;
  }

  /** The member's session still going since `sinceMs`, in ms; 0 if none. */
  currentSessionMs(userId: string, sinceMs: number): number {
    return this.db.query<{ ms: number | null }, [string, number]>("SELECT MAX(end - start) AS ms FROM voice_sessions WHERE user_id = ?1 AND end >= ?2").get(userId, sinceMs)?.ms ?? 0;
  }

  longestSessions(sinceMs: number, limit: number): { userId: string; start: number; ms: number }[] {
    return this.db
      .query<{ user_id: string; start: number; ms: number }, [number, number]>("SELECT user_id, start, end - start AS ms FROM voice_sessions WHERE end >= ?1 ORDER BY ms DESC LIMIT ?2")
      .all(sinceMs, limit)
      .map((r) => ({ userId: r.user_id, start: r.start, ms: r.ms }));
  }

  /** Everyone's time in voice since a moment, oldest first. */
  sessionsSince(sinceMs: number): { userId: string; start: number; end: number }[] {
    return this.db.query<{ userId: string; start: number; end: number }, [number]>("SELECT user_id AS userId, start, end FROM voice_sessions WHERE end >= ?1 ORDER BY start").all(sinceMs);
  }

  /** Voice per member and day from `sinceDay` on, days in order. */
  voiceDays(sinceDay: string): { userId: string; day: string; seconds: number; night: number }[] {
    return this.db
      .query<{ userId: string; day: string; seconds: number; night: number }, [string]>(
        "SELECT user_id AS userId, day, voice_seconds AS seconds, night_seconds AS night FROM activity WHERE day >= ?1 AND voice_seconds > 0 ORDER BY day, user_id",
      )
      .all(sinceDay);
  }

  /** Per member from `sinceDay` on: voice, night voice, messages; most voice first. */
  voiceBoard(sinceDay: string): { userId: string; voiceSeconds: number; nightSeconds: number; messages: number }[] {
    return this.db
      .query<{ user_id: string; voice: number; night: number; messages: number }, [string]>(
        "SELECT user_id, SUM(voice_seconds) AS voice, SUM(night_seconds) AS night, SUM(messages) AS messages FROM activity WHERE day >= ?1 GROUP BY user_id ORDER BY voice DESC",
      )
      .all(sinceDay)
      .map((r) => ({ userId: r.user_id, voiceSeconds: r.voice, nightSeconds: r.night, messages: r.messages }));
  }

  nightSeconds(userId: string, day: string): number {
    return this.db.query<{ n: number }, [string, string]>("SELECT night_seconds AS n FROM activity WHERE user_id = ?1 AND day = ?2").get(userId, day)?.n ?? 0;
  }

  /** The member's last active day before `day`, or null. */
  lastDayBefore(userId: string, day: string): string | null {
    return this.db.query<{ d: string | null }, [string, string]>("SELECT MAX(day) AS d FROM activity WHERE user_id = ?1 AND day < ?2").get(userId, day)?.d ?? null;
  }

  // ---- achievements

  /** Records an achievement; true if it's new. */
  award(userId: string, key: string, at: number): boolean {
    return this.db.query("INSERT OR IGNORE INTO achievements (user_id, key, at) VALUES (?1, ?2, ?3)").run(userId, key, at).changes > 0;
  }

  achievements(userId: string): { key: string; at: number }[] {
    return this.db.query<{ key: string; at: number }, [string]>("SELECT key, at FROM achievements WHERE user_id = ?1 ORDER BY at").all(userId);
  }

  achievementsSince(sinceMs: number): { userId: string; key: string; at: number }[] {
    return this.db
      .query<{ user_id: string; key: string; at: number }, [number]>("SELECT user_id, key, at FROM achievements WHERE at >= ?1 ORDER BY at")
      .all(sinceMs)
      .map((r) => ({ userId: r.user_id, key: r.key, at: r.at }));
  }

  // ---- the message index for /ask (local, full-text)

  isOptedOut(userId: string): boolean {
    return this.db.query("SELECT 1 FROM optout WHERE user_id = ?1").get(userId) !== null;
  }

  setOptOut(userId: string, out: boolean) {
    if (out) {
      this.db.query("INSERT OR IGNORE INTO optout (user_id) VALUES (?1)").run(userId);
      this.db.query("DELETE FROM msg_fts WHERE author_id = ?1").run(userId);
      this.db.exec("DELETE FROM msg_rows WHERE fts_rowid NOT IN (SELECT rowid FROM msg_fts)");
      this.db.query("DELETE FROM asks WHERE user_id = ?1").run(userId); // what they asked the bot, too
      this.dropNotes(userId);
    } else {
      this.db.query("DELETE FROM optout WHERE user_id = ?1").run(userId);
    }
  }

  /** Adds a message to the index, or replaces it (an edit). msg_rows finds the old row without a scan. */
  indexMessage(m: IndexEntry) {
    const old = this.db.query<{ r: number }, [string]>("SELECT fts_rowid AS r FROM msg_rows WHERE message_id = ?1").get(m.messageId);
    if (old) this.db.query("DELETE FROM msg_fts WHERE rowid = ?1").run(old.r);
    const row = this.db.query("INSERT INTO msg_fts (content, author, author_id, channel_id, message_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").run(m.content, m.author, m.authorId, m.channelId, m.messageId, m.at);
    this.db.query("INSERT OR REPLACE INTO msg_rows (message_id, fts_rowid) VALUES (?1, ?2)").run(m.messageId, Number(row.lastInsertRowid));
  }

  /** Many messages in one transaction (a page of history). */
  indexMany(entries: IndexEntry[]) {
    this.db.transaction((list: IndexEntry[]) => {
      for (const e of list) this.indexMessage(e);
    })(entries);
  }

  unindexMessage(messageId: string) {
    this.dropMadeFrom(messageId); // what's taken back isn't remembered either
    const old = this.db.query<{ r: number }, [string]>("SELECT fts_rowid AS r FROM msg_rows WHERE message_id = ?1").get(messageId);
    if (!old) return;
    this.db.query("DELETE FROM msg_fts WHERE rowid = ?1").run(old.r);
    this.db.query("DELETE FROM msg_rows WHERE message_id = ?1").run(messageId);
  }

  /** Every channel and thread with messages in the index. */
  indexedChannels(): string[] {
    return this.db.query<{ id: string }, []>("SELECT DISTINCT channel_id AS id FROM msg_fts").all().map((r) => r.id);
  }

  /** A member's history in the channels `within`: first and last message, count, the channels they write in most. */
  authorStats(authorId: string, within: Iterable<string>, topChannels = 3): { first: number | null; last: number | null; count: number; channels: { channelId: string; count: number }[] } {
    const rooms = JSON.stringify([...within]);
    const r = this.db
      .query<{ first: number | null; last: number | null; n: number }, [string, string]>(`SELECT MIN(CAST(at AS INTEGER)) AS first, MAX(CAST(at AS INTEGER)) AS last, COUNT(*) AS n FROM msg_fts WHERE author_id = ?1 AND ${WITHIN.replace("?", "?2")}`)
      .get(authorId, rooms);
    const channels = this.db
      .query<{ channel_id: string; n: number }, [string, string, number]>(`SELECT channel_id, COUNT(*) AS n FROM msg_fts WHERE author_id = ?1 AND ${WITHIN.replace("?", "?2")} GROUP BY channel_id ORDER BY n DESC LIMIT ?3`)
      .all(authorId, rooms, topChannels)
      .map((c) => ({ channelId: c.channel_id, count: c.n }));
    return { first: r?.first ?? null, last: r?.last ?? null, count: r?.n ?? 0, channels };
  }

  forgetMessagesBefore(atMs: number) {
    this.db.query("DELETE FROM msg_fts WHERE CAST(at AS INTEGER) < ?1").run(atMs);
    this.db.exec("DELETE FROM msg_rows WHERE fts_rowid NOT IN (SELECT rowid FROM msg_fts)");
  }

  indexedCount(): number {
    return this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM msg_fts").get()?.n ?? 0;
  }

  /** One member's messages: the best matches for `query`, or with no query the latest. */
  messagesBy(authorId: string, query: string | null, limit: number): { messageId: string; channelId: string; authorId: string; author: string; at: number; content: string }[] {
    const sql = query
      ? "SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE msg_fts MATCH ?1 AND author_id = ?2 ORDER BY bm25(msg_fts) LIMIT ?3"
      : "SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE author_id = ?2 AND ?1 IS NULL ORDER BY CAST(at AS INTEGER) DESC LIMIT ?3";
    return this.db
      .query<{ message_id: string; channel_id: string; author_id: string; author: string; at: number; content: string }, [string | null, string, number]>(sql)
      .all(query, authorId, limit)
      .map((r) => ({ messageId: r.message_id, channelId: r.channel_id, authorId: r.author_id, author: r.author, at: Number(r.at), content: r.content }));
  }

  /**
   * Messages by any mix of filters: a full-text query (best matches first) or none (in time order),
   * an author, a channel, a time range. What the barista's search tools run on. `within` is required:
   * the channels whose messages may be used (visibility.ts), applied before the limit.
   */
  findMessages(f: { within: Iterable<string>; query?: string | null; authorId?: string | null; channelIds?: string[] | null; afterMs?: number | null; beforeMs?: number | null; order?: "newest" | "oldest"; /** Leave out anything shorter: the best matches of a query are otherwise the shortest messages. */ minLength?: number; limit: number }): IndexEntry[] {
    const where: string[] = [WITHIN];
    const args: (string | number)[] = [JSON.stringify([...f.within])];
    if (f.query) {
      where.push("msg_fts MATCH ?");
      args.push(f.query);
    }
    if (f.authorId) {
      where.push("author_id = ?");
      args.push(f.authorId);
    }
    if (f.channelIds?.length) {
      where.push(`channel_id IN (${f.channelIds.map(() => "?").join(", ")})`);
      args.push(...f.channelIds);
    }
    if (f.afterMs != null) {
      where.push("CAST(at AS INTEGER) >= ?");
      args.push(f.afterMs);
    }
    if (f.beforeMs != null) {
      where.push("CAST(at AS INTEGER) < ?");
      args.push(f.beforeMs);
    }
    if (f.minLength) {
      where.push("length(content) >= ?");
      args.push(f.minLength);
    }
    const order = f.query && !f.order ? "bm25(msg_fts)" : `CAST(at AS INTEGER) ${f.order === "oldest" ? "ASC" : "DESC"}`;
    args.push(Math.max(1, Math.min(f.limit, 50)));
    return this.db
      .query<{ message_id: string; channel_id: string; author_id: string; author: string; at: number; content: string }, (string | number)[]>(
        `SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
      )
      .all(...args)
      .map((r) => ({ messageId: r.message_id, channelId: r.channel_id, authorId: r.author_id, author: r.author, at: Number(r.at), content: r.content }));
  }

  /** How many messages match the same filters (no query): "50 messages in that channel". */
  countMessages(f: { within: Iterable<string>; authorId?: string | null; channelIds?: string[] | null }): number {
    const where: string[] = [WITHIN];
    const args: string[] = [JSON.stringify([...f.within])];
    if (f.authorId) {
      where.push("author_id = ?");
      args.push(f.authorId);
    }
    if (f.channelIds?.length) {
      where.push(`channel_id IN (${f.channelIds.map(() => "?").join(", ")})`);
      args.push(...f.channelIds);
    }
    return this.db.query<{ n: number }, string[]>(`SELECT COUNT(*) AS n FROM msg_fts WHERE ${where.join(" AND ")}`).get(...args)?.n ?? 0;
  }

  /** Indexed messages that still contain people's or roles' tags (<@id>, <@&id>). */
  taggedMessages(): IndexEntry[] {
    return this.db
      .query<{ message_id: string; channel_id: string; author_id: string; author: string; at: number; content: string }, []>(
        "SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE content LIKE '%<@%'",
      )
      .all()
      .map((r) => ({ messageId: r.message_id, channelId: r.channel_id, authorId: r.author_id, author: r.author, at: Number(r.at), content: r.content }));
  }

  /** Once: takes every server message with a "#" in it out of the index, and lists them under `index.reread`. */
  takeHashMessages() {
    if (this.get("index.tagsKept") || this.get("index.reread")) return;
    this.db.transaction(() => {
      const rows = this.db.query<{ channelId: string; messageId: string }, []>("SELECT channel_id AS channelId, message_id AS messageId FROM msg_fts WHERE content LIKE '%#%' AND channel_id != 'valorant'").all();
      for (const r of rows) this.unindexMessage(r.messageId);
      // Answers from before the channel rule may hold anything; those recent enough to be replayed go.
      this.db.query("DELETE FROM asks WHERE at >= ?1").run(Date.now() - ASK_MEMORY_MS);
      this.set("index.reread", JSON.stringify(rows));
    })();
  }

  messageCountBy(authorId: string): number {
    return this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM msg_fts WHERE author_id = ?1").get(authorId)?.n ?? 0;
  }

  /** The messages that best match `query` (an FTS5 expression), best first. */
  searchMessages(query: string, limit: number): { messageId: string; channelId: string; authorId: string; author: string; at: number; content: string }[] {
    return this.db
      .query<{ message_id: string; channel_id: string; author_id: string; author: string; at: number; content: string }, [string, number]>(
        "SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE msg_fts MATCH ?1 ORDER BY bm25(msg_fts) LIMIT ?2",
      )
      .all(query, limit)
      .map((r) => ({ messageId: r.message_id, channelId: r.channel_id, authorId: r.author_id, author: r.author, at: Number(r.at), content: r.content }));
  }

  // ---- Valorant matches, from daily-drip's match log

  /** Adds a match row; true if it's new. */
  addMatch(m: ValorantMatch): boolean {
    return (
      this.db
        .query(
          `INSERT OR IGNORE INTO valorant_matches (match_id, puuid, at, queue, map, riot_name, agent, result, kills, deaths, assists, acs, rounds)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
        )
        .run(m.matchId, m.puuid, m.at, m.queue, m.map, m.riotName, m.agent, m.result, m.kills, m.deaths, m.assists, m.acs, m.rounds).changes > 0
    );
  }

  matchesSince(sinceMs: number): ValorantMatch[] {
    return this.db
      .query<Record<string, any>, [number]>("SELECT * FROM valorant_matches WHERE at >= ?1 ORDER BY at")
      .all(sinceMs)
      .map((r) => ({ matchId: r.match_id, puuid: r.puuid, at: r.at, queue: r.queue, map: r.map, riotName: r.riot_name, agent: r.agent, result: r.result, kills: r.kills, deaths: r.deaths, assists: r.assists, acs: r.acs, rounds: r.rounds }));
  }

  // ---- the café's own polls

  addPoll(p: { messageId: string; channelId: string; question: string; endsAt: number }, options: string[]) {
    this.db.transaction(() => {
      this.db.query("INSERT INTO polls (message_id, channel_id, question, ends_at) VALUES (?1, ?2, ?3, ?4)").run(p.messageId, p.channelId, p.question, p.endsAt);
      options.forEach((text, n) => this.db.query("INSERT INTO poll_options (message_id, id, text) VALUES (?1, ?2, ?3)").run(p.messageId, n + 1, text));
    })();
  }

  poll(messageId: string): Poll | null {
    const p = this.db.query<{ channel_id: string; question: string; ends_at: number; closed: number }, [string]>("SELECT channel_id, question, ends_at, closed FROM polls WHERE message_id = ?1").get(messageId);
    if (!p) return null;
    const options = this.db
      .query<{ id: number; text: string; addedBy: string | null; votes: number }, [string]>(
        "SELECT o.id, o.text, o.added_by AS addedBy, COUNT(v.user_id) AS votes FROM poll_options o LEFT JOIN poll_votes v ON v.message_id = o.message_id AND v.option_id = o.id WHERE o.message_id = ?1 GROUP BY o.id ORDER BY o.id",
      )
      .all(messageId);
    return { messageId, channelId: p.channel_id, question: p.question, endsAt: p.ends_at, closed: p.closed === 1, options };
  }

  /** One vote per member: another answer moves it, the same one takes it back. Unknown answers do nothing. */
  votePoll(messageId: string, userId: string, optionId: number) {
    this.db.transaction(() => {
      if (!this.db.query("SELECT 1 FROM poll_options WHERE message_id = ?1 AND id = ?2").get(messageId, optionId)) return;
      const same = this.db.query("DELETE FROM poll_votes WHERE message_id = ?1 AND user_id = ?2 AND option_id = ?3").run(messageId, userId, optionId).changes > 0;
      if (!same) this.db.query("INSERT OR REPLACE INTO poll_votes (message_id, user_id, option_id) VALUES (?1, ?2, ?3)").run(messageId, userId, optionId);
    })();
  }

  /** Adds a member's answer with their vote on it, unless the poll changed while it was being read. */
  addPollOption(messageId: string, text: string, userId: string, now: number, max: number): "added" | "duplicate" | "late" {
    return this.db.transaction(() => {
      const poll = this.poll(messageId);
      if (!poll || poll.closed || poll.endsAt <= now || poll.options.length >= max || poll.options.some((o) => o.addedBy === userId)) return "late";
      if (poll.options.some((o) => sameAnswer(o.text, text))) return "duplicate";
      const id = Math.max(0, ...poll.options.map((o) => o.id)) + 1;
      this.db.query("INSERT INTO poll_options (message_id, id, text, added_by) VALUES (?1, ?2, ?3, ?4)").run(messageId, id, text, userId);
      this.db.query("INSERT OR REPLACE INTO poll_votes (message_id, user_id, option_id) VALUES (?1, ?2, ?3)").run(messageId, userId, id);
      return "added";
    })();
  }

  pollsToClose(now: number): Poll[] {
    return this.db
      .query<{ id: string }, [number]>("SELECT message_id AS id FROM polls WHERE closed = 0 AND ends_at <= ?1")
      .all(now)
      .flatMap((r) => this.poll(r.id) ?? []);
  }

  closePoll(messageId: string) {
    this.db.query("UPDATE polls SET closed = 1 WHERE message_id = ?1").run(messageId);
  }

  // ---- AI spend and the evening topics already used

  addUsage(day: string, input: number, output: number, cost: number) {
    this.db
      .query("INSERT INTO ai_usage (day, calls, input, output, cost) VALUES (?1, 1, ?2, ?3, ?4) ON CONFLICT (day) DO UPDATE SET calls = calls + 1, input = input + ?2, output = output + ?3, cost = cost + ?4")
      .run(day, input, output, cost);
  }

  usage(sinceDay: string): { calls: number; input: number; output: number; cost: number } {
    const r = this.db
      .query<{ calls: number | null; input: number | null; output: number | null; cost: number | null }, [string]>("SELECT SUM(calls) AS calls, SUM(input) AS input, SUM(output) AS output, SUM(cost) AS cost FROM ai_usage WHERE day >= ?1")
      .get(sinceDay);
    return { calls: r?.calls ?? 0, input: r?.input ?? 0, output: r?.output ?? 0, cost: r?.cost ?? 0 };
  }

  /** A question asked with /ask and the answer given: for follow-ups, and later an eval set. */
  /** `messageId`: the message it was asked in, so that it goes when that's deleted; /ask has none. */
  addAsk(a: { at: number; channelId: string; userId: string; question: string; answer: string; messageId?: string | null }) {
    this.db.query("INSERT INTO asks (at, channel_id, user_id, question, answer, message_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").run(a.at, a.channelId, a.userId, a.question, a.answer, a.messageId ?? null);
  }

  /** The latest questions and answers in a channel since `sinceMs`, oldest first. */
  recentAsks(channelId: string, sinceMs: number, limit: number): { at: number; userId: string; question: string; answer: string }[] {
    return this.db
      .query<{ at: number; user_id: string; question: string; answer: string }, [string, number, number]>("SELECT at, user_id, question, answer FROM asks WHERE channel_id = ?1 AND at >= ?2 ORDER BY at DESC LIMIT ?3")
      .all(channelId, sinceMs, limit)
      .reverse()
      .map((r) => ({ at: r.at, userId: r.user_id, question: r.question, answer: r.answer }));
  }

  asksBetween(fromMs: number, toMs: number): { at: number; channelId: string; userId: string; question: string; answer: string; messageId: string | null }[] {
    return this.db.query<{ at: number; channelId: string; userId: string; question: string; answer: string; messageId: string | null }, [number, number]>("SELECT at, channel_id AS channelId, user_id AS userId, question, answer, message_id AS messageId FROM asks WHERE at >= ?1 AND at < ?2 ORDER BY at").all(fromMs, toMs);
  }

  // ---- the notebook (features/notebook.ts)

  /** What was written in these channels in a time, without the shortest messages, the latest `limit`, newest first. */
  messagesBetween(within: Iterable<string>, fromMs: number, toMs: number, minLength: number, limit: number): IndexEntry[] {
    return this.db
      .query<{ message_id: string; channel_id: string; author_id: string; author: string; at: number; content: string }, (string | number)[]>(
        `SELECT message_id, channel_id, author_id, author, at, content FROM msg_fts WHERE ${WITHIN} AND CAST(at AS INTEGER) >= ? AND CAST(at AS INTEGER) < ? AND length(content) >= ? ORDER BY CAST(at AS INTEGER) DESC LIMIT ?`,
      )
      .all(JSON.stringify([...within]), fromMs, toMs, minLength, limit)
      .map((r) => ({ messageId: r.message_id, channelId: r.channel_id, authorId: r.author_id, author: r.author, at: Number(r.at), content: r.content }));
  }

  /** Writes a note down; someone with more than `most` loses those that came up longest ago. */
  addNote(n: { userId: string; text: string; channelId: string; messageId: string | null; at: number }, most: number) {
    this.db.query("INSERT INTO notes (user_id, text, channel_id, message_id, at, fresh) VALUES (?1, ?2, ?3, ?4, ?5, ?5)").run(n.userId, n.text, n.channelId, n.messageId, n.at);
    this.db.query("DELETE FROM notes WHERE user_id = ?1 AND id NOT IN (SELECT id FROM notes WHERE user_id = ?1 ORDER BY fresh DESC, id DESC LIMIT ?2)").run(n.userId, most);
  }

  /** Whether a question to him is still there, word for word: not deleted, edited, or forgotten on their wish. */
  stillAsked(userId: string, at: number, question: string): boolean {
    return this.db.query("SELECT 1 FROM asks WHERE user_id = ?1 AND at = ?2 AND question = ?3 LIMIT 1").get(userId, at, question) !== null;
  }

  /** The same for a message. */
  stillSaid(messageId: string, content: string): boolean {
    return this.db.query("SELECT 1 FROM msg_rows r JOIN msg_fts f ON f.rowid = r.fts_rowid WHERE r.message_id = ?1 AND f.content = ?2 LIMIT 1").get(messageId, content) !== null;
  }

  /** These people's notes, oldest first. */
  notesOf(userIds: string[]): { id: number; userId: string; text: string; channelId: string; messageId: string | null; at: number; fresh: number }[] {
    return this.db
      .query<{ id: number; userId: string; text: string; channelId: string; messageId: string | null; at: number; fresh: number }, [string]>("SELECT id, user_id AS userId, text, channel_id AS channelId, message_id AS messageId, at, fresh FROM notes WHERE user_id IN (SELECT value FROM json_each(?1)) ORDER BY at, id")
      .all(JSON.stringify(userIds));
  }

  /** Erases one of somebody's notes, or all of them. */
  dropNotes(userId: string, id?: number) {
    if (id === undefined) this.db.query("DELETE FROM notes WHERE user_id = ?1").run(userId);
    else this.db.query("DELETE FROM notes WHERE user_id = ?1 AND id = ?2").run(userId, id);
  }

  /** What was made from a message that's deleted or says something else now: its notes, and the question it asked him. */
  dropMadeFrom(messageId: string) {
    this.db.query("DELETE FROM notes WHERE message_id = ?1").run(messageId);
    this.db.query("DELETE FROM asks WHERE message_id = ?1").run(messageId);
  }

  /** Notes that came up again start their time anew. */
  renewNotes(ids: number[], at: number) {
    for (const id of ids) this.db.query("UPDATE notes SET fresh = ?2 WHERE id = ?1").run(id, at);
  }

  expireNotes(beforeMs: number) {
    this.db.query("DELETE FROM notes WHERE fresh < ?1").run(beforeMs);
  }

  addTopic(text: string, at: number) {
    this.db.query("INSERT INTO topics (at, text) VALUES (?1, ?2)").run(at, text);
  }

  recentTopics(limit: number): string[] {
    return this.db.query<{ text: string }, [number]>("SELECT text FROM topics ORDER BY at DESC LIMIT ?1").all(limit).map((r) => r.text);
  }

  close() {
    this.db.close();
  }

  /** Adds to a member's day. */
  add(userId: string, day: string, delta: { messages?: number; voiceSeconds?: number; beans?: number }, name?: string) {
    this.db
      .query(
        `INSERT INTO activity (user_id, day, messages, voice_seconds, beans) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (user_id, day) DO UPDATE SET messages = messages + ?3, voice_seconds = voice_seconds + ?4, beans = beans + ?5`,
      )
      .run(userId, day, delta.messages ?? 0, delta.voiceSeconds ?? 0, delta.beans ?? 0);
    if (name) this.db.query("INSERT INTO users (user_id, name) VALUES (?1, ?2) ON CONFLICT (user_id) DO UPDATE SET name = ?2").run(userId, name);
  }

  /** One member's totals from `sinceDay` on. */
  totals(userId: string, sinceDay: string): Totals {
    const row = this.db
      .query<{ beans: number | null; messages: number | null; voice: number | null; last: string | null }, [string, string]>(
        "SELECT SUM(beans) AS beans, SUM(messages) AS messages, SUM(voice_seconds) AS voice, MAX(day) AS last FROM activity WHERE user_id = ?1 AND day >= ?2",
      )
      .get(userId, sinceDay);
    const name = this.db.query<{ name: string }, [string]>("SELECT name FROM users WHERE user_id = ?1").get(userId)?.name ?? null;
    return { userId, name, beans: row?.beans ?? 0, messages: row?.messages ?? 0, voiceSeconds: row?.voice ?? 0, lastDay: row?.last ?? null };
  }

  /** Everyone with activity from `sinceDay` on, most beans first. */
  leaderboard(sinceDay: string, limit = 1000): Totals[] {
    return this.db
      .query<{ user_id: string; name: string | null; beans: number; messages: number; voice: number; last: string }, [string, number]>(
        `SELECT a.user_id, u.name, SUM(a.beans) AS beans, SUM(a.messages) AS messages, SUM(a.voice_seconds) AS voice, MAX(a.day) AS last
         FROM activity a LEFT JOIN users u ON u.user_id = a.user_id
         WHERE a.day >= ?1 GROUP BY a.user_id ORDER BY beans DESC, voice DESC LIMIT ?2`,
      )
      .all(sinceDay, limit)
      .map((r) => ({ userId: r.user_id, name: r.name, beans: r.beans, messages: r.messages, voiceSeconds: r.voice, lastDay: r.last }));
  }

  /** Streaks still alive (checked in on or after `sinceDay`), longest first. */
  topStreaks(sinceDay: string, limit: number): { userId: string; streak: number }[] {
    return this.db
      .query<{ user_id: string; streak: number }, [string, number]>("SELECT user_id, streak FROM checkins WHERE last_day >= ?1 ORDER BY streak DESC LIMIT ?2")
      .all(sinceDay, limit)
      .map((r) => ({ userId: r.user_id, streak: r.streak }));
  }

  checkin(userId: string): { lastDay: string | null; streak: number } {
    const row = this.db.query<{ last_day: string; streak: number }, [string]>("SELECT last_day, streak FROM checkins WHERE user_id = ?1").get(userId);
    return { lastDay: row?.last_day ?? null, streak: row?.streak ?? 0 };
  }

  setCheckin(userId: string, day: string, streak: number) {
    this.db.query("INSERT INTO checkins (user_id, last_day, streak) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET last_day = ?2, streak = ?3").run(userId, day, streak);
  }

  addVoiceRoom(channelId: string, ownerId: string) {
    this.db.query("INSERT OR REPLACE INTO voice_rooms (channel_id, owner_id, created_at) VALUES (?1, ?2, ?3)").run(channelId, ownerId, Date.now());
  }

  voiceRooms(): { channelId: string; ownerId: string }[] {
    return this.db.query<{ channel_id: string; owner_id: string }, []>("SELECT channel_id, owner_id FROM voice_rooms").all().map((r) => ({ channelId: r.channel_id, ownerId: r.owner_id }));
  }

  removeVoiceRoom(channelId: string) {
    this.db.query("DELETE FROM voice_rooms WHERE channel_id = ?1").run(channelId);
  }

  brewPost(messageId: string): string | null {
    return this.db.query<{ post_id: string }, [string]>("SELECT post_id FROM brews WHERE message_id = ?1").get(messageId)?.post_id ?? null;
  }

  setBrewPost(messageId: string, postId: string) {
    this.db.query("INSERT OR REPLACE INTO brews (message_id, post_id) VALUES (?1, ?2)").run(messageId, postId);
  }

  get(key: string): string | null {
    return this.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?1").get(key)?.value ?? null;
  }

  set(key: string, value: string) {
    this.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)").run(key, value);
  }
}
