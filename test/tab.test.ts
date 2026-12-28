import { beforeEach, expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { haveAWord, serve, tab } from "../bot/features/tab.ts";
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
  c.sit("ben", "9");
  expect(await c.press("ben", "d:Tea")).toEqual({ content: "tea for <@ben>\ngood <@ben>", allowedMentions: { parse: [] } });
  expect((await c.press("ben", "d:Milk")).content).toContain("One at a time");
  clock += 60_000;
  expect((await c.press("ben", "d:Milk")).content).toBe("milk for <@ben>");
  expect((await c.press("ann", "d:Beer")).content).toContain("off the menu");
  expect(c.store.ordersSince(0).map((o) => [o.for, o.drink])).toEqual([["ben", "Milk"], ["ben", "Tea"]]);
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
});
