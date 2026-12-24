import { beforeEach, expect, mock, test } from "bun:test";
import { AnthropicError } from "@anthropic-ai/sdk";
import { DiscordAPIError } from "discord.js";
import { cleanOption, cut, pollBar, sameAnswer } from "../bot/logic.ts";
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
  writeJson: async (_ctx: unknown, what: string, _schema: unknown, _system: string, user: string) => {
    if (what === "topic") return { kind: "poll", question: "Tonight?", options: ["a", "🍜".repeat(40)] };
    sent.push(user);
    during();
    if (answer instanceof Error) throw answer;
    return { verdict: answer };
  },
}));
const { polls, sendPoll } = await import("../bot/features/polls.ts");
const { evening } = await import("../bot/features/evening.ts");

const NOW = Date.UTC(2026, 11, 24, 13);

async function cafe() {
  const store = new Store(":memory:");
  const posts: any[] = [];
  const log: string[] = [];
  let now = NOW;
  const down: { edit?: Error } = {};
  let messages = 0;
  const editing = async (m: any) => {
    if (down.edit) throw down.edit;
    posts.push(m);
  };
  const channel: any = { id: "c1", isTextBased: () => true, send: async (m: any) => (posts.push(m), { id: `m${++messages}` }), messages: { edit: (_id: string, m: any) => editing(m) } };
  const config = structuredClone(parseConfig({ guildId: "100000000000000000", ai: { enabled: true } })); // a copy: the defaults are shared
  const ctx: any = { store, config: () => config, now: () => new Date(now), log: (m: string) => log.push(m), guild: () => ({ channels: { cache: new Map([["c1", channel]]) } }) };
  await sendPoll(ctx, channel, "Tonight:", "Dinner?", ["Bún bò", "Gà rán"], 4);
  const interaction = (user: string, typed = "", button = true) => {
    const said: string[] = [];
    const say = async (m: any) => void said.push(typeof m === "string" ? m : m.content);
    const i: any = { user: { id: user, username: user }, message: { id: "m1", edit: editing }, said, modals: 0, fields: { getTextInputValue: () => typed }, isButton: () => button, reply: say, editReply: say, followUp: say, deferReply: async () => {}, update: async (m: any) => void posts.push(m), showModal: async () => void i.modals++ };
    return i;
  };
  const press = async (user: string, value: string) => {
    const i = interaction(user);
    await polls.button!.run(ctx, i, value);
    return i;
  };
  const add = async (user: string, text: string) => {
    const i = interaction(user, text, false);
    await polls.modal!.run(ctx, i, "add");
    return i.said.at(-1) as string;
  };
  const board = () => JSON.stringify(posts.at(-1).embeds[0].toJSON());
  return { ctx, store, posts, log, press, add, board, down, channel, config, later: (ms: number) => (now += ms) };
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
  for (let n = 0; n < 6; n++) await c.add("cam", `asdf ${n}`);
  expect(sent).toHaveLength(4);
});

