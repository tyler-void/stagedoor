// mini-monster's rules, with no Discord in them, so they can be tested on their own.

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

export function pick<T>(items: T[], random: () => number = Math.random): T | undefined {
  return items.length ? items[Math.floor(random() * items.length)] : undefined;
}

/** "3h 25m", "12m", "0m". */
export function duration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
