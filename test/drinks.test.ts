import { beforeEach, expect, mock, test } from "bun:test";
import { PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { parseConfig } from "../bot/config.ts";
import { server } from "./fakeServer.ts";

let written: () => string[] = () => [];
const real = await import("../bot/ai.ts");
mock.module("../bot/ai.ts", () => ({ ...real, writeJson: async () => ({ lines: written() }) }));
const { drinks, menuOf, menuWith, suggest } = await import("../bot/features/drinks.ts");
const { cafe } = await import("../bot/features/cafe.ts");

let clock = 0;
beforeEach(() => {
  clock = Date.UTC(2026, 11, 28, 12);
  written = () => ["🥤 a {for}", "🥤 b {for}", "🥤 c {for}", "🥤 d {for}", "no name", "🥤 {for} {for}", "🥤 {for} https://x.y", "🥤 @everyone {for}"];
});

function kitchen(over: object = {}) {
  const s = server();
  const config = parseConfig({ guildId: "100000000000000000", order: { enabled: true, menu: { "🍵 Trà": ["x {for}"] }, suggest: { enabled: true, channelId: "100000000000000001", roleIds: ["100000000000000002"], ...over } } });
  config.order.suggest.channelId = "1";
  let registered = 0;
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock), refreshCommands: async () => void registered++ });
  const sent: any[] = [];
  Object.assign(s.guild.channels.cache.get("1"), { isTextBased: () => true, send: async (m: any) => void sent.push(m) });
  const ids = (m: any) => m.components.flatMap((r: any) => r.toJSON().components.map((b: any) => b.custom_id));
  const press = async (who: string, customId: string) => {
    const seen: any = {};
    await drinks.button!.run(s.ctx, { user: { id: who, username: who }, reply: async (r: any) => void (seen.reply = r), update: async (r: any) => void (seen.update = r) } as any, customId.replace("drink:", ""));
    return seen;
  };
  s.guild.members.cache.get("ann").permissions = new PermissionsBitField(P.Administrator);
  return { ...s, config, sent, ids, press, registered: () => registered };
}
const names = (k: ReturnType<typeof kitchen>) => Object.keys(menuOf(k.ctx));

test("an idea: a card for the deciders; yes puts it on the menu from the next day, in /order too, and says so once", async () => {
  const k = kitchen();
  expect(await suggest(k.ctx, "ben", { name: "Soda chanh", emoji: "🍋" })).toContain("Nothing is decided yet");
  expect(k.sent[0]).toMatchObject({ content: "🧪 <@ben> would like **🍋 Soda chanh** on the menu.", allowedMentions: { parse: [] } });
  const [yes] = k.ids(k.sent[0]);
  expect((await k.press("ben", yes)).reply.content).toContain("not for you");
  k.guild.members.cache.get("ben").permissions = new PermissionsBitField(P.MoveMembers);
  expect((await k.press("ben", yes)).reply.content).toContain("not for you");
  const said = await k.press("ann", yes);
  expect(said.update.content).toContain("<@ann> said yes");
  expect(k.ids((await k.press("ann", yes)).update)).toEqual(k.ids(said.update)); // an old card is drawn anew
  await drinks.everyMinute!(k.ctx);
  expect([names(k), k.sent.length]).toEqual([["🍵 Trà"], 1]);
  clock += 12 * 3_600_000;
  await drinks.everyMinute!(k.ctx);
  await drinks.everyMinute!(k.ctx);
  expect(names(k)).toEqual(["🍵 Trà", "🍋 Soda chanh"]);
  expect(menuOf(k.ctx)["🍋 Soda chanh"]).toEqual(["🥤 a {for}", "🥤 b {for}", "🥤 c {for}", "🥤 d {for}"]);
  expect([k.sent.length, k.registered()]).toEqual([2, 1]);
  expect(JSON.stringify(cafe.commands!(k.config))).toContain("Soda chanh");
  const [off] = k.ids(said.update);
  await k.press("ann", off);
  expect([names(k), k.registered()]).toEqual([["🍵 Trà"], 2]);
  expect(JSON.stringify(menuWith(k.config))).not.toContain("Soda");
});

test("a role from the settings may decide too; no means no, and it can be asked for again", async () => {
  const k = kitchen();
  k.guild.members.cache.get("ben").roles.cache.set("100000000000000002", {});
  await suggest(k.ctx, "ann", { name: "Mắm tôm", emoji: "x" });
  const [, no] = k.ids(k.sent[0]);
  const said = await k.press("ben", no);
  expect([said.update.content.includes("<@ben> said no"), k.ids(said.update)]).toEqual([true, []]);
  clock += 48 * 3_600_000;
  expect(names(k)).toEqual(["🍵 Trà"]);
  expect(await suggest(k.ctx, "ann", { name: "Mắm tôm", emoji: "🦐" })).toContain("Put up");
  expect(await suggest(k.ctx, "ben", { name: "Cơm tấm", emoji: "?" })).toContain("🍽️ Cơm tấm"); // food too
});