test("a poll that closes or fills while the AI reads doesn't get the answer", async () => {
  const c = await cafe();
  during = () => void c.later(5 * 3_600_000);
  expect(await c.add("dan", "phở")).toContain("Too late");
  expect(c.store.poll("m1")!.options).toHaveLength(2);

  const full = await cafe();
  for (let n = 0; n < 8; n++) expect(full.store.addPollOption("m1", `x${n}`, `u${n}`, NOW, 10)).toBe("added");
  expect(full.store.addPollOption("m1", "one more", "late", NOW, 10)).toBe("late");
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

test("every label is whole and fits, whatever the answer is made of", async () => {
  expect(cleanOption("🍜".repeat(28)).ok).toBe(false); // 56 by Discord's count
  const c = await cafe();
  for (const [n, text] of ["🍜".repeat(27), "𝓬𝓸𝓶".repeat(9), "👨‍👩‍👧".repeat(6), `x${"*_`~|>".repeat(9)}`].entries()) expect(await c.add(`u${n}`, text)).toContain("It's up");
  for (const row of c.posts.at(-1).components)
    for (const b of row.toJSON().components) {
      expect(b.label.isWellFormed()).toBe(true);
      expect(b.label.length).toBeLessThanOrEqual(80);
    }
  expect(c.board().isWellFormed()).toBe(true);
  expect(c.board()).not.toContain("*_`~"); // markdown is shown, not run
  expect(cut("ab🍜", 3)).toBe("ab");
});

test("what can't be seen doesn't get in", () => {
  for (const blank of ["\u3164", "\u{E0041}\u{E0042}", "\u00AD", "\u061C", "\u{E0100}", "\uD83C"]) expect([blank, cleanOption(blank).ok]).toEqual([blank, false]);
  expect(cleanOption("ph\u{E0069}ở\uD83C")).toEqual({ ok: true, text: "ph ở" });
  expect(cleanOption(`a${"\u0301".repeat(50)}`)).toMatchObject({ ok: true, text: `á${"\u0301".repeat(3)}` });
  expect(cleanOption("Tiếng Việt đủ dấu: ngoằn ngoèo")).toMatchObject({ ok: true, text: "Tiếng Việt đủ dấu: ngoằn ngoèo" });
  for (const tag of ["<t:0:R>", "</topic:123>", "<id:customize>", "<a:x:1>"]) expect([tag, cleanOption(tag).ok]).toEqual([tag, false]);
  expect(cleanOption("tim <3")).toMatchObject({ ok: true });
  for (const flag of ["🇻🇳", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👍🏽", "1️⃣", "❤️‍🔥"]) expect(cleanOption(flag)).toEqual({ ok: true, text: flag });
  expect(sameAnswer("ph\u200Dở", "Phở")).toBe(true);
  expect(sameAnswer("ma", "má")).toBe(false);
});

test("one added answer each, also from a second form; and the same new answer goes up once", async () => {
  const c = await cafe();
  await c.add("ann", "phở");
  expect(await c.add("ann", "pizza")).toContain("already added one");
  expect(sent).toHaveLength(1);
  expect(c.store.addPollOption("m1", "pizza", "ann", NOW, 10)).toBe("late");
  const both = await Promise.all([c.add("ben", "Pizza"), c.add("cam", "pizza")]);
  expect(both.filter((s) => s.includes("It's up"))).toHaveLength(1);
  expect(both.filter((s) => s.includes("already up there"))).toHaveLength(1);
});

test("when the AI fails it costs no try, and what was typed isn't logged", async () => {
  const c = await cafe();
  answer = new Error("overloaded");
  for (let n = 0; n < 6; n++) expect(await c.add("ann", "secret crush")).toContain("isn't up");
  // A reply that couldn't be used was paid for: it does cost one, and isn't quoted.
  answer = new AnthropicError('JSON Parse error: Unexpected identifier "secret crush"');
  for (let n = 0; n < 4; n++) expect(await c.add("dan", "secret crush")).toContain("isn't up");
  expect(await c.add("dan", "secret crush")).toContain("enough tries");
  expect(c.log.join()).not.toContain("secret crush");
  answer = "fine";
  expect(await c.add("ann", "phở")).toContain("It's up");
});

test("an approved answer whose redraw fails still gets its reply, and shows at the next vote", async () => {
  const c = await cafe();
  c.down.edit = new Error("503");
  expect(await c.add("ann", "phở")).toContain("It's up");
  await c.press("ben", "1");
  expect(c.board()).toContain("phở");
});

test("a vote after the end doesn't count, even before the final board is drawn", async () => {
  const c = await cafe();
  c.later(4 * 3_600_000);
  expect((await c.press("ann", "1")).said[0]).toContain("closed");
  expect(c.store.poll("m1")!.options[0]!.votes).toBe(0);
});

test("a final board that couldn't be drawn is tried again, unless the message is gone", async () => {
  const c = await cafe();
  c.later(5 * 3_600_000);
  c.down.edit = new Error("network");
  await polls.everyMinute!(c.ctx);
  expect(c.store.poll("m1")!.closed).toBe(false);
  delete c.down.edit;
  await polls.everyMinute!(c.ctx);
  expect(c.board()).toContain("closed");
  // Buttons that came back late are cleared by the first press.
  c.posts.push({ embeds: [], components: ["old"] });
  await c.press("ben", "1");
  expect(c.posts.at(-1).components).toEqual([]);

  const gone = await cafe();
  gone.later(5 * 3_600_000);
  gone.down.edit = new DiscordAPIError({ code: 10008, message: "Unknown Message" }, 10008, 404, "PATCH", "", {});
  await polls.everyMinute!(gone.ctx);
  expect(gone.store.poll("m1")!.closed).toBe(true);
});

test("adding goes away with the AI or the setting, and the evening poll falls back to Discord's own", async () => {
  const c = await cafe();
  const labels = () => JSON.stringify(c.posts.at(-1).components);
  expect(labels()).toContain("Add your own");
  Object.assign(c.config.evening, { enabled: true, channelId: "c1", hour: 0 });
  await evening.everyMinute!(c.ctx);
  expect(c.posts.at(-1).poll).toBeUndefined();
  expect(labels().isWellFormed()).toBe(true);
  c.config.evening.ownOptions = false;
  await c.press("ann", "1");
  expect(labels()).not.toContain("Add your own");
  expect(await c.add("ann", "phở")).toContain("on break");
  c.store.set("evening.day", "");
  await evening.everyMinute!(c.ctx);
  expect(c.posts.at(-1).poll.answers).toHaveLength(2);
});
