// mini-monster's rules, with no Discord in them, so they can be tested on their own.

import { lunarDate } from "./lunar.ts";

export interface Rank {
  /** Shown in messages, e.g. "🥐 Regular". */
  name: string;
  /** Beans needed within the rolling window. */
  beans: number;
  roleId: string;
}

/** The calendar day of `at` in `timeZone`, as YYYY-MM-DD. */
export function dayKey(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The day `days` days before the day of `at`. */
export function daysBefore(at: Date, timeZone: string, days: number): string {
  const [y, m, d] = dayKey(at, timeZone).split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/** The hour (0-23) of `at` in `timeZone`. */
export function hourIn(at: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(at));
}

/** The highest rank `beans` reaches, or null below the first. */
export function rankFor(beans: number, ranks: Rank[]): Rank | null {
  let best: Rank | null = null;
  for (const r of ranks) if (beans >= r.beans && (!best || r.beans > best.beans)) best = r;
  return best;
}

/** The next rank up from `beans`, or null at the top. */
export function nextRank(beans: number, ranks: Rank[]): Rank | null {
  return [...ranks].sort((a, b) => a.beans - b.beans).find((r) => r.beans > beans) ?? null;
}

/**
 * Which rank roles to add and remove so a member holds exactly `target`. Going up always happens;
 * going down (losing a higher rank) only when `demote` is on, so nobody is stripped before the bot
 * has watched them for a whole window.
 */
export function rankChanges(held: string[], target: Rank | null, ranks: Rank[], demote: boolean): { add: string[]; remove: string[] } {
  const has = new Set(held);
  const heldRanks = ranks.filter((r) => has.has(r.roleId));
  // Without demotion, someone already above the target keeps what they have.
  if (!demote && heldRanks.some((r) => r.beans > (target?.beans ?? Number.NEGATIVE_INFINITY))) return { add: [], remove: [] };
  return {
    add: target && !has.has(target.roleId) ? [target.roleId] : [],
    remove: heldRanks.filter((r) => r.roleId !== target?.roleId).map((r) => r.roleId),
  };
}

/** The streak after checking in on `today`, given the last check-in day; null if already in today. */
export function nextStreak(lastDay: string | null, streak: number, today: string): number | null {
  if (lastDay === today) return null;
  if (lastDay === null) return 1;
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return lastDay === yesterday ? streak + 1 : 1;
}

/** Beans for a check-in: the base, plus a bonus per day of streak after the first, up to a week. */
export function checkinBeans(streak: number, base: number, bonus: number): number {
  return base + Math.min(Math.max(streak - 1, 0), 6) * bonus;
}

export interface VoiceSeat {
  userId: string;
  channelId: string;
  bot: boolean;
  /** Deafened, by themselves or a moderator: listening to nothing, so not counted. */
  deaf: boolean;
}

/**
 * Who earns voice time right now: people who can hear, in a channel that isn't ignored, with at
 * least `minHumans` people who can hear in it (sitting alone in a channel doesn't count).
 */
export function countedVoice(seats: VoiceSeat[], minHumans: number, ignore: Set<string>): string[] {
  const listening = seats.filter((s) => !s.bot && !s.deaf && !ignore.has(s.channelId));
  const perChannel = new Map<string, number>();
  for (const s of listening) perChannel.set(s.channelId, (perChannel.get(s.channelId) ?? 0) + 1);
  return listening.filter((s) => (perChannel.get(s.channelId) ?? 0) >= minHumans).map((s) => s.userId);
}

/** Fills {name}-style placeholders; unknown ones are left as they are. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all);
}

/**
 * Someone's usual: the drink they ordered most for themselves, at least `least` times and still on the
 * menu; the one ordered last wins a tie. Null when they have none.
 */
export function usualOf(orders: { at: number; by: string; for: string; drink: string }[], userId: string, menu: string[], least = 3): string | null {
  const per = new Map<string, { n: number; last: number }>();
  for (const o of orders) {
    if (o.for !== userId || o.by !== userId || !menu.includes(o.drink)) continue;
    const d = per.get(o.drink) ?? { n: 0, last: 0 };
    per.set(o.drink, { n: d.n + 1, last: Math.max(d.last, o.at) });
  }
  const [top] = [...per].filter(([, d]) => d.n >= least).sort(([, a], [, b]) => b.n - a.n || b.last - a.last);
  return top?.[0] ?? null;
}

export function pick<T>(items: T[], random: () => number = Math.random): T | undefined {
  return items.length ? items[Math.floor(random() * items.length)] : undefined;
}

/**
 * What a day is, from the settings' `occasions`: keys are "12-24" (month-day) or "lunar 8-15", and
 * "lunar 1-0" is the eve of lunar 1-1 (a lunar year ends on the 29th or the 30th). Null on an
 * ordinary day. Lunar days are Vietnam's (lunar.ts), and leap months hold no occasions.
 */
export function occasionOn(day: string, occasions: Record<string, string>): string | null {
  const solar = day.slice(5);
  const key = Object.keys(occasions).find((k) => k === solar || (k.startsWith("lunar ") && lunarKeys(day).includes(k)));
  return key === undefined ? null : (occasions[key] as string);
}

function lunarKeys(day: string): string[] {
  const key = (d: string) => {
    const l = lunarDate(d);
    return l.leap ? "" : `lunar ${l.month}-${l.day}`;
  };
  const tomorrow = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return [key(day), ...(key(tomorrow) === "lunar 1-1" ? ["lunar 1-0"] : [])];
}

export const MAX_POLL_OPTIONS = 10;
/** As Discord counts it: an emoji is two or more, so a whole answer always fits a button's 80. */
export const POLL_OPTION_LENGTH = 55;

/** The first `max` of a text by Discord's count, never ending in half a character. */
export const cut = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** A member's poll answer, tidied to one plain line, or why it can't be one. The AI reads it after this. */
export function cleanOption(raw: string): { ok: true; text: string } | { ok: false; why: string } {
  // What can't be seen can hide or reorder text, or say things only the AI reads: control, format,
  // unassigned and private characters, broken halves of characters, blank "letters", tags and extra
  // variation selectors. The joiner stays, since emoji are built with it. Marks stack three high at most.
  // England's, Scotland's and Wales' flags are spelled with such tags, so those stay whole.
  const text = raw
    .normalize("NFC")
    .replace(/(\u{1F3F4}[\u{E0061}-\u{E007A}]{4,6}\u{E007F})|(?!\u200D)[\p{C}\u115F\u1160\u3164\uFFA0\u{E0100}-\u{E01EF}]/gu, (_, flag?: string) => flag ?? " ")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}\p{RI}]/u.test(text)) return { ok: false, why: "there's nothing to read in it" };
  if (text.length > POLL_OPTION_LENGTH) return { ok: false, why: `it's over ${POLL_OPTION_LENGTH} characters` };
  if (/https?:|www\.|discord\.(gg|com)|\b[\w-]+\.(com|net|gg|vn|io|me|xyz)\b/i.test(text)) return { ok: false, why: "no links in answers" };
  if (/<(?:[@#:\/]|a:|t:|id:)|@everyone|@here/i.test(text)) return { ok: false, why: "no tags in answers" };
  return { ok: true, text };
}

/** The same answer but for capitals. Accents count: "ma" and "má" are different words. */
export const sameAnswer = (a: string, b: string) => plain(a) === plain(b);
const plain = (s: string) => s.replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();

/** "▰▰▰▱▱▱▱▱▱▱": a share of the votes, ten blocks wide. */
export function pollBar(votes: number, total: number): string {
  const full = total ? Math.round((10 * votes) / total) : 0;
  return "▰".repeat(full) + "▱".repeat(10 - full);
}

export type Pin = number | "last";

/**
 * The nickname ladder's numbers: members with activity get 1, 2, 3… in the order given (most beans
 * first); everyone else follows, shuffled. Only IDs in `everyone` get a number. A pinned member keeps
 * their number ("last": the ladder's biggest) whatever their activity, and the others are numbered
 * around them.
 */
export function ladder(active: string[], everyone: string[], random: () => number = Math.random, pinned: Record<string, Pin> = {}): Map<string, number> {
  const present = new Set(everyone);
  const pins = everyone.filter((id) => pinned[id] !== undefined);
  const isPinned = new Set(pins);
  const ranked = [...new Set(active)].filter((id) => present.has(id) && !isPinned.has(id));
  const placed = new Set(ranked);
  const rest = everyone.filter((id) => !placed.has(id) && !isPinned.has(id));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j] as string, rest[i] as string];
  }
  const numbers = new Map<string, number>();
  let last = everyone.length;
  for (const id of pins) {
    const pin = pinned[id] as Pin;
    numbers.set(id, pin === "last" ? last-- : pin);
  }
  const taken = new Set(numbers.values());
  let n = 1;
  for (const id of [...ranked, ...rest]) {
    while (taken.has(n)) n++;
    numbers.set(id, n++);
  }
  return numbers;
}

