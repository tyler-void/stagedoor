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
  c.store.addAsk({ at: NOW - HOUR, channelId: "1", userId: "ann", question: "có trà lai không", answer: "không có", messageId: "6" });
  c.store.addAsk({ at: NOW - HOUR, channelId: "3", userId: "ann", question: "trà lai bí mật", answer: "ừ" });
  c.say("6", "ann", "@bot có trà lai không"); // the same question, as a message
  propose = noteOn("trà lai", "thèm trà lai, không phải trà lài");
  expect(await writeNotes(c.ctx)).toBe(2);
  expect(asked[0]![1].match(/^\[\d+\]/gm)).toHaveLength(2);
  expect(asked[0]![1]).toContain("ann: có trà lai không → you answered: không có");
  expect(c.store.notesOf(["ben", "ann"]).map((n) => [n.userId, n.channelId, n.messageId])).toEqual([["ann", "1", "6"], ["ben", "1", "1"]]);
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

test("staying out: nothing read, what was there is gone; /forget-me, a deleted and an edited message do the same", async () => {
  const c = cafe();
  c.say("1", "ben", "hẹn cả quán đi biển"); c.say("2", "ann", "biển thì biển luôn nha");
  propose = noteOn("biển", "đòi đi biển hoài");
  await writeNotes(c.ctx);
  expect([c.texts("ben").length, c.texts("ann").length]).toEqual([1, 1]);
  const shown = await c.press("ben", "note:out");
  expect([c.texts("ben"), c.texts("ann").length]).toEqual([[], 1]);
  expect(shown.content).toContain("not in the notebook");
  c.pass(24 * HOUR);
  c.say("3", "ben", "biển đẹp quá trời"); c.say("4", "ann", "biển xa quá đi mất");
  c.store.addAsk({ at: c.now() - HOUR, channelId: "1", userId: "ben", question: "biển ở đâu chú", answer: "xa" });
  await writeNotes(c.ctx);
  expect(asked.at(-2)![1]).not.toMatch(/biển đẹp|biển ở đâu/);
  expect([c.texts("ben"), c.texts("ann").length]).toEqual([[], 2]);
  await c.press("ben", "note:in");
  c.store.unindexMessage("4");
  c.store.dropMadeFrom("2");
  expect(c.texts("ann")).toEqual([]);
  c.pass(24 * HOUR);
  c.say("5", "ben", "biển lần nữa nha"); c.say("6", "ann", "biển thì cũng được");
  await writeNotes(c.ctx);
  expect([c.texts("ben").length, c.texts("ann").length]).toEqual([1, 1]);
  c.store.setOptOut("ann", true);
  c.store.addAsk({ at: c.now() + HOUR, channelId: "1", userId: "ann", question: "biển đâu rồi chú", answer: "hết" }); // whatever is left of hers isn't read
  c.pass(24 * HOUR);
  c.say("7", "ben", "biển biển biển luôn");
  await writeNotes(c.ctx);
  expect(asked.at(-2)![1]).not.toContain("biển đâu rồi");
  expect(c.texts("ann")).toEqual([]);
});

test("no note names anybody else, by any of their names; what sounds like a name isn't one", async () => {
  const c = cafe();
  Object.assign(c.guild.members.cache.get("ann"), { displayName: "đẹp trai 9" });
  Object.assign(c.guild.members.cache.get("ann").user, { globalName: "Cá" });
  c.guild.members.cache.set("thai", { ...c.guild.members.cache.get("ann"), id: "thai", displayName: "Minh Thái", user: { id: "thai", username: "mt99", globalName: null, bot: false } });
  c.guild.memberCount = 4;
  const tries = ["rủ ann đi nhậu hoài", "nói đẹp trai 9 xấu trai", "ghen với cá trong quán", "thích cà phê hơn trà", "tự khen ben đẹp trai", "rủ Thái đi nhậu", "ăn đồ thái hoài", "thua Trai hoài"];
  c.say("1", "ben", "một câu đủ dài để đọc");
  propose = () => ({ notes: tries.map((note) => ({ line: 1, note })), again: [] });
  await writeNotes(c.ctx);
  expect(c.texts("ben")).toEqual(["thích cà phê hơn trà", "tự khen ben đẹp trai", "ăn đồ thái hoài"]);
  const log = c.log.join();
  expect(log).toContain("3 kept");
  expect(log).not.toContain("cà phê"); // the log counts, it doesn't tell
});

