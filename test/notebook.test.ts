import { beforeEach, expect, mock, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { server } from "./fakeServer.ts";

let propose: (message: string) => any = () => ({ notes: [], again: [] });
let check: (entries: any[]) => any = (e) => ({ verdicts: e.map((x) => ({ n: x.n, verdict: "keep" })) });
let asked: [string, string][] = [];
const real = await import("../bot/ai.ts");
mock.module("../bot/ai.ts", () => ({
  ...real,
  aiReady: () => true,
  writeJson: async (_: any, what: string, __: any, _system: string, user: string) => {
    asked.push([what, user]);
    return what === "notebook" ? propose(user) : check(JSON.parse(user));
  },
}));
const { notebook, writeNotes } = await import("../bot/features/notebook.ts");

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-03T05:00:00+07:00");
beforeEach(() => {
  asked = [];
  propose = () => ({ notes: [], again: [] });
  check = (e) => ({ verdicts: e.map((x) => ({ n: x.n, verdict: "keep" })) });
});

function cafe() {
  const s = server();
  const config = structuredClone(parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", ai: { enabled: true, memory: { enabled: true, channelId: "100000000000000001" } } }));
  config.ai.memory.channelId = "1";
  let clock = NOW;
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock) });
  const say = (messageId: string, authorId: string, content: string, channelId = "1", ago = HOUR) => s.store.indexMessage({ messageId, channelId, authorId, author: authorId, at: clock - ago, content });
  const press = async (who: string, id: string) => {
    let seen: any;
    await notebook.button!.run(s.ctx, { user: { id: who }, update: async (r: any) => void (seen = r) } as any, id.replace("note:", ""));
    return seen;
  };
  const page = async (who: string) => {
    let seen: any;
    await notebook.command!["so-tay"]!(s.ctx, { user: { id: who }, reply: async (r: any) => void (seen = r) } as any);
    return seen;
  };
  const ids = (p: any) => p.components.flatMap((r: any) => r.toJSON().components.map((b: any) => b.custom_id));
  const texts = (who: string) => s.store.notesOf([who]).map((n) => n.text);
  return { ...s, config, say, press, page, ids, texts, pass: (ms: number) => (clock += ms), now: () => clock };
}
/** Proposes a note for every line that contains `word`. */
const noteOn = (word: string, note = `nói về ${word} hoài`) => (message: string) => ({ notes: [...message.matchAll(/^\[(\d+)\] (.*)$/gm)].filter((m) => m[2]!.includes(word)).map((m) => ({ line: Number(m[1]), note })), again: [] });

test("a note is about whoever wrote the line, from channels everybody reads; what's too short, hidden or a bot's isn't read at all", async () => {
  const c = cafe();
  c.say("1", "ben", "thèm trà lai Miền Tây quá");
  c.say("2", "ann", "trà lai trong phòng nhân viên", "3");
  c.say("3", "bot", "trà lai của bot nói ra");
  c.say("4", "ann", "trà lai");
  c.say("5", "ann", "trà lai hồi tuần trước", "1", 60 * HOUR);
  c.store.addAsk({ at: NOW - HOUR, channelId: "1", userId: "ann", question: "có trà lai không", answer: "không có" });
  c.store.addAsk({ at: NOW - HOUR, channelId: "3", userId: "ann", question: "trà lai bí mật", answer: "ừ" });
  c.say("6", "ann", "@bot có trà lai không"); // the same question, as a message
  propose = noteOn("trà lai", "thèm trà lai, không phải trà lài");
  expect(await writeNotes(c.ctx)).toBe(2);
  expect(asked[0]![1].match(/^\[\d+\]/gm)).toHaveLength(2);
  expect(asked[0]![1]).toContain("ann: có trà lai không → you answered: không có");
  expect(c.store.notesOf(["ben", "ann"]).map((n) => [n.userId, n.channelId, n.messageId])).toEqual([["ann", "1", null], ["ben", "1", "1"]]);
});

test("only what the second look keeps, and what the code allows: no tags, links, long ones or made-up lines", async () => {
  const c = cafe();
  c.say("1", "ben", "một câu đủ dài để đọc"); c.say("2", "ann", "một câu khác cũng đủ dài");
  propose = () => ({ notes: [[1, "thích uống nước cam"], [2, "chuyện riêng tư gì đó"], [1, "gọi <@123> hoài"], [1, "xem https://a.b hoài"], [1, "x".repeat(121)], [9, "không có dòng này"], [0, "cũng không có"], [2, "ngắn"]].map(([line, note]) => ({ line, note })), again: [] });
  check = (e) => ({ verdicts: [{ n: 1, verdict: "keep" }, { n: 2, verdict: "private" }] });
  expect(await writeNotes(c.ctx)).toBe(1);
  expect(JSON.parse(asked[1]![1])).toHaveLength(2);
  expect([c.texts("ben"), c.texts("ann")]).toEqual([["thích uống nước cam"], []]);
  for (const odd of [[], [{ n: 1, verdict: "keep" }, { n: 1, verdict: "private" }], [{ n: 7, verdict: "keep" }]]) {
    c.pass(24 * HOUR);
    c.say(`a${odd.length}${asked.length}`, "ann", "lại một câu đủ dài");
    propose = noteOn("đủ dài", "không nên giữ câu này");
    check = () => ({ verdicts: odd });
    expect(await writeNotes(c.ctx)).toBe(0); // unsure is no
  }
});