/** A ladder nickname: the format with `{n}` filled in, cut to Discord's 32 characters. */
export function ladderNick(format: string, n: number): string {
  return fill(format, { n: String(n) }).slice(0, 32);
}

/** Whether a nickname is one the ladder gave (so restoring never overwrites a name a member chose since). */
export function isLadderNick(format: string, nick: string | null): boolean {
  if (!nick) return false;
  const pattern = format.split("{n}").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\d+");
  return new RegExp(`^${pattern}$`).test(nick);
}

/**
 * Whether a nickname reads as a ladder name, loosely: it starts like the format, accents and case
 * ignored ("dep trai 3", "ĐẸP TRAI"). A member giving themselves one means "put me on the ladder".
 */
export function looksLikeLadder(format: string, nick: string | null): boolean {
  if (!nick) return false;
  const prefix = foldName(format.split("{n}")[0] ?? "");
  return prefix.length > 0 && foldName(nick).startsWith(prefix);
}

/**
 * The next step up the ladder for one member, from the leaderboard rows (most beans first) of those
 * on it: the member just ahead and the beans needed to pass them, "top", or null without beans.
 */
export function climb(rows: { userId: string; beans: number }[], userId: string): { aheadId: string; need: number } | "top" | null {
  const at = rows.findIndex((r) => r.userId === userId);
  if (at === -1) return null;
  if (at === 0) return "top";
  const ahead = rows[at - 1] as { userId: string; beans: number };
  return { aheadId: ahead.userId, need: Math.max(1, ahead.beans - (rows[at] as { beans: number }).beans + 1) };
}

