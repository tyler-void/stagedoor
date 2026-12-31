import { expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { hours } from "../bot/features/hours.ts";
import { server } from "./fakeServer.ts";

const MINUTE = 60_000;
const at = (day: number, time: string) => Date.parse(`2027-01-${String(day).padStart(2, "0")}T${time}:00+07:00`);

function cafe() {
  const s = server({ rooms: true });
  const words = { enabled: true, channelId: "100000000000000001", opening: ["open"], closing: ["{n} still here"], closed: ["closed"], book: "{date}: {customers}/{orders}/{time}", row: "{user} {time} {items}", more: "+{n}", nothing: "nothing", nobody: "nobody" };
  const config = structuredClone(parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", hours: words }));
  config.hours.channelId = "1";
  let clock = at(2, "12:00");
  const said: [string, string][] = [];
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock) });
  const chat = s.guild.channels.cache.get("1");
  const when = () => new Date(clock + 7 * 3_600_000).toISOString().slice(8, 16).replace("T", " ");
  Object.assign(chat, { isTextBased: () => true, send: async (m: any) => { expect(m.allowedMentions).toEqual({ parse: [] }); said.push([when(), m.content]); } });
  const run = async (from: number, to: number) => { for (clock = from; clock < to; clock += MINUTE) await hours.everyMinute!(s.ctx); };
  const sit = (id: string, channelId: string | null) => channelId ? s.guild.voiceStates.cache.set(id, { id, channelId }) : s.guild.voiceStates.cache.delete(id);
  const order = (who: string, drink: string, time: number, channelId = "1") => s.store.addOrder({ at: time, by: who, for: who, drink, channelId });
  return { ...s, config, said, run, sit, order, chat };
}

test("a day: opens at seven, calls time at ten while people sit, and closes with the book five minutes after the last one left", async () => {
  const c = cafe();
  await c.run(at(2, "12:00"), at(2, "12:01"));
  expect(c.said).toEqual([]); // switched on in the middle of a day
  c.sit("ann", "9");
  c.order("ann", "Tea", at(2, "13:00")); c.order("ann", "Tea", at(2, "14:00")); c.order("ben", "Rice", at(2, "15:00"));
  await c.run(at(2, "20:00"), at(2, "21:30"));
  c.sit("ben", "9");
  await c.run(at(2, "21:30"), at(2, "22:30"));
  expect(c.said).toEqual([["02 22:00", "2 still here"]]);
  c.sit("ann", null);
  await c.run(at(2, "22:30"), at(2, "23:00"));
  c.sit("ben", null);
  await c.run(at(2, "23:00"), at(2, "23:03")); // the connection dropped
  c.sit("ben", "9");
  await c.run(at(2, "23:03"), at(3, "00:10"));
  c.sit("ben", null);
  await c.run(at(3, "00:10"), at(3, "06:59"));
  expect(c.said.slice(1)).toEqual([["03 00:15", "closed\n02/01: 2/3/5h 7m\n<@ben> 2h 37m Rice\n<@ann> 2h 30m Tea x2"]]);
  await c.run(at(3, "06:59"), at(3, "09:00"));
  expect(c.said.slice(2)).toEqual([["03 07:00", "open"]]);
});

test("nobody at ten: the book at once; who comes back afterwards gets a second closing, without being called on", async () => {
  const c = cafe();
  await c.run(at(2, "12:00"), at(2, "22:00"));
  await c.run(at(2, "22:00"), at(2, "22:30"));
  expect(c.said).toEqual([["02 22:00", "closed\nnobody"]]);
  c.sit("ann", "9");
  await c.run(at(3, "00:00"), at(3, "01:00"));
  c.sit("ann", null);
  await c.run(at(3, "01:00"), at(3, "22:01"));
  expect(c.said.slice(1)).toEqual([["03 01:05", "closed\n02/01: 1/0/1h 0m\n<@ann> 1h 0m nothing"], ["03 07:00", "open"], ["03 22:00", "closed\nnobody"]]);
});

test("who stays till morning is in yesterday's book, which comes before he opens", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(2, "21:00"), at(3, "07:02"));
  expect(c.said.map(([t, m]) => [t, m.split("\n")[0]])).toEqual([["02 22:00", "1 still here"], ["03 07:00", "closed"], ["03 07:00", "open"]]);
});

test("hidden rooms, the AFK room, bots and orders from hidden channels don't count, and don't keep him waiting", async () => {
  const c = cafe();
  c.guild.afkChannelId = "7";
  c.sit("ann", "10"); c.sit("ben", "7"); c.sit("bot", "9");
  c.order("ann", "Secret", at(2, "21:30"), "3");
  await c.run(at(2, "21:00"), at(2, "22:01"));
  expect(c.said).toEqual([["02 22:00", "closed\nnobody"]]);
});

