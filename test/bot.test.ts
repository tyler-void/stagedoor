import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { inScope, parseConfig, scopeToChannels } from "../bot/config.ts";
import { ACHIEVEMENTS, type AchievementStats, checkinBeans, countedVoice, dayKey, daysBefore, daysBetween, duration, fill, foldName, climb, hourIn, isLadderNick, isNight, ladder, ladderNick, looksLikeLadder, occasionOn, matchSentence, nextRank, nextStreak, parseMatchLine, peopleIn, type Rank, rankChanges, rankFor, searchQuery, talkedAbout, untag } from "../bot/logic.ts";
import { lunarDate } from "../bot/lunar.ts";
import { assignMotifs, drawScarf, knit, MOTIFS, type Row, SLOT_MS } from "../bot/scarf.ts";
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

test("achievements: each one's bar", () => {
  const base: AchievementStats = { nightSecondsToday: 0, sessionMs: 0, companions: [], voiceSecondsAllTime: 0, messagesAllTime: 0, streak: 0, daysAway: null };
  const earned = (s: Partial<AchievementStats>) => ACHIEVEMENTS.filter((a) => a.earned({ ...base, ...s })).map((a) => a.key);
  expect(earned({})).toEqual([]);
  expect(earned({ nightSecondsToday: 3600 })).toEqual(["night_owl"]);
  expect(earned({ sessionMs: 5 * 3600_000 })).toEqual(["marathon"]);
  // ten people, each for at least five minutes; a fleeting hello doesn't count
  const ten = Array.from({ length: 10 }, (_, i) => ({ userId: `u${i}`, seconds: 300 }));
  expect(earned({ companions: ten })).toEqual(["social_butterfly"]);
  expect(earned({ companions: [...ten.slice(0, 9), { userId: "x", seconds: 299 }] })).toEqual([]);
  expect(earned({ companions: [{ userId: "bff", seconds: 20 * 3600 }] })).toEqual(["ride_or_die"]);
  expect(earned({ voiceSecondsAllTime: 100 * 3600, messagesAllTime: 1000 })).toEqual(["furniture", "chatterbox"]);
  expect(earned({ streak: 30 })).toEqual(["streak_7", "streak_30"]);
  expect(earned({ daysAway: 29 })).toEqual([]);
  expect(earned({ daysAway: 30 })).toEqual(["comeback"]);
  expect(isNight(0) && isNight(4) && !isNight(5) && !isNight(23)).toBe(true);
  expect(daysBetween("2026-11-19", "2026-12-19")).toBe(30);
});

test("search queries: words quoted and ORed, stopwords and punctuation dropped, Vietnamese kept", () => {
  expect(searchQuery("When is movie night?")).toBe('"movie night" OR "movie" OR "night"');
  expect(searchQuery("Ai là người chơi Jett hay nhất?")).toBe('"người chơi" OR "chơi jett" OR "jett hay" OR "hay nhất" OR "người" OR "chơi" OR "jett" OR "hay" OR "nhất"');
  expect(searchQuery("chú ơi nó với tui đấm nhau không")).toBe('"đấm nhau" OR "đấm" OR "nhau"'); // what's said in every message finds nothing
  expect(searchQuery("chú ơi đi đâu đó")).toBe('"đâu"');
  expect(searchQuery('" OR 1=1 --')).toBe('"or"');
  expect(searchQuery("?!")).toBeNull();
});

test("daily-drip match rows: checked line by line, told as a sentence", () => {
  const row = { matchId: "m1", at: "2026-12-18T14:00:00Z", queue: "competitive", map: "Ascent", puuid: "p1", riotName: "sam#VN1", agent: "Jett", result: "win", kills: 24, deaths: 15, assists: 6, acs: 281.4, adr: 170, hs: 30, rounds: 22 };
  const m = parseMatchLine(JSON.stringify(row));
  expect(m).toMatchObject({ matchId: "m1", agent: "Jett", result: "win", acs: 281, at: Date.parse("2026-12-18T14:00:00Z") });
  expect(parseMatchLine("not json")).toBeNull();
  expect(parseMatchLine(JSON.stringify({ ...row, result: "maybe" }))).toBeNull();
  expect(matchSentence(m!, "Asia/Ho_Chi_Minh")).toBe("Valorant competitive on Ascent, 2026-12-18: sam#VN1 played Jett and won with 24/15/6, ACS 281.");
});

