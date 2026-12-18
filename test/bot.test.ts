import { expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { checkinBeans, countedVoice, dayKey, daysBefore, duration, fill, hourIn, nextRank, nextStreak, type Rank, rankChanges, rankFor } from "../bot/logic.ts";
import { Store } from "../bot/store.ts";

const RANKS: Rank[] = [
  { name: "🥐 Regular", beans: 30, roleId: "100000000000000001" },
  { name: "🫘 Coffee Addict", beans: 300, roleId: "100000000000000002" },
  { name: "🏆 Café Legend", beans: 1000, roleId: "100000000000000003" },
];
const [REGULAR, ADDICT, LEGEND] = RANKS.map((r) => r.roleId) as [string, string, string];

test("days and hours are the café's, not the server clock's", () => {
  const lateUtc = new Date("2026-12-18T20:30:00Z"); // 03:30 on the 19th in Vietnam
  expect(dayKey(lateUtc, "UTC")).toBe("2026-12-18");
  expect(dayKey(lateUtc, "Asia/Ho_Chi_Minh")).toBe("2026-12-19");
  expect(hourIn(lateUtc, "Asia/Ho_Chi_Minh")).toBe(3);
  expect(daysBefore(lateUtc, "Asia/Ho_Chi_Minh", 29)).toBe("2026-11-20");
  expect(daysBefore(new Date("2026-03-01T05:00:00Z"), "UTC", 1)).toBe("2026-02-28");
});

test("ranks: the highest one reached, and the next one up", () => {
  expect(rankFor(0, RANKS)).toBeNull();
  expect(rankFor(30, RANKS)?.name).toBe("🥐 Regular");
  expect(rankFor(999, RANKS)?.name).toBe("🫘 Coffee Addict");
  expect(nextRank(299, RANKS)?.name).toBe("🫘 Coffee Addict");
  expect(nextRank(5000, RANKS)).toBeNull();
});

test("rank changes: up always; down only with demotion on, so the first month strips nobody", () => {
  // promotion: add the new rank, drop the lower one
  expect(rankChanges([REGULAR], RANKS[1]!, RANKS, false)).toEqual({ add: [ADDICT], remove: [REGULAR] });
  // already there
  expect(rankChanges([ADDICT, "other"], RANKS[1]!, RANKS, false)).toEqual({ add: [], remove: [] });
  // fallen below their rank, demotion off: they keep it, and get nothing lower
  expect(rankChanges([LEGEND], RANKS[0]!, RANKS, false)).toEqual({ add: [], remove: [] });
  expect(rankChanges([REGULAR], null, RANKS, false)).toEqual({ add: [], remove: [] });
  // demotion on: down to what they've earned, or no rank at all
  expect(rankChanges([LEGEND], RANKS[0]!, RANKS, true)).toEqual({ add: [REGULAR], remove: [LEGEND] });
  expect(rankChanges([REGULAR, "staff"], null, RANKS, true)).toEqual({ add: [], remove: [REGULAR] });
  // never touches roles that aren't ranks
  expect(rankChanges(["staff"], null, RANKS, true)).toEqual({ add: [], remove: [] });
});

test("voice counts only people who can hear, together, outside ignored channels", () => {
  const seat = (userId: string, channelId: string, extra: { bot?: boolean; deaf?: boolean } = {}) => ({ userId, channelId, bot: false, deaf: false, ...extra });
  const seats = [
    seat("a", "lounge"),
    seat("b", "lounge"),
    seat("c", "lounge", { deaf: true }), // deafened: not counted
    seat("d", "alone"), // by themselves
    seat("e", "alone2"),
    seat("bot", "alone2", { bot: true }), // a bot doesn't make company
    seat("f", "afk"),
    seat("g", "afk"),
  ];
  expect(countedVoice(seats, 2, new Set(["afk"]))).toEqual(["a", "b"]);
  expect(countedVoice(seats, 1, new Set(["afk"]))).toEqual(["a", "b", "d", "e"]);
});

test("check-in streaks and their beans", () => {
  expect(nextStreak(null, 0, "2026-12-19")).toBe(1);
  expect(nextStreak("2026-12-19", 4, "2026-12-19")).toBeNull();
  expect(nextStreak("2026-12-18", 4, "2026-12-19")).toBe(5);
  expect(nextStreak("2026-12-31", 9, "2027-01-01")).toBe(10);
  expect(nextStreak("2026-12-16", 4, "2026-12-19")).toBe(1);
  expect([1, 2, 7, 30].map((s) => checkinBeans(s, 10, 2))).toEqual([10, 12, 22, 22]);
});

test("helpers: placeholders and durations", () => {
  expect(fill("{user} orders a {drink} {nope}", { user: "<@1>", drink: "latte" })).toBe("<@1> orders a latte {nope}");
  expect([0, 59, 60, 3600, 12_345].map(duration)).toEqual(["0m", "0m", "1m", "1h 0m", "3h 25m"]);
});

test("store: days add up, the window and the leaderboard sum them, check-ins and rooms are kept", () => {
  const s = new Store(":memory:");
  s.add("u1", "2026-12-01", { messages: 5, beans: 5 }, "sam");
  s.add("u1", "2026-12-19", { voiceSeconds: 600, beans: 10 });
  s.add("u1", "2026-12-19", { messages: 1, beans: 1 });
  s.add("u2", "2026-12-19", { beans: 50 }, "alex");
  expect(s.totals("u1", "2026-12-10")).toEqual({ userId: "u1", name: "sam", beans: 11, messages: 1, voiceSeconds: 600, lastDay: "2026-12-19" });
  expect(s.totals("u1", "0000-00-00").beans).toBe(16);
  expect(s.totals("nobody", "0000-00-00")).toMatchObject({ beans: 0, lastDay: null, name: null });
  expect(s.leaderboard("2026-12-10").map((r) => [r.name, r.beans])).toEqual([["alex", 50], ["sam", 11]]);
  s.setCheckin("u1", "2026-12-19", 3);
  expect(s.checkin("u1")).toEqual({ lastDay: "2026-12-19", streak: 3 });
  s.addVoiceRoom("c1", "u1");
  expect(s.voiceRooms()).toEqual([{ channelId: "c1", ownerId: "u1" }]);
  s.removeVoiceRoom("c1");
  expect(s.voiceRooms()).toEqual([]);
  s.setBrewPost("m1", "p1");
  expect(s.brewPost("m1")).toBe("p1");
  s.set("k", "v");
  expect(s.get("k")).toBe("v");
  s.close();
});

test("config: defaults fill in, enabled features must name their channels and roles, mistakes are all listed", () => {
  const c = parseConfig({ $comment: "hi", guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", voice: { enabled: true } });
  expect(c.voice).toEqual({ enabled: true, minHumans: 2, ignoreChannels: [] });
  expect(c.beans.windowDays).toBe(30);
  expect(() => parseConfig({ guildId: "x" })).toThrow("guildId must be a Discord ID");
  expect(() => parseConfig({ guildId: "100000000000000000", colour: 1 })).toThrow('unknown setting "colour"');
  let message = "";
  try {
    parseConfig({ guildId: "100000000000000000", timeZone: "Mars/Base", bestBrews: { enabled: true }, order: { enabled: true } });
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).toContain("Mars/Base");
  expect(message).toContain("bestBrews.channelId");
  expect(message).toContain("order.menu needs 1-25 drinks");
});

test("the example config is valid", async () => {
  expect(() => parseConfig(JSON.parse(require("node:fs").readFileSync("config/bot.example.json", "utf8")))).not.toThrow();
});