test("while the AI is thinking: opted out, forgotten or deleted means no note; a message deleted before the night isn't read", async () => {
  for (const change of [(c: any) => c.press("ben", "note:out"), (c: any) => c.store.setOptOut("ben", true), (c: any) => c.store.unindexMessage("1"), (c: any) => c.guild.members.cache.delete("ben"), (c: any) => c.store.dropMadeFrom("1")]) {
    const c = cafe();
    c.say("1", "ben", "một câu đủ dài để đọc");
    c.store.addAsk({ at: NOW - HOUR, channelId: "1", userId: "ben", question: "một câu hỏi đủ dài", answer: "ừ", messageId: "1" });
    c.store.addAsk({ at: NOW - 2 * HOUR, channelId: "1", userId: "ann", question: "một câu đủ dài của ann", answer: "ừ" }); // by /ask
    propose = noteOn("đủ dài", "nói câu rất là dài");
    check = (e) => { void change(c); return { verdicts: e.map((x) => ({ n: x.n, verdict: "keep" })) }; };
    expect(await writeNotes(c.ctx)).toBe(1);
    expect([c.texts("ben"), c.texts("ann").length]).toEqual([[], 1]);
  }
  // The same for a plain message: gone, or saying something else by now.
  for (const change of [(c: any) => c.store.unindexMessage("1"), (c: any) => c.say("1", "ben", "câu này đã sửa rồi nha")]) {
    const c = cafe();
    c.say("1", "ben", "một câu đủ dài để đọc");
    propose = noteOn("đủ dài", "nói câu rất là dài");
    check = (e) => { change(c); return { verdicts: e.map((x) => ({ n: x.n, verdict: "keep" })) }; };
    expect(await writeNotes(c.ctx)).toBe(0);
  }
  const c = cafe();
  c.say("1", "ben", "@bot một câu đủ dài");
  c.store.addAsk({ at: NOW - HOUR, channelId: "1", userId: "ben", question: "một câu đủ dài", answer: "ừ", messageId: "1" });
  c.store.unindexMessage("1");
  asked = [];
  expect(await writeNotes(c.ctx)).toBe(0);
  expect(asked).toEqual([]); // nothing left to read
});

test("questions from a channel the index leaves out aren't read; one person's question doesn't hide another's message", async () => {
  const c = cafe();
  c.config.ai.index.excludeChannels = ["2"];
  c.store.addAsk({ at: NOW - HOUR, channelId: "2", userId: "ben", question: "trong kênh bị loại ra", answer: "ừ" });
  c.store.addAsk({ at: NOW - HOUR, channelId: "1", userId: "ann", question: "đúng không", answer: "đúng", messageId: "8" });
  c.say("9", "ben", "trà sữa ngon hơn đúng không");
  await writeNotes(c.ctx);
  expect(asked[0]![1]).not.toContain("bị loại ra");
  expect(asked[0]![1]).toContain("trà sữa ngon hơn");
});

test("a member list that won't load isn't an empty day: it's tried again", async () => {
  const c = cafe();
  c.store.set("notebook.read", String(NOW - 2 * HOUR));
  c.say("1", "ben", "một câu đủ dài để đọc");
  c.guild.memberCount = 99;
  c.guild.members.fetch = async () => { throw new Error("timed out"); };
  await expect(notebook.everyMinute!(c.ctx)).rejects.toThrow("isn't known");
  c.guild.memberCount = 3;
  await notebook.everyMinute!(c.ctx);
  expect(asked[0]![1]).toContain("một câu đủ dài");
});

test("the fullest page fits Discord's message; a full book keeps the joke that just came up again", async () => {
  const c = cafe();
  c.config.ai.memory.perPerson = 12;
  for (let n = 0; n < 14; n++) c.store.addNote({ userId: "ben", text: `${n} `.padEnd(120, "x"), channelId: "1", messageId: null, at: NOW - (40 - n) * HOUR }, 12);
  const p = await c.page("ben");
  expect([c.texts("ben").length, p.content.length < 2000, p.components.length <= 5]).toEqual([12, true, true]);
  c.say("1", "ben", "một câu đủ dài để đọc");
  propose = () => ({ notes: [{ line: 1, note: "chuyện mới toanh" }], again: [1] });
  await writeNotes(c.ctx);
  expect([c.texts("ben").length, c.texts("ben")[0]!.startsWith("2 "), c.texts("ben").at(-1)]).toEqual([12, true, "chuyện mới toanh"]);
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
  c.say("0", "ben", "câu này trước khi ai biết", "1", 2 * HOUR);
  c.pass(-HOUR);
  await notebook.everyMinute!(c.ctx); // switched on: he reads from here
  c.say("1", "ben", "một câu đủ dài để đọc", "1", -60_000);
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(0);
  c.pass(HOUR);
  propose = () => { throw new Error("overloaded"); };
  for (let n = 0; n < 3; n++) await expect(notebook.everyMinute!(c.ctx)).rejects.toThrow("overloaded");
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(3);
  expect(asked[0]![1]).toContain("đủ dài để đọc");
  expect(asked[0]![1]).not.toContain("trước khi ai biết");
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
  c.say("2", "ben", "nói lúc sổ đang đóng"); // nor what was said while he was switched off
  c.config.ai.memory.enabled = true;
  await notebook.everyMinute!(c.ctx);
  expect(asked).toHaveLength(5);
});

test("off by default; its settings are checked", () => {
  const read = (memory: unknown) => () => parseConfig({ guildId: "100000000000000000", ai: { enabled: true, memory } });
  expect(parseConfig({ guildId: "100000000000000000" }).ai.memory.enabled).toBe(false);
  const ok = { enabled: true, channelId: "100000000000000001" };
  expect(read(ok)).not.toThrow();
  for (const bad of [null, { enabled: true }, { ...ok, perPerson: 0 }, { ...ok, perPerson: 13 }, { ...ok, days: 0 }, { ...ok, hour: 24 }]) expect(read(bad)).toThrow("ai.memory");
});