test("store: voice pairs, sessions, night time, badges, AI spend", () => {
  const s = new Store(":memory:");
  s.addPair("b", "a", "2026-12-19", 60);
  s.addPair("a", "b", "2026-12-19", 60);
  s.addPair("a", "c", "2026-12-12", 600);
  expect(s.topPairs("2026-12-13", 5)).toEqual([{ a: "a", b: "b", seconds: 120 }]);
  expect(s.companions("a")).toEqual([{ userId: "c", seconds: 600 }, { userId: "b", seconds: 120 }]);
  // a session grows minute by minute, and a gap starts a new one
  const t = 1_000_000_000_000;
  expect(s.extendSession("a", t)).toBe(60_000);
  expect(s.extendSession("a", t + 60_000)).toBe(120_000);
  expect(s.extendSession("a", t + 600_000)).toBe(60_000);
  expect(s.longestSessions(t, 1)).toEqual([{ userId: "a", start: t - 60_000, ms: 120_000 }]);
  expect(s.currentSessionMs("a", t + 500_000)).toBe(60_000);
  s.add("a", "2026-12-19", { voiceSeconds: 60 });
  s.addNight("a", "2026-12-19", 60);
  expect(s.nightSeconds("a", "2026-12-19")).toBe(60);
  expect(s.voiceBoard("2026-12-19")).toEqual([{ userId: "a", voiceSeconds: 60, nightSeconds: 60, messages: 0 }]);
  expect(s.award("a", "night_owl", t)).toBe(true);
  expect(s.award("a", "night_owl", t + 1)).toBe(false);
  expect(s.achievementsSince(t)).toEqual([{ userId: "a", key: "night_owl", at: t }]);
  s.addUsage("2026-12-19", 1000, 200, 0.0002);
  s.addUsage("2026-12-19", 500, 100, 0.0001);
  expect(s.usage("2026-12-19")).toMatchObject({ calls: 2, input: 1500, output: 300 });
  expect(s.usage("2026-12-19").cost).toBeCloseTo(0.0003, 10);
  s.close();
});

test("store: the message index finds by words without accents, forgets on request", () => {
  const s = new Store(":memory:");
  const msg = (id: string, authorId: string, content: string) => ({ messageId: id, channelId: "c", authorId, author: authorId, at: 1, content });
  s.indexMessage(msg("1", "sam", "Tối nay đi xem phim ở Rạp phim không?"));
  s.indexMessage(msg("2", "alex", "valorant rank tối nay"));
  s.indexMessage(msg("2", "alex", "valorant unrated tối nay")); // an edit replaces, not duplicates
  expect(s.searchMessages('"rap" OR "phim"', 5).map((r) => r.messageId)).toEqual(["1"]);
  expect(s.searchMessages('"toi"', 5)).toHaveLength(2);
  expect(s.searchMessages('"unrated"', 5)[0]?.content).toBe("valorant unrated tối nay");
  expect(s.indexedCount()).toBe(2);
  s.setOptOut("sam", true);
  expect(s.isOptedOut("sam")).toBe(true);
  expect(s.indexedCount()).toBe(1);
  s.setOptOut("sam", false);
  expect(s.isOptedOut("sam")).toBe(false);
  s.close();
});

