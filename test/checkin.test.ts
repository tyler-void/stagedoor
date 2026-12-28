import { expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { beans, clockIn, greets } from "../bot/features/beans.ts";
import { serve } from "../bot/features/tab.ts";
import { server } from "./fakeServer.ts";

function cafe(on = true) {
  const s = server();
  let clock = Date.UTC(2026, 11, 28, 12);
  const config = parseConfig({ guildId: "100000000000000000", beans: { enabled: on }, order: { enabled: true, menu: { Tea: ["tea for {for}"] } } });
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock) });
  return { ...s, days: (n: number) => (clock += n * 86_400_000), beansOf: (id: string) => s.store.totals(id, "0000-00-00").beans };
}

test("once a day, by whatever comes first; a day missed starts the streak anew", async () => {
  const c = cafe();
  expect(clockIn(c.ctx, "ben")).toBe("☕ <@ben> clocked in! +10 beans · streak 🔥 1");
  expect(clockIn(c.ctx, "ben")).toBeNull();
  expect(serve(c.ctx, { by: "ben", for: "ben", drink: "Tea", channelId: "1" })).toBe("tea for <@ben>");
  let said: any;
  await beans.command!.checkin!(c.ctx, { user: { id: "ben", toString: () => "<@ben>" }, reply: async (r: any) => void (said = r) } as any);
  expect(said).toMatchObject({ flags: 64, content: expect.stringContaining("already") });
  expect(c.beansOf("ben")).toBe(10);
  for (let n = 2; n <= 6; n++) { c.days(1); clockIn(c.ctx, "ben"); }
  c.days(1);
  expect(clockIn(c.ctx, "ben")).toContain("streak 🔥 7 · a whole week");
  c.days(2);
  expect(clockIn(c.ctx, "ben")).toContain("streak 🔥 1");
  expect(clockIn(cafe(false).ctx, "ben")).toBeNull();
});

test("ordering clocks in whoever orders, not who it's for", () => {
  const c = cafe();
  expect(serve(c.ctx, { by: "ben", for: "ann", drink: "Tea", channelId: "1" })).toBe("tea for <@ann>\n-# ☕ <@ben> clocked in! +10 beans · streak 🔥 1");
  expect([c.beansOf("ben"), c.beansOf("ann")]).toEqual([10, 0]);
});

test("what counts as saying hello", () => {
  for (const yes of ["con vô nha chú", "Con vào rồi nè", "chào chú", "hello chú", "hi", "em mới tới", "điểm danh", "vô rồi nè chú", "check in", "alo chú ơi", "tao vô nha", "con dzô nha chú", "t vô nha", "chị tới rồi", "con lại vô nè", "con đây chú", "hiii chú", "morning chú", "con vo nha chu", "chao chu", "alô chú", "helô", "hellô chú", "em qua nha", "con qua rồi nè chú"]) expect([yes, greets(yes)]).toEqual([yes, true]);
  for (const no of ["", "khách đang ngồi đâu vậy chú", "con về nha chú", "kéo Zit vô Bar", "chiều nay ai chơi không", "ai ngồi lâu nhất", "tối qua ai thắng vậy chú", "tối đến ai chơi", "cháo ngon không", "kéo tao qua Bar", "con vợ Zit đâu", "chi tiết đi chú", "em qua Bar được không", "con qua nhà Zit chơi"]) expect([no, greets(no)]).toEqual([no, false]);
});

test("the day turns at midnight here, not in Greenwich; the streak pays; ranks follow, and trouble there stays there", async () => {
  const c = cafe();
  const config = { ...c.ctx.config(), timeZone: "Asia/Ho_Chi_Minh" };
  config.beans.ranks = [{ name: "Regular", beans: 10, roleId: "r" }];
  const given: string[] = [];
  const ben = c.guild.members.cache.get("ben");
  ben.roles = { cache: new Map(), add: async (r: string[]) => void given.push(...r) };
  let at = Date.UTC(2026, 11, 28, 16, 59); // 23:59
  Object.assign(c.ctx, { config: () => config, now: () => new Date(at) });
  expect(clockIn(c.ctx, "ben")).toContain("+10 beans · streak 🔥 1");
  await Bun.sleep(5);
  expect(given).toEqual(["r"]);
  at += 2 * 60_000;
  ben.roles.add = async () => { throw new Error("no permission"); };
  expect(clockIn(c.ctx, "ben")).toContain("+12 beans · streak 🔥 2");
  await Bun.sleep(5);
  expect(c.log.join()).toContain("no permission");
});

test("the words for clocking in are checked", () => {
  for (const bad of [null, { done: "" }, { week: 7 }]) expect(() => parseConfig({ guildId: "100000000000000000", beans: { checkinTexts: bad } })).toThrow("beans.checkinTexts");
});