test("staying out: nothing read, nothing named, what was there is gone; /forget-me and a deleted message do the same", async () => {
  const c = cafe();
  c.say("1", "ben", "hẹn cả quán đi biển"); c.say("2", "ann", "rủ ben đi biển hoài");
  propose = noteOn("biển", "đòi đi biển hoài");
  await writeNotes(c.ctx);
  expect([c.texts("ben").length, c.texts("ann").length]).toEqual([1, 1]);
  const shown = await c.press("ben", "note:out");
  expect([c.texts("ben"), c.texts("ann").length]).toEqual([[], 1]);
  expect(shown.content).toContain("not in the notebook");
  c.pass(24 * HOUR);
  c.say("3", "ben", "biển đẹp quá trời"); c.say("4", "ann", "biển xa quá đi mất");
  propose = noteOn("biển", "rủ ben đi biển hoài");
  await writeNotes(c.ctx);
  expect(asked.at(-1)![1]).not.toContain("biển đẹp");
  expect(c.texts("ann")).toHaveLength(1); // the new one names ben
  await c.press("ben", "note:in");
  c.pass(24 * HOUR);
  c.say("5", "ben", "biển lần nữa nha"); c.say("6", "ann", "biển thì biển luôn");
  propose = noteOn("biển", "lại đòi đi biển");
  await writeNotes(c.ctx);
  expect([c.texts("ben").length, c.texts("ann").length]).toEqual([1, 2]);
  c.store.unindexMessage("6");
  expect(c.texts("ann")).toHaveLength(1);
  c.store.setOptOut("ann", true);
  expect(c.texts("ann")).toEqual([]);
  expect(c.texts("ben")).toHaveLength(1);
});

test("/so-tay: one's own only, one or all erased; a button with somebody else's note does nothing", async () => {
  const c = cafe();
  for (const [n, who] of ["ben", "ben", "ann"].entries()) c.store.addNote({ userId: who, text: `chuyện số ${n}`, channelId: "1", messageId: null, at: NOW + n }, 8);
  const p = await c.page("ben");
  expect([p.flags, p.content.includes("chuyện số 0"), p.content.includes("chuyện số 2"), p.allowedMentions]).toEqual([64, true, false, { parse: [] }]);
  expect(c.ids(p)).toEqual(["note:x:1", "note:x:2", "note:all", "note:out"]);
  await c.press("ben", "note:x:3");
  await c.press("ben", "note:x:oops");
  expect([c.texts("ben").length, c.texts("ann").length]).toEqual([2, 1]);
  expect((await c.press("ben", "note:x:1")).content).not.toContain("chuyện số 0");
  await c.press("ben", "note:all");
  expect([c.texts("ben"), c.texts("ann").length]).toEqual([[], 1]);
  expect(c.ids(await c.page("ben"))).toEqual(["note:out"]);
});

test("eight a person, those that came up longest ago go first; sixty days, anew when a joke comes up again", async () => {
  const c = cafe();
  for (let n = 0; n < 10; n++) c.store.addNote({ userId: "ben", text: `chuyện ${n}`, channelId: "1", messageId: null, at: NOW - (20 - n) * 24 * HOUR }, 8);
  expect(c.texts("ben")).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((n) => `chuyện ${n}`));
  c.say("1", "ben", "chuyện 2 nữa nè mọi người");
  propose = (m) => { expect(m).toContain("1. ben: chuyện 2"); return { notes: [], again: [1, 99] }; };
  await writeNotes(c.ctx);
  c.pass(55 * 24 * HOUR);
  c.say("2", "ben", "một câu không liên quan");
  propose = () => ({ notes: [], again: [] });
  await writeNotes(c.ctx);
  expect(c.texts("ben")).toEqual(["chuyện 2"]);
});

test("once a night at its hour; three tries when the AI fails, and that day is read the next night", async () => {
  const c = cafe();
  c.say("1", "ben", "một câu đủ dài để đọc");
  c.pass(-HOUR);
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(0);
  c.pass(HOUR);
  propose = () => { throw new Error("overloaded"); };
  for (let n = 0; n < 3; n++) await expect(notebook.everyMinute!(c.ctx)).rejects.toThrow("overloaded");
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(3);
  c.pass(24 * HOUR);
  propose = noteOn("đủ dài", "nói một câu rất dài");
  await notebook.everyMinute!(c.ctx);
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(5);
  expect(c.texts("ben")).toHaveLength(1);
  c.config.ai.memory.enabled = false;
  c.pass(24 * HOUR);
  await notebook.everyMinute!(c.ctx);
  expect([asked.length, notebook.commands!(c.config)]).toEqual([5, []]);
});

test("off by default; its settings are checked", () => {
  const read = (memory: unknown) => () => parseConfig({ guildId: "100000000000000000", ai: { enabled: true, memory } });
  expect(parseConfig({ guildId: "100000000000000000" }).ai.memory.enabled).toBe(false);
  const ok = { enabled: true, channelId: "100000000000000001" };
  expect(read(ok)).not.toThrow();
  for (const bad of [null, { enabled: true }, { ...ok, perPerson: 0 }, { ...ok, days: 0 }, { ...ok, hour: 24 }]) expect(read(bad)).toThrow("ai.memory");
});