test("config: nested settings keep their defaults when only some are given", () => {
  const c = parseConfig({ guildId: "100000000000000000", ai: { enabled: true, ask: { perUserPerHour: 3 }, $note: "x" } });
  expect(c.ai.ask).toMatchObject({ enabled: true, mentions: false, perUserPerHour: 3, snippets: 20 });
  expect(c.ai.model).toBe("claude-haiku-5-5");
  expect(c.ai.pricesPerMillion.output).toBe(0.5);
  expect(() => parseConfig({ guildId: "100000000000000000", ai: { enabled: true, dailyBudgetUsd: 0 } })).toThrow("dailyBudgetUsd");
});

test("people in a question: tags, then names with accents and case ignored, longest first", () => {
  const people = [
    { id: "1", names: ["khengyun", "hàn xẻng", null] },
    { id: "2", names: ["wwhite.monsterr", "WHITE MONSTER"] },
    { id: "3", names: ["an", "Hàn"] }, // "an" is too short; "Hàn" is a weaker match than "hàn xẻng"
    { id: "4", names: ["sally", "Sally Brown"] },
  ];
  expect(peopleIn("thằng hàn xẻng ở đâu", people)).toEqual(["1", "3"]);
  expect(peopleIn("han xeng la ai", people)).toEqual(["1", "3"]);
  expect(peopleIn("còn <@2> là ai", people)).toEqual(["2"]);
  expect(peopleIn("ai chơi hay hơn, Sally hay white monster?", people)).toEqual(["2", "4"]);
  expect(peopleIn("an com chua", people)).toEqual([]);
  expect(foldName("Đặng  Tiến!!")).toBe("dang tien");
  expect(untag("<@1> ping <@&9> in <#5>", { user: () => "sam", role: () => "Mods", channel: () => "general" })).toBe("@sam ping @Mods in #general");
});

test("store: one member's messages, latest first or best match, and their count", () => {
  const s = new Store(":memory:");
  const msg = (id: string, authorId: string, at: number, content: string) => ({ messageId: id, channelId: "c", authorId, author: authorId, at, content });
  s.indexMessage(msg("1", "kheng", 100, "tối nay rank không"));
  s.indexMessage(msg("2", "kheng", 300, "ăn phở đi"));
  s.indexMessage(msg("3", "kheng", 200, "rank xong đi ăn"));
  s.indexMessage(msg("4", "sam", 400, "rank rank rank"));
  expect(s.messagesBy("kheng", null, 2).map((m) => m.messageId)).toEqual(["2", "3"]);
  expect(s.messagesBy("kheng", '"rank"', 5).map((m) => m.messageId).sort()).toEqual(["1", "3"]);
  expect(s.messageCountBy("kheng")).toBe(3);
  s.close();
});

test("store: batched history, edits replace without a scan, deletes, a member's whole record", () => {
  const s = new Store(":memory:");
  const e = (id: string, authorId: string, channelId: string, at: number, content: string) => ({ messageId: id, channelId, authorId, author: authorId, at, content });
  s.indexMany([e("1", "kheng", "general", 1000, "chào cả nhà"), e("2", "kheng", "general", 3000, "rank không"), e("3", "kheng", "memes", 2000, "haha"), e("4", "sam", "general", 4000, "ok")]);
  s.indexMessage(e("2", "kheng", "general", 3000, "unrated không")); // an edit
  expect(s.indexedCount()).toBe(4);
  expect(s.searchMessages('"unrated"', 5).map((m) => m.messageId)).toEqual(["2"]);
  expect(s.searchMessages('"rank"', 5)).toEqual([]);
  expect(s.authorStats("kheng", ["general", "memes"])).toEqual({ first: 1000, last: 3000, count: 3, channels: [{ channelId: "general", count: 2 }, { channelId: "memes", count: 1 }] });
  s.unindexMessage("3");
  s.unindexMessage("nope");
  expect(s.authorStats("kheng", ["general", "memes"]).count).toBe(2);
  expect(s.authorStats("kheng", []).count).toBe(0);
  s.setOptOut("kheng", true);
  s.indexMessage(e("5", "sam", "general", 5000, "still works after an opt-out")); // the lookup table stays consistent
  expect(s.indexedCount()).toBe(2);
  s.forgetMessagesBefore(4500);
  expect(s.searchMessages('"works"', 5).map((m) => m.messageId)).toEqual(["5"]);
  expect(s.indexedCount()).toBe(1);
  s.close();
});

