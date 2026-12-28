import { beforeEach, expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { usualOf } from "../bot/logic.ts";
import { haveAWord, serve, tab } from "../bot/features/tab.ts";
import { loadMembers } from "../bot/visibility.ts";
import { server } from "./fakeServer.ts";

const HOUR = 3_600_000;
let clock = Date.UTC(2026, 11, 28);
beforeEach(() => void (clock += 24 * HOUR)); // who heard it is remembered between tests

function cafe(nag: object = {}) {
  const s = server({ rooms: true });
  const config = parseConfig({ guildId: "100000000000000000", order: { enabled: true, menu: { Tea: ["tea for {for}"], Milk: ["milk for {for}"] }, nag: { enabled: true, channelId: "100000000000000001", lines: ["{user} sits in {room} for free"], happy: ["good {user}"], againHours: 3, ...nag } } });
  config.order.nag.channelId = "1";
  s.ctx.config = () => config;
  s.ctx.now = () => new Date(clock);
  const sent: any[] = [];
  const chat = s.guild.channels.cache.get("1");
  chat.isTextBased = () => true;
  chat.send = async (m: any) => void sent.push(m);
  const sit = (id: string, channelId: string | null) => s.guild.voiceStates.cache.set(id, { id, channelId, member: s.guild.members.cache.get(id) });
  const press = async (id: string, value: string) => {
    let said: any;
    await tab.button!.run(s.ctx, { user: { id }, channelId: "1", reply: async (r: any) => void (said = r) } as any, value);
    return said;
  };
  return { ...s, config, sent, sit, press };
}

test("someone sits down without a drink: one word, tagging only them, with the menu; again only hours later", async () => {
  const c = cafe();
  c.sit("ben", "9");
  await haveAWord(c.ctx, "ben");
  await haveAWord(c.ctx, "ben");
  expect(c.sent).toHaveLength(1);
  expect(c.sent[0]).toMatchObject({ content: "<@ben> sits in <#9> for free", allowedMentions: { users: ["ben"] } });
  expect(c.sent[0].components.flatMap((r: any) => r.toJSON().components.map((b: any) => b.custom_id))).toEqual(["tab:d:Tea", "tab:d:Milk", "tab:quiet"]);
  expect(JSON.parse(c.store.get("tab.told")!)).toEqual({ ben: clock }); // kept through a restart
  clock += 3 * HOUR + 1;
  await haveAWord(c.ctx, "ben");
  expect(c.sent).toHaveLength(2);
});

test("no word: already ordered, left again, a bot, a room others can't see, or switched off", async () => {
  const c = cafe();
  c.sit("ben", "9");
  serve(c.ctx, { by: "ann", for: "ben", drink: "Tea", channelId: "1" });
  await haveAWord(c.ctx, "ben");
  c.sit("ann", null);
  await haveAWord(c.ctx, "ann");
  c.sit("ann", "10");
  await haveAWord(c.ctx, "ann");
  c.sit("bot", "9");
  await haveAWord(c.ctx, "bot");
  c.config.order.nag.enabled = false;
  c.sit("ann", "9");
  await haveAWord(c.ctx, "ann");
  expect(c.sent).toEqual([]);
});

test("ordering by button: written down, the guard is happy once, and nobody is pinged; one at a time", async () => {
  const c = cafe();
  await loadMembers(c.ctx);
  c.sit("ben", "9");
  expect(await c.press("ben", "d:Tea")).toEqual({ content: "tea for <@ben>\ngood <@ben>", allowedMentions: { parse: [] } });
  expect((await c.press("ben", "d:Milk")).content).toContain("One at a time");
  clock += 60_000;
  expect((await c.press("ben", "d:Milk")).content).toBe("milk for <@ben>");
  expect((await c.press("ann", "d:Beer")).content).toContain("off the menu");
  expect(c.store.ordersSince(0).map((o) => [o.for, o.drink])).toEqual([["ben", "Milk"], ["ben", "Tea"]]);
});

test("a drink for someone in a room the others can't see doesn't give them away", async () => {
  const c = cafe();
  await loadMembers(c.ctx);
  c.sit("ann", "10");
  expect(serve(c.ctx, { by: "ben", for: "ann", drink: "Tea", channelId: "1" })).toBe("tea for <@ann>");
  clock += 4 * HOUR;
  expect(serve(c.ctx, { by: "ann", for: "ann", drink: "Tea", channelId: "3" })).toBe("tea for <@ann>\ngood <@ann>"); // in the staff room everyone sees it
});

test("only coming in from outside counts, on this server; the AFK room and half a member list say nothing", async () => {
  const c = cafe({ afterSeconds: 0 });
  const heard: any[] = [];
  c.ctx.client = { on: (_e: string, f: any) => void heard.push(f) };
  tab.attach!(c.ctx);
  c.sit("ben", "9");
  const go = async (from: string | null, to: string | null, guild = c.config.guildId) => { heard[0]({ channelId: from }, { id: "ben", channelId: to, guild: { id: guild } }); await Bun.sleep(5); };
  await go("7", "9");
  await go(null, "9", "elsewhere");
  c.guild.afkChannelId = "9";
  await go(null, "9");
  c.guild.afkChannelId = null;
  c.guild.memberCount = 9;
  c.guild.members.fetch = async () => { throw new Error("timed out"); };
  await go(null, "9");
  expect(c.sent).toEqual([]);
  c.guild.memberCount = 3;
  await go(null, "9");
  expect(c.sent).toHaveLength(1);
});

test("leave me alone: remembered, until pressed again", async () => {
  const c = cafe();
  c.sit("ben", "9");
  expect((await c.press("ben", "quiet")).flags).toBe(64);
  await haveAWord(c.ctx, "ben");
  expect(c.sent).toEqual([]);
  await c.press("ben", "quiet");
  await haveAWord(c.ctx, "ben");
  expect(c.sent).toHaveLength(1);
});

test("the nagging's settings are checked", () => {
  expect(() => parseConfig({ guildId: "100000000000000000", order: { enabled: true, menu: { Tea: ["x"] }, nag: { enabled: true, againHours: 0 } } })).toThrow(/channelId[\s\S]*againHours/);
  expect(() => parseConfig({ guildId: "100000000000000000", order: { enabled: true, menu: { Tea: ["x"] }, nag: { enabled: true, channelId: "100000000000000001", quiet: "", happy: [""] } } })).toThrow(/happy[\s\S]*quiet/);
});

test("the usual: three of their own orders, still on the menu, the latest on a tie", () => {
  const order = (drink: string, at: number, by = "ben", to = "ben") => ({ at, by, for: to, drink });
  const menu = ["Tea", "Milk"];
  const tea = [1, 2, 3].map((n) => order("Tea", n));
  expect(usualOf(tea.slice(1), "ben", menu)).toBeNull();
  expect(usualOf(tea, "ben", menu)).toBe("Tea");
  expect(usualOf(tea, "ann", menu)).toBeNull();
  expect(usualOf([...tea, ...[4, 5, 6].map((n) => order("Milk", n))], "ben", menu)).toBe("Milk");
  expect(usualOf([...[4, 5, 6].map((n) => order("Milk", n)), ...tea, order("Tea", 0)], "ben", menu)).toBe("Tea"); // more beats later
  expect(usualOf([...tea, ...[4, 5, 6, 7].map((n) => order("Beer", n))], "ben", menu)).toBe("Tea"); // off the menu
  expect(usualOf([order("Milk", 6), order("Milk", 5), ...[4, 3, 2].map((n) => order("Tea", n)), order("Milk", 1)], "ben", menu)).toBe("Milk"); // newest first, as the store gives them
  expect(usualOf([...tea.slice(1), order("Tea", 9, "ann")], "ben", menu)).toBeNull(); // bought by someone else
  expect(usualOf([...tea.slice(1), order("Tea", 9, "ben", "ann")], "ben", menu)).toBeNull(); // bought for someone else
});

test("a regular's usual comes first on the menu, once, and orders like any other; counted only where everyone here can look", async () => {
  const menu = Object.fromEntries(["Tea", "Milk", ...Array.from({ length: 23 }, (_, n) => `D${n}`)].map((d) => [d, ["{drink} for {for}"]])); // 25 drinks
  const asked = async (usual: string, channelId: string, drink: string, ago = 24 * HOUR) => {
    const c = cafe({ usual });
    c.config.order.menu = menu;
    for (let n = 0; n < 3; n++) c.store.addOrder({ at: clock - ago - n, by: "ben", for: "ben", drink, channelId });
    c.sit("ben", "9");
    await haveAWord(c.ctx, "ben");
    const rows = c.sent[0].components.map((r: any) => r.toJSON().components);
    return { c, rows, all: rows.flat().map((b: any) => [b.custom_id, b.label, b.style]) };
  };
  const { c, rows, all } = await asked("🔁 Again: {drink}", "1", "D22"); // the 25th: without a usual there's no room for it
  expect(all[0]).toEqual(["tab:d:D22", "🔁 Again: D22", 3]);
  expect(all[1]).toEqual(["tab:d:Tea", "Tea", 2]);
  expect([rows.length, all.length, new Set(all.map((b: any) => b[0])).size, all.at(-1)[0]]).toEqual([5, 25, 25, "tab:quiet"]);
  expect((await c.press("ann", "d:D22")).content).toContain("D22 for <@ann>"); // whoever presses it orders it for themselves
  const early = (await asked("🔁 {drink}", "1", "Milk")).all.map((b: any) => b[0]);
  expect([early.slice(0, 3), early.filter((id: string) => id === "tab:d:Milk").length]).toEqual([["tab:d:Milk", "tab:d:Tea", "tab:d:D0"], 1]);
  const plain = (await asked("", "1", "Milk")).all;
  expect(plain[0]).toEqual(["tab:d:Tea", "Tea", 2]);
  expect((await asked("🔁 {drink}", "3", "Milk")).all).toEqual(plain); // ordered in the staff room
  expect((await asked("🔁 {drink}", "1", "Milk", 31 * 24 * HOUR)).all).toEqual(plain); // too long ago
  expect((await asked("🔁 {drink}", "1", "Milk", 29 * 24 * HOUR)).all[0]![0]).toBe("tab:d:Milk");
  expect((await asked("🔁 {drink}", "6", "Milk")).all).toEqual(plain); // whoever joins tomorrow reads this channel, not that one
  const staff = cafe({ usual: "🔁 {drink}" });
  staff.config.order.nag.channelId = "3";
  Object.assign(staff.guild.channels.cache.get("3"), { isTextBased: () => true, send: async (m: any) => void staff.sent.push(m) });
  for (let n = 1; n <= 3; n++) staff.store.addOrder({ at: clock - n, by: "ben", for: "ben", drink: "Milk", channelId: "3" });
  clock += 4 * HOUR;
  staff.sit("ben", "9");
  await haveAWord(staff.ctx, "ben");
  expect(staff.sent[0].components[0].toJSON().components[0].custom_id).toBe("tab:d:Milk"); // the channel he speaks in decides, not the room they sit in
  expect(cafe().config.order.nag.usual).toBe(""); // off by default
  for (const usual of ["🔁 Again", 5]) expect(() => cafe({ usual })).toThrow("order.nag.usual");
});

test("what changes while the usual is looked up counts: a hidden room, a drink, leave me alone; and two calls at once say it once", async () => {
  const during = async (change: (c: ReturnType<typeof cafe>) => unknown, calls = 1) => {
    const c = cafe({ usual: "🔁 {drink}" });
    c.sit("ben", "9");
    c.store.indexMessage({ messageId: "1", channelId: "777", authorId: "ann", author: "ann", at: clock, content: "in an archived thread" });
    let fetches = 0;
    let done = () => {};
    const slow = new Promise<void>((r) => (done = r));
    c.guild.channels.fetch = async () => { fetches++; await slow; throw Object.assign(new Error("busy"), { code: 500 }); };
    const said = Promise.all(Array.from({ length: calls }, () => haveAWord(c.ctx, "ben")));
    await Bun.sleep(5);
    expect(fetches).toBe(calls); // it really is waiting
    await change(c);
    done();
    await said;
    return c.sent.map((m) => m.content);
  };
  expect(await during(() => {})).toEqual(["<@ben> sits in <#9> for free"]);
  expect(await during(() => {}, 2)).toHaveLength(1);
  // discord.js changes the seat it handed out, it doesn't make a new one.
  expect(await during((c) => (c.guild.voiceStates.cache.get("ben").channelId = "10"))).toEqual([]);
  expect(await during((c) => (c.guild.voiceStates.cache.get("ben").channelId = null))).toEqual([]);
  expect(await during((c) => (c.guild.voiceStates.cache.get("ben").channelId = "7"))).toEqual(["<@ben> sits in <#7> for free"]);
  expect(await during((c) => serve(c.ctx, { by: "ben", for: "ben", drink: "Tea", channelId: "1" }))).toEqual([]);
  expect(await during((c) => c.press("ben", "quiet"))).toEqual([]);
});
