import { beforeEach, expect, mock, test } from "bun:test";
import { cleanOption, pollBar } from "../bot/logic.ts";
import { parseConfig } from "../bot/config.ts";
import { Store } from "../bot/store.ts";

// The AI is replaced: `answer` is its verdict, or an error. `sent` is what it was asked.
let answer: string | Error = "fine";
let ready = true;
let sent: string[] = [];
let during: () => void = () => {};
const real = await import("../bot/ai.ts");
mock.module("../bot/ai.ts", () => ({
  ...real,
  aiReady: () => ready,
  writeJson: async (_ctx: unknown, _what: string, _schema: unknown, _system: string, user: string) => {
    sent.push(user);
    during();
    if (answer instanceof Error) throw answer;
    return { verdict: answer };
  },
}));
const { polls, sendPoll } = await import("../bot/features/polls.ts");

const NOW = Date.UTC(2026, 11, 24, 13);

async function cafe() {
  const store = new Store(":memory:");
  const posts: any[] = [];
  const log: string[] = [];
  let now = NOW;
  const channel: any = { id: "c1", isTextBased: () => true, send: async (m: any) => (posts.push(m), { id: "m1" }), messages: { edit: async (_id: string, m: any) => void posts.push(m) } };
  const config = parseConfig({ guildId: "100000000000000000", ai: { enabled: true } });
  const ctx: any = { store, config: () => config, now: () => new Date(now), log: (m: string) => log.push(m), guild: () => ({ channels: { cache: new Map([["c1", channel]]) } }) };
  await sendPoll(ctx, channel, "Tonight:", "Dinner?", ["Bún bò", "Gà rán"], 4);
  const interaction = (user: string, typed = "") => {
    const said: string[] = [];
    const say = async (m: any) => void said.push(typeof m === "string" ? m : m.content);
    const i: any = { user: { id: user, username: user }, message: { id: "m1", edit: async (m: any) => void posts.push(m) }, said, modals: 0, fields: { getTextInputValue: () => typed }, reply: say, editReply: say, deferReply: async () => {}, update: async (m: any) => void posts.push(m), showModal: async () => void i.modals++ };
    return i;
  };
  const press = async (user: string, value: string) => {
    const i = interaction(user);
    await polls.button!.run(ctx, i, value);
    return i;
  };
  const add = async (user: string, text: string) => {
    const i = interaction(user, text);
    await polls.modal!.run(ctx, i, "add");
    return i.said.at(-1) as string;
  };
  const board = () => JSON.stringify(posts.at(-1).embeds[0].toJSON());
  return { ctx, store, posts, log, press, add, board, later: (ms: number) => (now += ms) };
}

beforeEach(() => {
  answer = "fine";
  ready = true;
  sent = [];
  during = () => {};
});

test("votes: one each, moved by another answer, taken back by the same one", async () => {
  const c = await cafe();
  const votes = () => c.store.poll("m1")!.options.map((o) => o.votes);
  await c.press("ann", "1");
  await c.press("ben", "1");
  expect(votes()).toEqual([2, 0]);
  await c.press("ann", "2");
  expect(votes()).toEqual([1, 1]);
  await c.press("ann", "2");
  expect(votes()).toEqual([1, 0]);
  await c.press("ann", "99");
  expect(votes()).toEqual([1, 0]);
});

test("an added answer goes up only after the AI has read it, with its author's vote", async () => {
  const c = await cafe();
  const before = c.posts.length;
  during = () => expect(c.posts.length).toBe(before); // nothing shown while it's being read
  expect(await c.add("ann", "  Cơm  tấm ")).toContain("Cơm tấm");
  expect(JSON.parse(sent[0]!)).toEqual({ question: "Dinner?", answers: ["Bún bò", "Gà rán"], newAnswer: "Cơm tấm" });
  expect(c.store.poll("m1")!.options.at(-1)).toEqual({ id: 3, text: "Cơm tấm", addedBy: "ann", votes: 1 });
  expect(c.board()).toContain("Cơm tấm");
  expect((await c.press("ann", "add")).said[0]).toContain("already added one");
  expect((await c.press("ben", "add")).modals).toBe(1);
});

test("a refused answer is never shown, and neither is one the AI couldn't read", async () => {
  const c = await cafe();
  const before = c.posts.length;
  answer = "insult";
  expect(await c.add("ann", "something mean")).toContain("picks on someone");
  answer = new Error("overloaded");
  expect(await c.add("ann", "phở")).toContain("isn't up");
  ready = false;
  expect(await c.add("ann", "phở")).toContain("on break");
  expect(c.posts.length).toBe(before);
  expect(c.store.poll("m1")!.options).toHaveLength(2);
  expect(c.log.join()).not.toContain("something mean");
});

test("tries are limited, and exact repeats don't cost a check", async () => {
  const c = await cafe();
  answer = "nonsense";
  expect(await c.add("ann", "bún bò")).toContain("already up there");
  expect(sent).toHaveLength(0);
  c.ctx.store.closePoll("other");
  for (let n = 0; n < 6; n++) await c.add("cam", `asdf ${n}`);
  expect(sent).toHaveLength(4);
});

test("a poll that closes or fills while the AI reads doesn't get the answer", async () => {
  const c = await cafe();
  during = () => void c.later(5 * 3_600_000);
  expect(await c.add("dan", "phở")).toContain("Too late");
  expect(c.store.poll("m1")!.options).toHaveLength(2);

  const full = await cafe();
  for (let n = 0; n < 8; n++) expect(full.store.addPollOption("m1", `x${n}`, `u${n}`, NOW, 10)).toBe(true);
  expect(full.store.addPollOption("m1", "one more", "late", NOW, 10)).toBe(false);
});

test("closing: the winner is marked, the buttons go, and it happens once", async () => {
  const c = await cafe();
  await c.press("ann", "2");
  await polls.everyMinute!(c.ctx);
  c.later(4 * 3_600_000);
  await polls.everyMinute!(c.ctx);
  expect(c.board()).toContain("Gà rán 🏆");
  expect(c.posts.at(-1).components).toEqual([]);
  const count = c.posts.length;
  await polls.everyMinute!(c.ctx);
  expect(c.posts.length).toBe(count);
  expect((await c.press("ben", "1")).said[0]).toContain("closed");
});

test("answers are one plain line: no links, tags, empty or hidden text", () => {
  expect(cleanOption(" Trà\nsữa  🧋 ")).toEqual({ ok: true, text: "Trà sữa 🧋" });
  expect(cleanOption("👨‍👩‍👧")).toEqual({ ok: true, text: "👨‍👩‍👧" });
  expect(cleanOption("ab\u202Ecd\u200B")).toEqual({ ok: true, text: "ab cd" });
  expect(cleanOption("3.5 điểm")).toMatchObject({ ok: true });
  for (const bad of ["", " \u200B ", "...", "https://x.y", "discord.gg/abc", "shop.vn", "<@123>", "@everyone", "x".repeat(56)]) expect([bad, cleanOption(bad).ok]).toEqual([bad, false]);
  expect([pollBar(0, 0), pollBar(1, 2), pollBar(2, 2)]).toEqual(["▱▱▱▱▱▱▱▱▱▱", "▰▰▰▰▰▱▱▱▱▱", "▰▰▰▰▰▰▰▰▰▰"]);
});