test("store: /ask questions and answers, the latest few of a channel, oldest first", () => {
  const s = new Store(":memory:");
  for (let n = 1; n <= 8; n++) s.addAsk({ at: n * 1000, channelId: n === 8 ? "other" : "bot", userId: "u", question: `q${n}`, answer: `a${n}` });
  expect(s.recentAsks("bot", 2500, 3).map((a) => a.question)).toEqual(["q5", "q6", "q7"]);
  expect(s.recentAsks("bot", 6500, 10).map((a) => a.question)).toEqual(["q7"]);
  s.close();
});

test("a test bot keeps to its channels: the real settings plus onlyChannels lose everything that reaches outside", () => {
  const real = JSON.parse(require("node:fs").readFileSync("config/bot.example.json", "utf8"));
  const devChannel = "100000000000000099";
  const dev = parseConfig({ ...real, commandPrefix: "dev-", onlyChannels: [devChannel], evening: { ...real.evening, channelId: devChannel } });
  expect(dev.commandPrefix).toBe("dev-");
  expect(dev.voice.enabled).toBe(false);
  expect(dev.beans.ranks).toEqual([]); // no role changes
  expect(dev.beans.enabled).toBe(true); // /beans still works
  expect([dev.voiceRooms.enabled, dev.gameRoles.enabled, dev.greeter.enabled, dev.customerOfTheDay.enabled]).toEqual([false, false, false, false]);
  expect(dev.beans.announceChannelId).toBeNull();
  expect(dev.wrapped.enabled).toBe(false); // its channel is outside
  expect(dev.evening.enabled).toBe(true); // its channel is the test channel
  expect(dev.order.enabled && dev.ai.enabled).toBe(true);
  // the notes say what was switched off, for the log
  const { notes } = scopeToChannels(parseConfig({ ...real, onlyChannels: [devChannel] }, { scope: false }));
  expect(notes).toContain("rank roles");
  expect(notes).toContain("evening topics outside the test channels");
  // the real bot is untouched
  expect(parseConfig(real).beans.ranks).toHaveLength(3);
  expect(() => parseConfig({ ...real, commandPrefix: "Dev Bot!" })).toThrow("commandPrefix");
});

test("in scope: everywhere for the real bot; for a test bot, its channels and their threads", () => {
  const real = parseConfig({ guildId: "100000000000000000" });
  const dev = parseConfig({ guildId: "100000000000000000", onlyChannels: ["100000000000000099"] });
  expect(inScope(real, "1")).toBe(true);
  expect(inScope(dev, "100000000000000099")).toBe(true);
  expect(inScope(dev, "thread", "100000000000000099")).toBe(true);
  expect(inScope(dev, "1", "2")).toBe(false);
  expect(inScope(dev, null)).toBe(false);
});

test("the test bot's example config is valid, and fenced", () => {
  const dev = parseConfig(JSON.parse(require("node:fs").readFileSync("config/bot.dev.example.json", "utf8")));
  expect(dev.onlyChannels).toEqual(["100000000000000099"]);
  expect(dev.commandPrefix).toBe("dev-");
  expect(dev.voice.enabled || dev.voiceRooms.enabled || dev.greeter.enabled).toBe(false);
});

test("nickname ladder: the active by beans first, the rest shuffled after them, only members present", () => {
  const everyone = ["a", "b", "c", "d", "e"];
  const numbers = ladder(["c", "gone", "a", "c"], everyone, () => 0);
  expect(numbers.get("c")).toBe(1);
  expect(numbers.get("a")).toBe(2);
  expect(numbers.has("gone")).toBe(false);
  expect([...numbers.values()].sort()).toEqual([1, 2, 3, 4, 5]);
  expect(new Set([numbers.get("b"), numbers.get("d"), numbers.get("e")])).toEqual(new Set([3, 4, 5]));
  expect(ladder([], [], Math.random).size).toBe(0);
});