test("a restart keeps the day; a failed message isn't said twice; a member list that won't load closes nobody out", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(2, "21:00"), at(2, "22:00"));
  c.chat.send = async () => { throw new Error("no access"); };
  await expect(c.run(at(2, "22:00"), at(2, "22:01"))).rejects.toThrow("no access");
  c.chat.send = async (m: any) => void c.said.push(["", m.content]);
  await c.run(at(2, "22:01"), at(2, "22:10"));
  expect(c.said).toEqual([]);
  expect(JSON.parse(c.store.get("hours")!).minutes).toEqual({ ann: 70 });
  c.guild.memberCount = 99;
  c.guild.members.fetch = async () => { throw new Error("timed out"); };
  await c.run(at(2, "22:10"), at(2, "23:00"));
  expect(c.said).toEqual([]);
  for (const odd of ["{", "null", '{"since":"x"}']) {
    c.store.set("hours", odd);
    await c.run(at(3, "12:00"), at(3, "12:01"));
  }
});

test("a long day: the most time first, the rest counted; the message fits", async () => {
  const c = cafe();
  c.config.hours.row = "{user} {time} {items}";
  await c.run(at(2, "21:00"), at(2, "21:01"));
  c.store.set("hours", JSON.stringify({ ...JSON.parse(c.store.get("hours")!), minutes: Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`1000000000000000${n + 10}`, n + 1])) }));
  await c.run(at(2, "22:00"), at(2, "22:01"));
  const lines = c.said[0]![1].split("\n");
  expect([lines.length, lines[2], lines.at(-1)]).toEqual([18, "<@100000000000000049> 40m nothing", "+25"]);
  expect(c.said[0]![1].length).toBeLessThanOrEqual(2000);
});

test("off by default; its settings are checked", () => {
  const read = (h: object | null) => () => parseConfig({ guildId: "100000000000000000", hours: h });
  expect(parseConfig({ guildId: "100000000000000000" }).hours.enabled).toBe(false);
  const ok = { enabled: true, channelId: "100000000000000001" };
  expect(read(ok)).not.toThrow();
  for (const bad of [null, { enabled: true }, { ...ok, open: 24 }, { ...ok, open: 22, close: 7 }, { ...ok, closing: [] }, { ...ok, row: "" }]) expect(read(bad)).toThrow("hours");
});

test("yesterday's orders aren't in today's book; switched on at night, he closes behind who sits there", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(3, "01:00"), at(3, "02:00"));
  c.sit("ann", null);
  await c.run(at(3, "02:00"), at(3, "07:01"));
  expect(c.said).toEqual([["03 02:05", "closed\n02/01: 1/0/1h 0m\n<@ann> 1h 0m nothing"], ["03 07:00", "open"]]);
  c.order("ben", "Tea", at(3, "12:00"));
  await c.run(at(3, "22:00"), at(3, "22:01"));
  expect(c.said.at(-1)![1]).toContain("Tea");
  await c.run(at(4, "08:00"), at(4, "08:01"));
  c.order("ann", "Rice", at(4, "12:00"));
  await c.run(at(4, "22:00"), at(4, "22:01"));
  expect(c.said.at(-1)![1]).toBe("closed\n04/01: 1/1/0m\n<@ann> 0m Rice");
});

test("rooms of the bot's own, deleted as they empty: he still closes, and opens again", async () => {
  const c = cafe();
  c.guild.channels.cache.delete("7");
  c.sit("ann", "9");
  await c.run(at(2, "20:00"), at(2, "23:00"));
  c.sit("ann", null);
  c.guild.channels.cache.delete("9");
  await c.run(at(2, "23:00"), at(3, "07:01"));
  expect(c.said.map(([t, m]) => [t, m.split("\n")[0]])).toEqual([["02 22:00", "1 still here"], ["02 23:05", "closed"], ["03 07:00", "open"]]);
});

test("away over closing time: that day's book comes when he's back, under its own date; weeks later it's dropped", async () => {
  const c = cafe();
  c.sit("ann", "9");
  c.order("ann", "Tea", at(2, "21:10"));
  await c.run(at(2, "21:00"), at(2, "21:50"));
  await c.run(at(3, "09:00"), at(3, "10:00"));
  expect(c.said).toEqual([["03 09:00", "02/01: 1/1/50m\n<@ann> 50m Tea"]]);
  c.config.hours.enabled = false;
  await c.run(at(3, "10:00"), at(3, "10:30"));
  await c.run(at(3, "21:59"), at(4, "07:01")); // off means off
  expect(c.said).toHaveLength(1);
  c.config.hours.enabled = true;
  c.sit("ann", null);
  await c.run(at(16, "12:00"), at(16, "12:10"));
  expect(c.said).toHaveLength(1);
  await c.run(at(16, "22:00"), at(16, "22:01"));
  expect(c.said[1]![1]).toBe("closed\nnobody");
});

test("closing time moved while people sit: he waits for them all the same; up again in the small hours he doesn't call time", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(2, "21:59"), at(2, "22:30"));
  c.config.hours.close = 23;
  await c.run(at(2, "22:30"), at(2, "23:30"));
  expect(c.said).toHaveLength(1);
  const late = cafe();
  late.sit("ann", "9");
  await late.run(at(2, "21:00"), at(2, "21:30"));
  await late.run(at(3, "03:00"), at(3, "03:10"));
  expect(late.said).toEqual([]);
  late.sit("ann", null);
  await late.run(at(3, "03:10"), at(3, "03:20"));
  expect(late.said[0]![1]).toStartWith("closed\n02/01");
});