test("refused: twice at once, on the menu already, links and tags, too long, or switched off", async () => {
  const k = kitchen();
  expect(await suggest(k.ctx, "ben", { name: "tra", emoji: "🥤" })).toContain("on the menu already");
  for (const name of ["", "x", "https://a.b", "<@123>", "@everyone", "y".repeat(31)]) expect(await suggest(k.ctx, "ben", { name, emoji: "🥤" })).toContain("Refused");
  const [a, b] = await Promise.all([suggest(k.ctx, "ben", { name: "Cacao", emoji: "🍫" }), suggest(k.ctx, "ben", { name: "Sinh tố", emoji: "🥑" })]);
  expect([a.includes("Put up"), b.includes("has an idea waiting")]).toEqual([true, true]);
  expect(await suggest(k.ctx, "ann", { name: "ca cao".replace(" ", ""), emoji: "🍫" })).toContain("asked for it already");
  expect(k.sent).toHaveLength(1);
  k.config.order.suggest.enabled = false;
  expect(await suggest(k.ctx, "ann", { name: "Bơ", emoji: "🥑" })).toContain("Refused");
});

test("without usable lines from the AI, the settings' plain ones; a card that can't be posted leaves nothing behind", async () => {
  const k = kitchen({ lines: ["{drink} cho {for}"] });
  written = () => ["bad"];
  await suggest(k.ctx, "ben", { name: "Bơ sữa", emoji: "🥑" });
  await k.press("ann", k.ids(k.sent[0])[0]);
  clock += 24 * 3_600_000;
  expect(menuOf(k.ctx)["🥑 Bơ sữa"]).toEqual(["🥑 Bơ sữa cho {for}"]);
  k.guild.channels.cache.get("1").send = async () => { throw new Error("no access"); };
  await expect(suggest(k.ctx, "ben", { name: "Nước mía", emoji: "🥤" })).rejects.toThrow("no access");
  k.guild.channels.cache.get("1").send = async () => {};
  expect(await suggest(k.ctx, "ben", { name: "Nước mía", emoji: "🥤" })).toContain("Put up");
});

test("Discord hiccups: /order is tried again until it works, and only then is it announced; a card that didn't change still can", async () => {
  const k = kitchen();
  await suggest(k.ctx, "ben", { name: "Cacao", emoji: "🍫" });
  const [yes] = k.ids(k.sent[0]);
  await drinks.button!.run(k.ctx, { user: { id: "ann", username: "ann" }, reply: async () => {}, update: async () => { throw new Error("Unknown interaction"); } } as any, yes.replace("drink:", ""));
  const again = await k.press("ann", yes);
  expect(again.update.content).toContain("<@ann> said yes");
  const [off] = k.ids(again.update);
  clock += 24 * 3_600_000;
  let tries = 0;
  k.ctx.refreshCommands = async () => { if (++tries < 3) throw new Error("503"); };
  for (let n = 0; n < 5; n++) await drinks.everyMinute!(k.ctx);
  expect([tries, k.sent.length]).toEqual([3, 2]);
  tries = 0;
  await k.press("ann", off);
  for (let n = 0; n < 5; n++) await drinks.everyMinute!(k.ctx);
  expect([tries, k.sent.length]).toEqual([3, 2]);
});

test("an idea nobody decided on stops waiting after a week", async () => {
  const k = kitchen();
  await suggest(k.ctx, "ben", { name: "Cacao", emoji: "🍫" });
  clock += 6 * 86_400_000;
  expect(await suggest(k.ctx, "ben", { name: "Bơ", emoji: "🥑" })).toContain("has an idea waiting");
  clock += 86_400_000;
  expect(await suggest(k.ctx, "ben", { name: "Cacao", emoji: "🍫" })).toContain("Put up");
});

test("names are plain words; the settings' own drinks keep their lines and all 25 places", async () => {
  const k = kitchen();
  expect(await suggest(k.ctx, "ben", { name: "**Soda** {for} $& 🍺", emoji: "🍋" })).toContain('"🍋 Soda for $&"');
  await k.press("ann", k.ids(k.sent[0])[0]);
  clock += 24 * 3_600_000;
  k.config.order.menu["🍋 Soda for $&"] = ["the owner's {for}"];
  expect(menuOf(k.ctx)["🍋 Soda for $&"]).toEqual(["the owner's {for}"]);
  for (let n = 0; n < 23; n++) k.config.order.menu[`🥤 ${n}`] = ["x {for}"];
  expect(names(k)).toHaveLength(25);
});