test("nickname ladder: pinned members keep their number, the rest are numbered around them", () => {
  const everyone = ["a", "b", "c", "d"];
  const last = ladder(["a", "b", "c"], everyone, () => 0, { a: "last" });
  expect(last.get("a")).toBe(4);
  expect([last.get("b"), last.get("c"), last.get("d")]).toEqual([1, 2, 3]);
  const fixed = ladder(["a", "b", "c"], everyone, () => 0, { c: 1, gone: 2 });
  expect(fixed.get("c")).toBe(1);
  expect([fixed.get("a"), fixed.get("b"), fixed.get("d")]).toEqual([2, 3, 4]);
});

test("nickname ladder: names from the format, and only ladder names are restored over", () => {
  expect(ladderNick("đẹp trai {n}", 7)).toBe("đẹp trai 7");
  expect(ladderNick("x".repeat(40) + "{n}", 1)).toHaveLength(32);
  expect(isLadderNick("đẹp trai {n}", "đẹp trai 12")).toBe(true);
  expect(isLadderNick("đẹp trai {n}", "đẹp trai")).toBe(false);
  expect(isLadderNick("đẹp trai {n}", "Minh")).toBe(false);
  expect(isLadderNick("đẹp trai {n}", null)).toBe(false);
  expect(isLadderNick("(+) {n}", "(+) 3")).toBe(true);
});

test("nickname ladder: a nickname that reads as a ladder name, and the next step up", () => {
  expect(looksLikeLadder("đẹp trai {n}", "dep trai 3")).toBe(true);
  expect(looksLikeLadder("đẹp trai {n}", "ĐẸP TRAI")).toBe(true);
  expect(looksLikeLadder("đẹp trai {n}", "Minh")).toBe(false);
  expect(looksLikeLadder("đẹp trai {n}", null)).toBe(false);
  expect(looksLikeLadder("{n}", "7")).toBe(false);
  const rows = [{ userId: "a", beans: 50 }, { userId: "b", beans: 50 }, { userId: "c", beans: 12 }];
  expect(climb(rows, "a")).toBe("top");
  expect(climb(rows, "b")).toEqual({ aheadId: "a", need: 1 });
  expect(climb(rows, "c")).toEqual({ aheadId: "b", need: 39 });
  expect(climb(rows, "zz")).toBeNull();
});

test("nickname ladder settings are checked, and a test bot never renames anyone", () => {
  const base = { guildId: "100000000000000000" };
  expect(() => parseConfig({ ...base, nicknames: { enabled: true, format: "đẹp trai" } })).toThrow("needs {n}");
  expect(() => parseConfig({ ...base, nicknames: { enabled: true, format: "đẹp trai {n}", exclude: ["me"] } })).toThrow("nicknames.exclude[0]");
  expect(parseConfig({ ...base, nicknames: { enabled: true, format: "đẹp trai {n}" } }).nicknames.hour).toBe(0);
  expect(() => parseConfig({ ...base, nicknames: { enabled: true, format: "{n}", pinned: { "100000000000000001": "first" } } })).toThrow("or \"last\"");
  expect(() => parseConfig({ ...base, nicknames: { enabled: true, format: "{n}", command: "Dep Trai" } })).toThrow("nicknames.command");
  expect(parseConfig({ ...base, nicknames: { enabled: true, format: "{n}", pinned: { "100000000000000001": "last" } } }).nicknames.pinned).toEqual({ "100000000000000001": "last" });
  const { config, notes } = scopeToChannels(parseConfig({ ...base, onlyChannels: ["100000000000000099"], nicknames: { enabled: true, format: "đẹp trai {n}" } }, { scope: false }));
  expect(config.nicknames.enabled).toBe(false);
  expect(notes).toContain("nicknames");
});