/** "3h 25m", "12m", "0m". */
export function duration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** Night, for the night owl: from midnight until 5 in the morning. */
export function isNight(hour: number): boolean {
  return hour >= 0 && hour < 5;
}

/** What an achievement check can see about one member. */
export interface AchievementStats {
  nightSecondsToday: number;
  sessionMs: number;
  companions: { userId: string; seconds: number }[];
  voiceSecondsAllTime: number;
  messagesAllTime: number;
  streak: number;
  /** Days since they were last active before today, or null if today is their first day. */
  daysAway: number | null;
}

export interface Achievement {
  key: string;
  name: string;
  /** How to get it, shown before it's earned. */
  hint: string;
  /** Shown when it's earned: "{user} ..." */
  line: string;
  earned(s: AchievementStats): boolean;
}

const HOUR = 3600;

export const ACHIEVEMENTS: Achievement[] = [
  { key: "night_owl", name: "🦉 Night Owl", hint: "An hour in voice between midnight and 5 am", line: "{user} spent an hour in voice after midnight. Go to sleep! 🦉", earned: (s) => s.nightSecondsToday >= HOUR },
  { key: "marathon", name: "🏃 Marathon", hint: "5 hours in voice without a break", line: "{user} stayed in voice for 5 hours straight. Hydrate! 🏃", earned: (s) => s.sessionMs >= 5 * HOUR * 1000 },
  { key: "social_butterfly", name: "🦋 Social Butterfly", hint: "Share voice with 10 different people", line: "{user} has hung out in voice with 10 different people! 🦋", earned: (s) => s.companions.filter((c) => c.seconds >= 300).length >= 10 },
  { key: "ride_or_die", name: "🤝 Ride or Die", hint: "20 hours in voice with the same person", line: "{user} and {partner} have spent 20 hours in voice together. Certified duo 🤝", earned: (s) => (s.companions[0]?.seconds ?? 0) >= 20 * HOUR },
  { key: "furniture", name: "🛋️ Part of the Furniture", hint: "100 hours in voice", line: "{user} has 100 hours in voice. They basically live at the café now 🛋️", earned: (s) => s.voiceSecondsAllTime >= 100 * HOUR },
  { key: "chatterbox", name: "💬 Chatterbox", hint: "1,000 messages", line: "{user} just sent their 1,000th message 💬", earned: (s) => s.messagesAllTime >= 1000 },
  { key: "streak_7", name: "🔥 On Fire", hint: "A 7-day check-in streak", line: "{user} checked in 7 days in a row 🔥", earned: (s) => s.streak >= 7 },
  { key: "streak_30", name: "☄️ Unstoppable", hint: "A 30-day check-in streak", line: "{user} checked in 30 days in a row. Unstoppable ☄️", earned: (s) => s.streak >= 30 },
  { key: "comeback", name: "🔁 The Comeback", hint: "Come back after a month away", line: "Look who's back! {user} returned after {days} days away 🔁", earned: (s) => s.daysAway !== null && s.daysAway >= 30 },
];

