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

test("nobody at ten: the book at once; who comes afterwards is the next day's", async () => {
  const c = cafe();
  await c.run(at(2, "12:00"), at(2, "22:00"));
  await c.run(at(2, "22:00"), at(2, "22:30"));
  expect(c.said).toEqual([["02 22:00", "closed\nnobody"]]);
  c.sit("ann", "9");
  await c.run(at(3, "00:00"), at(3, "01:00"));
  c.sit("ann", null);
  await c.run(at(3, "01:00"), at(3, "22:01"));
  expect(c.said.slice(1)).toEqual([["03 07:00", "open"], ["03 22:00", "closed\n03/01: 1/0/1h 0m\n<@ann> 1h 0m nothing"]]);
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

test("yesterday's orders aren't in today's book; switched on at night, he says nothing until morning", async () => {
  const c = cafe();
  c.sit("ann", "9");
  await c.run(at(3, "01:00"), at(3, "02:00"));
  c.sit("ann", null);
  await c.run(at(3, "02:00"), at(3, "07:01"));
  expect(c.said).toEqual([["03 07:00", "open"]]);
  c.order("ben", "Tea", at(3, "12:00"));
  await c.run(at(3, "22:00"), at(3, "22:01"));
  expect(c.said.at(-1)![1]).toContain("Tea");
  c.order("ann", "Rice", at(4, "12:00"));
  await c.run(at(4, "22:00"), at(4, "22:01"));
  expect(c.said.at(-1)![1]).toBe("closed\n04/01: 1/1/0m\n<@ann> 0m Rice");
});