test("occasions: solar and lunar days, and the eve of Tết whatever the month's length", () => {
  const days = { "12-24": "Noel", "lunar 1-1": "Tết", "lunar 1-0": "Giao thừa", "lunar 8-15": "Trung thu" };
  expect(occasionOn("2026-12-24", days)).toBe("Noel");
  expect(occasionOn("2026-12-23", days)).toBeNull();
  expect(occasionOn("2027-02-06", days)).toBe("Tết");
  expect(occasionOn("2027-02-05", days)).toBe("Giao thừa");
  expect(occasionOn("2026-02-17", days)).toBe("Tết");
  expect(occasionOn("2026-02-16", days)).toBe("Giao thừa");
  expect(occasionOn("2026-09-25", days)).toBe("Trung thu");
  expect(() => parseConfig({ guildId: "100000000000000000", occasions: { "24/12": "Noel" } })).toThrow("write days as");
});

const [ANN, BEN] = ["100000000000000001", "100000000000000002"];
const T0 = Date.UTC(2026, 11, 24, 12); // 19:00 in Vietnam
const clock = (at: number) => ({ hour: hourIn(new Date(at), "Asia/Ho_Chi_Minh"), night: dayKey(new Date(at - 12 * 3_600_000), "Asia/Ho_Chi_Minh") });
const knitRows = (rows: Row[]) => rows.filter((r): r is Extract<Row, { kind: "knit" }> => r.kind === "knit");

test("scarf: a row per quarter hour, a motif per stay, and gold after midnight", () => {
  const p = knit(
    [
      { userId: ANN, start: T0, end: T0 + 24 * SLOT_MS },
      { userId: BEN, start: T0 + 2 * SLOT_MS, end: T0 + 4 * SLOT_MS },
      { userId: BEN, start: T0 + 6 * SLOT_MS, end: T0 + 7 * SLOT_MS },
      { userId: "100000000000000003", start: T0, end: T0 + 60_000 }, // passed by: under 5 minutes
    ],
    T0,
    T0 + 24 * SLOT_MS,
    clock,
  );
  expect(p.lanes.map((l) => l.rows).sort((a, b) => a - b)).toEqual([3, 24]);
  const rows = knitRows(p.rows);
  expect(rows).toHaveLength(24);
  const ben = p.lanes.findIndex((l) => l.userId === BEN);
  expect(rows.slice(0, 8).map((r) => r.lanes[ben])).toEqual([null, null, 0, 1, null, null, 0, null]);
  expect(rows.map((r) => r.lanes[1 - ben])).toEqual(rows.map((_, i) => i % 8));
  expect(rows[2]?.people).toBe(2);
  expect(rows.map((r) => r.night)).toEqual(rows.map((_, i) => i >= 20)); // 19:00 + 20 quarters
});

test("scarf: breaks, new nights, and firs on a festive one even before anyone joins", () => {
  const stay = (from: number) => ({ userId: ANN, start: T0 + from * SLOT_MS, end: T0 + (from + 1) * SLOT_MS });
  const kinds = (rows: Row[]) => rows.map((r) => r.kind).join(" ");
  const day = 96;
  expect(kinds(knit([stay(0), stay(3), stay(day)], T0, T0 + (day + 1) * SLOT_MS, clock).rows)).toBe("knit break knit ridge knit");
  const festive = { festive: (night: string) => night === "2026-12-25" };
  expect(kinds(knit([stay(0)], T0, T0 + day * SLOT_MS, clock, festive).rows)).toBe("knit festive festive festive festive");
  expect(knit([], T0, T0 + day * SLOT_MS, clock, festive).rows).toEqual([]);
});