/** Whole days from `earlier` to `later` (both YYYY-MM-DD). */
export function daysBetween(earlier: string, later: string): number {
  return Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86_400_000);
}

/**
 * A full-text query from a question: its words (accents don't matter to the index), each quoted so
 * nothing in them is read as query syntax, joined with OR. Words that stand side by side are looked
 * for together too: most Vietnamese words are two syllables ("đấm nhau"), and either one alone finds
 * anything. Null when there's nothing to search for.
 */
export function searchQuery(question: string, max = 12): string | null {
  const all = question.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u);
  const telling = (w: string | undefined) => w !== undefined && w.length >= 2 && !STOPWORDS.has(w);
  const words = [...new Set(all.filter(telling))].slice(0, max);
  const pairs = [...new Set(all.flatMap((w, n) => (telling(w) && telling(all[n + 1]) ? [`${w} ${all[n + 1]}`] : [])))].slice(0, max);
  return words.length ? [...pairs, ...words].map((w) => `"${w}"`).join(" OR ") : null;
}

const STOPWORDS = new Set([
  "the", "and", "for", "what", "who", "when", "where", "why", "how", "did", "does", "was", "were", "are", "is", "you", "we", "our", "that", "this", "with", "about", "have", "has", "can", "it", "of", "to", "in", "on", "at", "do", "be",
  "là", "và", "của", "có", "không", "gì", "ai", "nào", "khi", "đã", "được", "cho", "này", "thì", "mà", "với", "những", "các", "một", "bao", "nhiêu", "sao", "vậy", "nhỉ", "à", "ạ", "ơi", "hả",
  // How people talk to and about each other here, in every other message.
  "chú", "tao", "mày", "tui", "tôi", "mình", "tụi", "bây", "nó", "ổng", "bả", "thằng", "đứa", "mấy", "kia", "đó", "đây", "kìa", "thế", "rồi", "đang", "còn", "cũng", "đi", "ở", "ra", "vô", "vào", "lại", "nha", "nhé", "nè", "dạ", "ừ", "thôi", "thui", "zậy", "zay", "hông", "hong", "ko", "khong", "duoc", "dc", "đc", "nay",
]);

