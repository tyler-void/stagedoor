// What mini-monster remembers, in one SQLite file: activity per member per day, check-ins, the
// voice rooms it made, the posts on the best-brews board, and a few settings of its own.

import { Database } from "bun:sqlite";

export interface Totals {
  userId: string;
  name: string | null;
  beans: number;
  messages: number;
  voiceSeconds: number;
  lastDay: string | null;
}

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
    `);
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