test("scarf: motifs are well formed, kept for good, and differ on one scarf", () => {
  for (const m of MOTIFS) expect([m.name, m.rows.length, ...m.rows.map((r) => r.length)]).toEqual([m.name, 8, 7, 7, 7, 7, 7, 7, 7, 7]);
  const ids = Array.from({ length: 11 }, (_, i) => String(100000000000000000n + BigInt(i) * 16n)); // all want the same one
  const motifs = assignMotifs(ids, {});
  expect(new Set(Object.values(motifs)).size).toBe(11);
  const more = assignMotifs(["999999999999999999", ...ids], motifs);
  for (const id of ids) expect(more[id]).toBe(motifs[id] as number);
});

test("scarf: draws a PNG of a sensible size, even for a week without a pause", () => {
  const p = knit([{ userId: ANN, start: T0, end: T0 + 7 * 86_400_000 }], T0, T0 + 7 * 86_400_000, clock);
  const image = drawScarf(p, assignMotifs([ANN], {}));
  expect([...image.slice(1, 4)]).toEqual([80, 78, 71]);
  const size = new DataView(image.buffer, image.byteOffset);
  expect(size.getUint32(20)).toBeLessThan(4000);
  expect(image.length).toBeLessThan(9_000_000);
});

test("lunar dates are Vietnam's: Tết over the years, 2007 and 2030 a day before China's, and leap months", () => {
  for (const tet of ["2007-02-17", "2023-01-22", "2024-02-10", "2025-01-29", "2026-02-17", "2027-02-06", "2028-01-26", "2029-02-13", "2030-02-02"]) expect([tet, lunarDate(tet)]).toEqual([tet, { month: 1, day: 1, leap: false }]);
  expect(lunarDate("2025-07-25")).toEqual({ month: 6, day: 1, leap: true });
  expect(lunarDate("2025-08-23")).toEqual({ month: 7, day: 1, leap: false });
  expect(lunarDate("2023-03-22")).toEqual({ month: 2, day: 1, leap: true });
});

test("the texts for confirming a move are checked", () => {
  const ask = (confirmMove: unknown) => () => parseConfig({ guildId: "100000000000000000", ai: { ask: { confirmMove } } });
  for (const bad of [null, { yes: "" }, { ask: 5 }]) expect(ask(bad)).toThrow("confirmMove");
  expect(ask({ yes: "Dời đi" })).not.toThrow();
});

test("the example settings show every field there is", () => {
  const example = JSON.parse(readFileSync(new URL("../config/bot.example.json", import.meta.url), "utf8"));
  const paths = (o: any, at = ""): string[] => (typeof o === "object" && o !== null && !Array.isArray(o) ? Object.entries(o).flatMap(([k, v]) => [`${at}${k}`, ...paths(v, `${at}${k}.`)]) : []);
  const known = paths(parseConfig({ guildId: "100000000000000000" }));
  const shown = new Set(paths(example));
  expect(known.filter((p) => !shown.has(p))).toEqual([]);
});

test("who 'nó' means: the last person talked about, in questions or answers, newest first, never the asker", () => {
  const people = [
    { id: "101", names: ["đẹp trai 1"] },
    { id: "109", names: ["đẹp trai 9"] },
    { id: "100", names: ["WHITE MONSTER"] },
  ];
  // The conversation from the screenshot: a move involving đẹp trai 1, then a question about đẹp trai 9, then a roast of the asker.
  const turns = [
    { question: "kéo nó xuống toilet nam", answer: "Rồi, tao kéo <@101> xuống Toilet nam." },
    { question: "thằng đẹp trai 9, tiền sử trong quán ra sao chú", answer: "Thằng <@109> ở quán từ 2024-08-17..." },
    { question: "chú chửi nó đi", answer: "Tao không chửi người thật. Thằng <@100> muốn tao chửi ai thì nói rõ tên." },
  ];
  expect(talkedAbout(turns, people, ["100"])).toEqual(["109", "101"]);
  // named only in the question (the answer tags nobody) still counts
  expect(talkedAbout([{ question: "đẹp trai 1 đâu rồi", answer: "Không thấy ổng." }], people, ["100"])).toEqual(["101"]);
  expect(talkedAbout([], people, ["100"])).toEqual([]);
});