test("a treat is in the book of who it was for; a row that doesn't fit is counted, never cut", async () => {
  const c = cafe();
  await c.run(at(2, "21:00"), at(2, "21:01"));
  c.store.addOrder({ at: at(2, "21:01"), by: "ben", for: "ann", drink: "Cake", channelId: "1" });
  for (let who = 0; who < 15; who++) for (let d = 0; d < 11; d++) c.order(`2000000000000000${who + 10}`, `🍹 A rather long drink ${d}`, at(2, "21:02"));
  await c.run(at(2, "22:00"), at(2, "22:01"));
  const text = c.said[0]![1];
  const rows = text.split("\n").slice(2);
  expect(text.length).toBeLessThanOrEqual(2000);
  expect(rows.at(-1)).toBe(`+${16 - (rows.length - 1)}`);
  for (const row of rows.slice(0, -1)) expect(row).toMatch(/^<@\d+> 0m .*, …$/);
  const treat = cafe();
  await treat.run(at(2, "21:00"), at(2, "21:01"));
  treat.store.addOrder({ at: at(2, "21:01"), by: "ben", for: "ann", drink: "Cake", channelId: "1" });
  await treat.run(at(2, "22:00"), at(2, "22:01"));
  expect(treat.said[0]![1]).toEndWith("<@ann> 0m Cake");
});

test("orders made while he was switched off: never in the book of a day long closed, nor in yesterday's", async () => {
  const c = cafe();
  await c.run(at(2, "21:00"), at(2, "23:00")); // closed at ten
  for (let day = 3; day < 16; day++) c.order("ann", "Tea", at(day, "12:00"));
  await c.run(at(16, "12:00"), at(16, "12:01"));
  await c.run(at(16, "22:00"), at(16, "22:01"));
  expect(c.said.at(-1)![1]).toBe("closed\nnobody");
  const d = cafe();
  d.sit("ann", "9");
  await d.run(at(2, "21:00"), at(2, "21:50"));
  d.sit("ann", null);
  d.order("ben", "Rice", at(3, "12:00"));
  await d.run(at(3, "21:00"), at(3, "22:01"));
  expect(d.said.map((s) => s[1])).toEqual(["02/01: 1/0/50m\n<@ann> 50m nothing", "closed\n03/01: 1/1/0m\n<@ben> 0m Rice"]);
});

test("away for just under a day: the book still comes; for a day: it doesn't", async () => {
  for (const [back, books] of [["21:28", 1], ["21:29", 0]] as const) {
    const c = cafe();
    c.sit("ann", "9");
    await c.run(at(2, "21:00"), at(2, "21:30")); // the last look: 21:29
    c.sit("ann", null);
    await c.run(at(3, back), at(3, back) + MINUTE);
    expect(c.said).toHaveLength(books);
  }
});

test("the last one leaves just before ten: closed at ten, not five minutes later; what an older version kept is dropped", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(2, "21:00"), at(2, "21:59"));
  c.sit("ann", null);
  await c.run(at(2, "21:59"), at(2, "22:01"));
  expect(c.said[0]![0]).toBe("02 22:00");
  c.store.set("hours", JSON.stringify({ opened: "", called: "", closing: true, emptySince: 0, since: 0, minutes: { ben: 5 } }));
  await c.run(at(3, "12:00"), at(3, "12:05"));
  expect(c.said).toHaveLength(1);
});

test("a look around the door after closing is no second closing, and goes to the next day; three rounds are three closings", async () => {
  const c = cafe();
  await c.run(at(2, "21:59"), at(2, "22:01"));
  c.sit("ann", "9");
  await c.run(at(2, "23:00"), at(2, "23:09"));
  c.sit("ann", null);
  await c.run(at(2, "23:09"), at(2, "23:40"));
  expect(c.said).toHaveLength(1);
  for (const hour of [0, 2]) {
    c.sit("ben", "9");
    await c.run(at(3, `0${hour}:00`), at(3, `0${hour}:30`));
    c.sit("ben", null);
    await c.run(at(3, `0${hour}:30`), at(3, `0${hour + 1}:30`));
  }
  expect(c.said.slice(1)).toEqual([["03 00:35", "closed\n02/01: 2/0/39m\n<@ben> 30m nothing\n<@ann> 9m nothing"], ["03 02:35", "closed\n02/01: 1/0/30m\n<@ben> 30m nothing"]]);
});

test("back after closing and there till morning: the second book comes before he opens", async () => {
  const c = cafe();
  await c.run(at(2, "21:59"), at(2, "22:01"));
  c.sit("ann", "9");
  await c.run(at(3, "05:00"), at(3, "07:02"));
  expect(c.said.slice(1).map(([t, m]) => [t, m.split("\n").slice(0, 2).join("|")])).toEqual([["03 07:00", "closed|02/01: 1/0/2h 0m"], ["03 07:00", "open"]]);
});