/** One line of daily-drip's match log, checked; null if it isn't a match row. */
export function parseMatchLine(line: string): {
  matchId: string; puuid: string; at: number; queue: string; map: string; riotName: string | null; agent: string;
  result: "win" | "loss" | "draw"; kills: number | null; deaths: number | null; assists: number | null; acs: number | null; rounds: number;
} | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const at = typeof o.at === "string" ? Date.parse(o.at) : Number.NaN;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  if (typeof o.matchId !== "string" || typeof o.puuid !== "string" || Number.isNaN(at)) return null;
  if (o.result !== "win" && o.result !== "loss" && o.result !== "draw") return null;
  return {
    matchId: o.matchId,
    puuid: o.puuid,
    at,
    queue: String(o.queue ?? "?"),
    map: String(o.map ?? "?"),
    riotName: typeof o.riotName === "string" ? o.riotName : null,
    agent: String(o.agent ?? "?"),
    result: o.result,
    kills: num(o.kills),
    deaths: num(o.deaths),
    assists: num(o.assists),
    acs: num(o.acs),
    rounds: num(o.rounds) ?? 0,
  };
}

/** A match as a sentence, for the search index and the model. */
export function matchSentence(m: { riotName: string | null; agent: string; map: string; queue: string; result: string; kills: number | null; deaths: number | null; assists: number | null; acs: number | null; at: number }, timeZone: string): string {
  const kda = m.kills === null ? "" : ` with ${m.kills}/${m.deaths}/${m.assists}`;
  const acs = m.acs === null ? "" : `, ACS ${m.acs}`;
  return `Valorant ${m.queue} on ${m.map}, ${dayKey(new Date(m.at), timeZone)}: ${m.riotName ?? "a member"} played ${m.agent} and ${m.result === "win" ? "won" : m.result === "loss" ? "lost" : "drew"}${kda}${acs}.`;
}

/** A name folded for matching: lower case, no accents (đ → d), words separated by single spaces. */
export function foldName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The members a question is about: everyone tagged in it, then everyone one of whose names (display
 * name, global name, username) appears in it as whole words, accents and case ignored. Names shorter
 * than 3 letters are too easy to hit by accident and are skipped.
 */
export function peopleIn(question: string, people: { id: string; names: (string | null | undefined)[] }[], max = 3): string[] {
  const found = [...question.matchAll(/<@!?(\d+)>/g)].map((m) => m[1] as string);
  const text = ` ${foldName(question)} `;
  const scored: { id: string; length: number }[] = [];
  for (const p of people) {
    if (found.includes(p.id)) continue;
    const best = Math.max(0, ...p.names.map((n) => foldName(n ?? "")).filter((n) => n.length >= 3 && text.includes(` ${n} `)).map((n) => n.length));
    if (best) scored.push({ id: p.id, length: best });
  }
  // Longer names first: "han xeng" is a better match than a stray "han".
  return [...found, ...scored.sort((a, b) => b.length - a.length).map((s) => s.id)].slice(0, max);
}

/** Discord's <@id>, <@&id> and <#id> tags as readable names. */
export function untag(text: string, names: { user(id: string): string; role(id: string): string; channel?(id: string): string }): string {
  return text
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${names.user(id)}`)
    .replace(/<@&(\d+)>/g, (_, id: string) => `@${names.role(id)}`)
    .replace(/<#(\d+)>/g, (tag, id: string) => (names.channel ? `#${names.channel(id)}` : tag)); // without `channel`, the tag stays
}

/**
 * Who earlier turns talked about, the most recent first: in each turn (newest first) the people named
 * in the question come before those tagged in the answer. `exclude` (the asker, the bot) never counts.
 * The first one is who "nó", "ổng", "thằng đó" or "him" means when no name is given.
 */
export function talkedAbout(turns: { question: string; answer: string }[], people: { id: string; names: (string | null | undefined)[] }[], exclude: string[]): string[] {
  const out: string[] = [];
  for (const t of [...turns].reverse()) {
    for (const id of [...peopleIn(t.question, people, 10), ...[...t.answer.matchAll(/<@!?(\d+)>/g)].map((m) => m[1] as string)]) {
      if (!exclude.includes(id) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}
