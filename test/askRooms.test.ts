import { beforeEach, expect, mock, test } from "bun:test";
import { DiscordAPIError, PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import type { Store } from "../bot/store.ts";
import { server } from "./fakeServer.ts";

// The real /ask and best-brews handlers, with only the model and the network replaced. Channel 1 is
// open, 3 is the staff room, 5 a private thread in channel 1.
let turns: { role: string; text: string }[] = [];
let message = "";
let system = "";
let offered: string[] = [];
let call: (run: (name: string, input: unknown) => Promise<string>) => Promise<string> = async () => "fine";
const real = await import("../bot/ai.ts");
mock.module("../bot/ai.ts", () => ({
  ...real,
  aiReady: () => true,
  writeWithTools: async (_ctx: unknown, _what: string, sys: string, t: typeof turns, msg: string, tools: { name: string }[], run: (name: string, input: unknown) => Promise<string>) => {
    [system, turns, message] = [sys, t, msg];
    offered = tools.map((x) => x.name);
    return { text: await call(run), calls: 0 };
  },
}));
const { untagged, barista, calledWith, ordersMove, selfKnowledge } = await import("../bot/features/barista.ts");
const { bestBrews } = await import("../bot/features/bestBrews.ts");

beforeEach(() => {
  call = async () => "fine";
});

const say = (store: Store, id: string, channelId: string, content: string, authorId = "ann") => store.indexMessage({ messageId: id, channelId, authorId, author: authorId, at: 1000, content });

/** Runs /ask and gives back everything that left the bot: what the model read and what was posted. */
async function ask(s: ReturnType<typeof server>, question: string, channelId = "1", live: string[] = []) {
  s.ctx.client = { user: { id: "the-bot", username: "bot" } };
  for (const m of s.guild.members.cache.values()) m.roles = { cache: { filter: () => ({ sort: () => ({ map: () => [] }) }) } };
  let posted = "";
  const i: any = { user: { id: "ben", username: "ben" }, channelId, channel: { messages: { fetch: async () => new Map(live.map((content, n) => [String(n), { content, embeds: [], author: { username: "ann" }, member: { displayName: "ann" } }])) } }, options: { getString: () => question }, deferReply: async () => {}, reply: async () => {}, editReply: async (r: any) => void (posted = JSON.stringify(r.embeds?.[0]?.toJSON?.() ?? r)) };
  await barista.command!.ask!(s.ctx, i);
  return { posted, all: [system, message, ...turns.map((t) => t.text), posted].join("\n") };
}

test("/ask: a hidden channel's messages, name, counts and existence reach neither the model nor the reply", async () => {
  const s = server();
  for (let n = 0; n < 12; n++) say(s.store, `s${n}`, "3", "budget budget layoffs");
  say(s.store, "p", "5", "budget for the party");
  say(s.store, "o", "1", "budget talk goes to <#3>, not here");
  s.store.add("ann", "2026-12-24", { messages: 4321 }, "ann");
  call = async (run) => [await run("search_messages", { keywords: "budget", author: null, channel: null, after: null, before: null, limit: 25 }), await run("member_profile", { who: "ann" })].join("\n");
  const out = await ask(s, "what is ann's budget in <#3>?");
  expect(out.all).toContain("budget talk goes to #unknown-channel, not here");
  expect(out.all).toContain("1 messages, first");
  expect(out.posted).toContain("in #unknown-channel?");
  expect(out.all).not.toMatch(/staff|layoffs|party|4321/);
  // The next question brings the earlier ones along: still nothing.
  expect((await ask(s, "and <#404>?")).all).not.toMatch(/staff|layoffs/);
  expect(message).toContain("and #unknown-channel?"); // made up or hidden: the same words
});

test("/ask inside the staff room may use the staff room, by name", async () => {
  const s = server();
  say(s.store, "s", "3", "budget layoffs, see <#3>");
  const out = await ask(s, "budget?", "3");
  expect(out.all).toContain("budget layoffs, see #staff room");
});

test("/ask still finds Valorant matches", async () => {
  const s = server();
  s.ctx.config().valorant.enabled = true;
  const config = { ...s.ctx.config(), valorant: { enabled: true, matchesFile: "" } };
  s.ctx.config = () => config;
  say(s.store, "match:1", "valorant", "NIRAN won on Haven as Jett");
  expect((await ask(s, "who won on haven?")).all).toContain("NIRAN won on Haven");
});

test("/ask where history can't be scrolled back doesn't quote that channel", async () => {
  const s = server();
  say(s.store, "h", "8", "said before you came");
  s.store.addAsk({ at: Date.now(), channelId: "8", userId: "ann", question: "an earlier question", answer: "an earlier answer" });
  expect((await ask(s, "what was said before?", "8", ["live words"])).all).not.toMatch(/before you came|earlier (question|answer)|live words/);
  // Where it can be, all three are used.
  s.store.addAsk({ at: Date.now(), channelId: "1", userId: "ann", question: "an earlier question", answer: "an earlier answer" });
  const open = (await ask(s, "what now?", "1", ["live words"])).all;
  for (const used of ["an earlier question", "an earlier answer", "live words"]) expect(open).toContain(used);
});

test("/ask leaves out channels excluded since they were indexed, and counts only what it may use", async () => {
  const s = server();
  say(s.store, "a", "1", "budget in the chat");
  say(s.store, "b", "2", "budget in the memes");
  say(s.store, "c", "3", "budget of the staff");
  expect((await ask(s, "budget?")).posted).toContain("2 messages");
  const config = { ...s.ctx.config() };
  config.ai = { ...config.ai, index: { ...config.ai.index, excludeChannels: ["2"] } };
  s.ctx.config = () => config;
  const out = await ask(s, "budget?");
  expect(out.all).not.toContain("memes");
  expect(out.posted).toContain("1 messages");
});

/** The bot's start, up to the point where it could be asked something. */
const start = (s: ReturnType<typeof server>) => barista.attach!({ ...s.ctx, client: { on: () => {} } });

test("old text with channel names is gone before the first question, even with the index switched off", async () => {
  const s = server();
  say(s.store, "a", "1", "go to #staff room for the budget");
  s.store.addAsk({ at: Date.now(), channelId: "1", userId: "ann", question: "what is #staff room?", answer: "no idea" });
  s.store.addAsk({ at: Date.now() - 3_600_000, channelId: "1", userId: "ann", question: "who's leaving?", answer: "in the staff room they said layoffs" });
  s.store.addAsk({ at: 5, channelId: "1", userId: "ann", question: "long ago", answer: "never replayed" });
  expect(s.ctx.config().ai.index.enabled && !s.ctx.config().ai.enabled).toBe(true); // nothing will read them again
  start(s);
  const out = (await ask(s, "budget?")).all;
  expect(out).not.toMatch(/staff room|layoffs/);
  expect(out).not.toContain("never replayed"); // older than what goes along with a question
  expect(s.store.recentAsks("1", 0, 9).map((a) => a.question)).toContain("long ago"); // kept: it's past the memory
  say(s.store, "b", "1", "new #hashtag");
  start(s); // a restart doesn't take them again
  expect(s.store.indexedCount()).toBe(1);
});

test("messages with channel names baked in are read again with their tags; what's gone stays out", async () => {
  const s = server();
  say(s.store, "a", "1", "go to #staff room");
  say(s.store, "b", "1", "deleted since, #staff room");
  say(s.store, "c", "1", "no hash here");
  s.store.addAsk({ at: Date.now(), channelId: "1", userId: "ann", question: "#staff room?", answer: "yes" });
  const channel = s.guild.channels.cache.get("1");
  let stalled = true;
  Object.assign(channel, {
    isTextBased: () => true,
    messages: {
      fetch: async ({ message: id }: { message: string }) => {
        if (stalled) throw new DOMException("The operation was aborted.", "AbortError"); // code 20: a number, but not Discord's
        if (id === "b") throw new DiscordAPIError({ code: 10008, message: "Unknown Message" }, 10008, 404, "GET", "", {});
        return { id, guildId: "100000000000000000", channelId: "1", system: false, author: { id: "ann", bot: false, username: "ann" }, member: { displayName: "ann" }, content: "go to <#3>", embeds: [], createdTimestamp: 5 };
      },
    },
  });
  const inner = s.guild.channels.fetch;
  s.guild.channels.fetch = async (id: string) => s.guild.channels.cache.get(id) ?? inner(id);
  const config = { ...s.ctx.config(), ai: { ...s.ctx.config().ai, enabled: true } };
  s.ctx.config = () => config;
  s.store.set("index.history", "done");
  s.store.set("index.untagged", "done");
  start(s);
  await barista.sync!(s.ctx);
  await new Promise((r) => setTimeout(r, 20));
  expect(s.store.get("index.tagsKept")).toBeNull(); // a stall loses nothing: both are still to be read
  expect(JSON.parse(s.store.get("index.reread")!)).toHaveLength(2);
  stalled = false;
  s.ctx.now = () => new Date(Date.UTC(2026, 11, 24, 12, 10));
  await barista.everyMinute!(s.ctx);
  for (let n = 0; n < 50 && !s.store.get("index.tagsKept"); n++) await new Promise((r) => setTimeout(r, 5));
  const left = s.store.findMessages({ within: ["1"], limit: 10 }).map((m) => m.content).sort();
  expect(left).toEqual(["go to <#3>", "no hash here"]);
  expect(s.store.recentAsks("1", 0, 5)).toEqual([]);
});

test("reading messages again: one that keeps failing doesn't hold up the others, and two starts read each once", async () => {
  const s = server();
  for (const id of ["a", "b", "c"]) say(s.store, id, "1", `${id} #staff room`);
  const read: string[] = [];
  Object.assign(s.guild.channels.cache.get("1"), {
    isTextBased: () => true,
    messages: {
      fetch: async ({ message: id }: { message: string }) => {
        read.push(id);
        await new Promise((r) => setTimeout(r, 2));
        if (id === "c") throw new DiscordAPIError({ code: 50013, message: "Missing Permissions" }, 50013, 403, "GET", "", {});
        return { id, guildId: "100000000000000000", channelId: "1", system: false, author: { id: "ann", bot: false, username: "ann" }, member: null, content: `${id} <#3>`, embeds: [], createdTimestamp: 5 };
      },
    },
  });
  s.guild.channels.fetch = async (id: string) => s.guild.channels.cache.get(id);
  const config = { ...s.ctx.config(), ai: { ...s.ctx.config().ai, enabled: true } };
  s.ctx.config = () => config;
  s.store.set("index.history", "done");
  s.store.set("index.untagged", "done");
  start(s);
  const wait = () => new Promise((r) => setTimeout(r, 40));
  await barista.sync!(s.ctx); // stops at c
  await wait();
  await Promise.all([barista.sync!(s.ctx), barista.sync!(s.ctx)]);
  await wait();
  expect(s.store.findMessages({ within: ["1"], limit: 9 }).map((m) => m.messageId).sort()).toEqual(["a", "b"]);
  expect(read.filter((id) => id !== "c").sort()).toEqual(["a", "b"]);
  expect(JSON.parse(s.store.get("index.reread")!)).toEqual([{ channelId: "1", messageId: "c" }]);
});

/** Presses ☕ on a message in `channelId`, `times` at once; returns what the board (channel 2) showed. */
async function brew(s: ReturnType<typeof server>, channelId: string, content: string, times = 1) {
  const shown: string[] = [];
  const board = s.guild.channels.cache.get("2");
  Object.assign(board, { isTextBased: () => true, send: async (m: any) => (await new Promise((r) => setTimeout(r, 5)), shown.push(m.embeds[0].toJSON().description), { id: "copy" }), messages: { fetch: async () => ({ edit: async (m: any) => void shown.push(m.embeds[0].toJSON().description) }) } });
  const config = { ...s.ctx.config(), guildId: "g", bestBrews: { enabled: true, channelId: "2", emoji: "☕", threshold: 1 } };
  s.ctx.config = () => config;
  const on: Record<string, (r: any) => Promise<void>> = {};
  bestBrews.attach!({ ...s.ctx, client: { on: (name: string, f: never) => void (on[name] = f) } } as never);
  const reaction = { emoji: { name: "☕" }, count: 1, message: { id: "m", guildId: "g", channelId, channel: { parentId: null }, author: { bot: false, username: "ann", displayAvatarURL: () => "https://x.y/z.png" }, member: null, content, url: "https://x.y", createdAt: new Date(0), attachments: { find: () => undefined } } };
  await Promise.all(Array.from({ length: times }, () => on.messageReactionAdd!(reaction)));
  return shown.join("\n");
}

test("best brews: nothing from a private channel, neither copied nor refreshed after its channel closed; one post per message", async () => {
  expect(await brew(server(), "3", "staff secret")).toBe("");
  expect((await brew(server(), "1", "hello", 3)).match(/hello/g)).toHaveLength(1);
  const s = server();
  await brew(s, "1", "hello");
  expect(await brew(s, "1", "hello again")).toContain("hello again");
  const chat = s.guild.channels.cache.get("1");
  chat.permissionsFor = (who: { id: string }) => new PermissionsBitField(who.id === "ann" ? [P.ViewChannel, P.ReadMessageHistory] : []);
  expect(await brew(s, "1", "secret now")).toBe("");
});

// ---------- called by name in the chat ----------

const BOT = "900000000000000009";
let next = 0;
/** Someone writes in the chat; gives back what the bot did with it. */
async function chat(s: ReturnType<typeof server>, content: string, over: Record<string, any> = {}) {
  const c = s.ctx.config();
  const config = { ...c, ai: { ...c.ai, enabled: true, ask: { ...c.ai.ask, enabled: true, mentions: true, perUserPerHour: 1000, ...over.settings } } };
  const handlers: ((m: any) => void)[] = [];
  s.ctx.client = { user: { id: BOT, username: "bot" }, on: (event: string, f: any) => void (over.on?.(event, f), event === "messageCreate" && handlers.push(f)) };
  s.ctx.config = () => config;
  for (const m of s.guild.members.cache.values()) m.roles = { cache: { filter: () => ({ sort: () => ({ map: () => [] }) }) } };
  s.guild.members.me = { roles: { botRole: { id: "role9" } } };
  barista.attach!(s.ctx);
  const replies: any[] = [];
  const reactions: string[] = [];
  message = "";
  const channelId = over.channelId ?? "1";
  const m: any = {
    id: `m${next++}`, content, guildId: config.guildId, channelId, system: false, embeds: [], createdTimestamp: 1,
    author: { id: over.author ?? "ben", username: "ben", bot: over.bot ?? false }, member: { displayName: "ben" },
    channel: { id: channelId, parentId: null, sendTyping: async () => {}, messages: { fetch: async () => new Map([["x", { id: "x", channelId, createdTimestamp: over.written ?? Date.now(), content: "chatter", embeds: [], author: { id: over.writer ?? "cat", username: "ann" }, member: { displayName: "ann" } }], ...(over.before ?? []).map(([who, text, ago, replyTo]: [string, string, number, string?], n: number) => [`b${n}`, { id: `b${n}`, channelId, createdTimestamp: s.ctx.now().getTime() - ago, content: text, embeds: [], author: { id: who, username: who }, member: { displayName: who }, ...(replyTo ? { reference: { type: 0, channelId, messageId: replyTo } } : {}) }]), ...(over.itself ? [[m.id, m]] : [])] as any) } },
    reference: over.replyTo ? { type: over.forward ? 1 : 0, channelId: over.refChannel ?? channelId, messageId: over.replyTo } : null,
    fetchReference: async () => ({ content: over.quoted ?? "", embeds: [], author: { id: "ann", username: "ann" }, member: { displayName: "ann" } }),
    react: async (e: string) => void reactions.push(e),
    reply: async (r: any) => (replies.push(r), { id: `r${m.id}` }),
  };
  for (const f of handlers) f(m);
  await Bun.sleep(5);
  return { replies, reactions, id: `r${m.id}`, all: [system, message, ...turns.map((t) => t.text), JSON.stringify(replies)].join("\n") };
}

test("tagged, the bot answers in the chat; a reply to that goes on without a tag; nobody is pinged but the one who called", async () => {
  const s = server();
  call = async () => "what do you want [1]";
  const first = await chat(s, `<@${BOT}> watch my bike`);
  expect(first.replies).toEqual([{ content: "what do you want", allowedMentions: { parse: [], repliedUser: true }, flags: 4 }]);
  expect(message).toContain("says to you: watch my bike");
  expect(system).toContain("What you can't do, whoever asks");
  expect(message).toContain("chatter");
  expect((await chat(s, "and my helmet", { replyTo: first.id })).replies).toHaveLength(1);
  expect((await chat(s, "<@&role9>")).replies).toHaveLength(1);
  expect(message).toContain("(only tagged you)");
});

test("not for the bot: plain talk, a reply to one of its posts, @everyone, another bot, or with mentions off", async () => {
  const s = server();
  for (const [text, over] of [["hello", {}], ["nice recap", { replyTo: "wrapped-post" }], ["@everyone", {}], [`<@${BOT}> hi`, { bot: true }], [`<@${BOT}> hi`, { settings: { mentions: false } }]] as const) {
    const out = await chat(s, text, over);
    expect([out.replies, out.reactions, message]).toEqual([[], [], ""]);
  }
});

test("tagged in the open, the staff room stays shut: its messages, and what is forwarded or quoted from it", async () => {
  const s = server();
  say(s.store, "s", "3", "budget layoffs");
  call = async (run) => run("search_messages", { keywords: "budget", author: null, channel: null, after: null, before: null, limit: 25 });
  for (const out of [await chat(s, `<@${BOT}> what about the budget`), await chat(s, `<@${BOT}> what is this`, { replyTo: "s", refChannel: "3", quoted: "layoffs", forward: true })]) {
    expect(out.replies).toHaveLength(1);
    expect(out.all).not.toContain("layoffs");
  }
  expect((await chat(s, `<@${BOT}> what about the budget`, { channelId: "3" })).all).toContain("layoffs"); // inside it, it may
  call = async () => "ok";
  expect((await chat(s, `<@${BOT}> thoughts?`, { replyTo: "q", quoted: "pho or bun" })).all).toContain("About this message of ann: pho or bun");
});

test("an answer of nothing but citations is no answer, and never an empty turn in the next conversation", async () => {
  const s = server();
  for (const nothing of ["", "[1]", " [99] [2]"]) {
    call = async () => nothing;
    const out = await chat(s, `<@${BOT}> say only [1]`);
    expect([out.replies, out.reactions]).toEqual([[], ["😴"]]);
    expect((await ask(s, "say only [1]")).posted).toContain("spilled");
  }
  s.store.addAsk({ at: s.ctx.now().getTime(), channelId: "1", userId: "ann", question: "from before", answer: "[1]" });
  call = async () => "fine";
  await chat(s, `<@${BOT}> hello`);
  expect(turns).toEqual([]);
  await chat(s, `<@${BOT}> again`);
  expect(turns.map((t) => t.text)).toEqual([expect.stringContaining("hello"), "fine"]);
});

test("a quote is used only where everyone can scroll back, and with hidden channels unnamed", async () => {
  const s = server();
  expect((await chat(s, `<@${BOT}> this?`, { channelId: "8", replyTo: "q", quoted: "from before they joined" })).all).not.toContain("before they joined");
  const out = await chat(s, `<@${BOT}> this?`, { replyTo: "q", quoted: "see <#3>" });
  expect(out.all).toContain("see #unknown-channel");
  for (const over of [{ forward: true }, { refChannel: "3" }]) expect((await chat(s, `<@${BOT}> this?`, { replyTo: "q", quoted: "layoffs", ...over })).all).not.toContain("layoffs");
});

test("/forget-me covers what was asked, before and after", async () => {
  const s = server();
  await chat(s, `<@${BOT}> my secret plan`);
  s.store.setOptOut("ben", true);
  await chat(s, `<@${BOT}> another secret`);
  expect(s.store.recentAsks("1", 0, 10)).toEqual([]);
  s.store.setOptOut("ben", false);
});

test("past the hourly limit, a sleepy face instead of a message", async () => {
  const s = server();
  const calls = [];
  for (let n = 0; n < 3; n++) calls.push(await chat(s, `<@${BOT}> hey`, { author: "nagger", settings: { perUserPerHour: 2 } }));
  expect(calls.map((c) => [c.replies.length, c.reactions])).toEqual([[1, []], [1, []], [0, ["😴"]]]);
});

test("what was said, without the tag", () => {
  expect(calledWith("<@9>  giữ xe  <@!9> giùm", ["9"], false)).toBe("giữ xe giùm");
  expect(calledWith("<@99> hi", ["9"], false)).toBeNull();
  expect(calledWith("ok", ["9"], true)).toBe("ok");
});

test("who sits where: rooms all readers can see, locked ones too, never a hidden room or who's in it", async () => {
  const s = server({ rooms: true });
  const sit = (id: string, channelId: string, more = {}) => s.guild.voiceStates.cache.set(id, { id, channelId, member: { user: { bot: id === "bot", username: id, globalName: `${id}!` } }, ...more });
  sit("ann", "7", { mute: true });
  sit("ben", "9", { streaming: true });
  sit("bot", "9");
  await chat(s, `<@${BOT}> who is here`);
  expect(message).toContain('- <#7> "locked table": <@ann> "ann!" (muted)\n- <#9> "Balcony": <@ben> "ben!" (sharing their screen)');
  expect(message).not.toMatch(/Secret|<@bot>/);
  sit("ann", "10");
  await chat(s, `<@${BOT}> and ann?`);
  expect(message).not.toMatch(/Secret|<#10>|"ann!"/);
  expect(message).toContain("Empty: locked table");
  await chat(s, `<@${BOT}> and ann?`, { channelId: "3" });
  expect(message).toContain('<#10> "Secret table": <@ann>');
  await ask(s, "who is here?");
  expect(message).toContain('<#9> "Balcony": <@ben>');
});

test("the question isn't a source for its own answer", async () => {
  const s = server();
  say(s.store, `m${next}`, "1", "bicycle please");
  say(s.store, "old", "1", "bicycle stolen in May");
  call = async (run) => run("search_messages", { keywords: "bicycle", author: null, channel: null, after: null, before: null, limit: 25 });
  const out = await chat(s, `<@${BOT}> bicycle`);
  expect(out.all).toContain("stolen in May");
  expect(out.all).not.toContain("bicycle please");
});

test("moving people: only for an administrator, only between rooms everyone here sees, and it says what really happened", async () => {
  const s = server({ rooms: true });
  const moves: string[] = [];
  for (const id of ["ann", "ben"]) s.guild.members.cache.get(id).permissions = { has: (p: bigint) => p === (id === "ann" ? P.Administrator : P.MoveMembers) }; // Ben may move people by hand; that's not enough
  const sit = (id: string, channelId: string, setChannel = async (to: any) => void moves.push(`${id}>${to.name}`)) => s.guild.voiceStates.cache.set(id, { id, channelId, setChannel, member: s.guild.members.cache.get(id) });
  sit("ben", "9");
  let said = "";
  let asking = "";
  const move = (who: string[], room: string) => ((asking = `${who.join(", ")} to ${room}`), (call = async (run) => (said = await run("move_people", { who, room }))));
  move(["ben"], "locked"); // half a name will do for the model, since only one room fits
  await chat(s, `<@${BOT}> move ben to locked table`, { author: "ben" });
  expect([offered.includes("move_people"), said, moves]).toEqual([false, "Refused: the person asking may not move people.", []]);
  await chat(s, `<@${BOT}> move ben to locked table`, { author: "ann" });
  expect(offered).toContain("move_people");
  expect([said, moves]).toEqual(["<@ben>: moved to <#7>", ["ben>locked table"]]);
  move(["ben"], "Secret table");
  await chat(s, `<@${BOT}> move ben`, { author: "ann" });
  expect(said).toBe("No such room in the list.");
  sit("ben", "10");
  move(["ben", "nobody"], "Balcony");
  await chat(s, `<@${BOT}> move ben`, { author: "ann" });
  expect(said).toContain("ben: nobody by exactly that name sits in a room in the list");
  sit("ben", "7", async () => { throw new Error("Missing Permissions"); });
  move(["ben"], "<#9>");
  await chat(s, `<@${BOT}> move <@ben> to <#9>`, { author: "ann" });
  expect(said).toBe("<@ben>: not moved (Missing Permissions)");
  // Never somebody else, by half a name or by one that's only symbols; and it says who it was.
  const ben = s.guild.members.cache.get("ben");
  sit("ben", "7");
  for (const [real, asked] of [["Kha", "Khanh Nguyen"], ["Khanh Nguyen", "Khanh"], ["★★", "Khanh"], ["★★", "☆"]] as const) {
    ben.displayName = ben.user.username = real;
    move([asked], "Balcony");
    await chat(s, `<@${BOT}> move ${asking}`, { author: "ann" });
    expect(said).toContain("nobody by exactly that name");
  }
  expect(moves).toHaveLength(1);
  move(["★★"], "balcony");
  await chat(s, `<@${BOT}> move <@ben> to balcony`, { author: "ann" });
  expect(said).toBe("<@ben>: moved to <#9>");
  // A room by half a name that fits two is asked about; an excluded one doesn't exist.
  move(["★★"], "lo");
  s.guild.channels.cache.get("9").name = "locked balcony";
  await chat(s, `<@${BOT}> move ${asking}`, { author: "ann" });
  expect(said).toContain("Which one");
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, ai: { ...c.ai, index: { ...c.ai.index, excludeChannels: ["9"] } } });
  move(["★★"], "locked balcony");
  await chat(s, `<@${BOT}> move ${asking}`, { author: "ann" });
  expect(said).toBe("No such room in the list.");
  expect(moves).toHaveLength(2);
});

test("drinks: who ordered what reaches an answer only from channels its readers can see", async () => {
  const s = server();
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, order: { ...c.order, enabled: true } });
  const at = s.ctx.now().getTime();
  s.store.addOrder({ at: at - 1000, by: "ann", for: "ben", drink: "Tea", channelId: "1" });
  s.store.addOrder({ at: at - 1000, by: "ann", for: "ann", drink: "Whisky", channelId: "3" });
  s.store.addOrder({ at: at - 3 * 86_400_000, by: "ben", for: "ben", drink: "Milk", channelId: "1" });
  await chat(s, `<@${BOT}> who ordered?`);
  expect(message).toContain('Last 24 hours: 1 drinks.\n- <@ben> "ben": 1 (Tea (paid by <@ann> "ann"))\nLast 7 days: 2 drinks.\n- <@ben> "ben": 2');
  expect(message).not.toContain("Whisky");
});

test("when the member list won't load, no room is named at all, and nobody is moved", async () => {
  const s = server({ rooms: true, cached: ["ann"], memberCount: 3, fetchMembers: async () => { throw new Error("timed out"); } });
  s.guild.members.cache.get("ann").permissions = { has: () => true };
  let said = "";
  s.guild.voiceStates.cache.set("ann", { id: "ann", channelId: "10", setChannel: async () => {}, member: s.guild.members.cache.get("ann") });
  call = async (run) => (said = await run("move_people", { who: ["ann"], room: "Balcony" }));
  await chat(s, `<@${BOT}> who is here`, { channelId: "6", author: "ann" });
  expect(message).toContain("(you can't see any rooms from here right now)");
  expect(message).not.toMatch(/Secret|Balcony|locked table/);
  expect(said).toBe("No such room in the list.");
});

test("excluded rooms stay out of the list; how long someone sits is counted from when they came", async () => {
  const s = server({ rooms: true });
  let now = Date.UTC(2026, 11, 28);
  s.ctx.now = () => new Date(now);
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, ai: { ...c.ai, index: { ...c.ai.index, excludeChannels: ["7"] } } });
  const sit = (id: string, channelId: string) => s.guild.voiceStates.cache.set(id, { id, channelId, member: { user: { bot: false, username: id } } });
  sit("ann", "7");
  sit("ben", "9");
  const heard: ((before: any, now: any) => void)[] = [];
  s.ctx.client = { user: { id: BOT }, on: (e: string, f: any) => void (e === "voiceStateUpdate" && heard.push(f)) };
  barista.attach!(s.ctx);
  const go = (id: string, from: string | null, to: string | null, guild = c.guildId) => heard[0]!({ channelId: from }, { id, channelId: to, guild: { id: guild } });
  go("ben", null, "9");
  now += 600_000;
  go("ben", "9", "9"); // muted, not moved
  go("ben", null, "9", "another server");
  await chat(s, `<@${BOT}> who is here`);
  expect(message).toContain('<@ben> "ben" (for 10m)');
  expect(message).not.toContain("locked table");
  go("ben", "9", null);
  await chat(s, `<@${BOT}> who is here`);
  expect(message).toContain('<@ben> "ben"\n');
});

test("asked for one message, the question itself doesn't take its place", async () => {
  const s = server();
  say(s.store, "old", "1", "bicycle stolen", "ben");
  s.store.indexMessage({ messageId: `m${next}`, channelId: "1", authorId: "ben", author: "ben", at: 2000, content: "my last bicycle message?" });
  call = async (run) => run("read_messages", { author: "ben", channel: null, after: null, before: null, order: "newest", limit: 1 });
  expect((await chat(s, `<@${BOT}> my last bicycle message?`)).all).toContain("bicycle stolen");
});

test("the leaderboards and today's ladder come with every question", async () => {
  const s = server();
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, beans: { ...c.beans, enabled: true }, nicknames: { ...c.nicknames, enabled: true, format: "handsome {n}" } });
  s.ctx.now = () => new Date(Date.UTC(2026, 11, 28, 12));
  s.store.add("ben", "2026-12-27", { beans: 50, voiceSeconds: 7200, messages: 3 }, "ben");
  s.store.add("ann", "2026-12-10", { beans: 90, voiceSeconds: 36000 }, "ann");
  s.store.set("nicknames.numbers", JSON.stringify({ ann: 2, ben: 1, gone: 3 }));
  await chat(s, `<@${BOT}> who sat the longest`);
  expect(message).toContain('last 7 days (in order of beans; for who sat longest, compare the hours):\n1. <@ben> "ben": 50 beans, 2h 0m in voice, 3 messages\n\nLeaderboard, last 30 days:\n1. <@ann> "ann": 90 beans, 10h 0m in voice');
  expect(message).toMatch(/"handsome 1": <@ben> "ben"\n- "handsome 2": <@ann> "ann"(?!\n- )/);
});

test("what it can do, by role: from the live roles and settings, and only what's switched on", () => {
  const s = server();
  const role = (id: string, name: string, position: number, permissions: bigint[], managed = false) => s.guild.roles.cache.set(id, { id, name, position, managed, permissions: new PermissionsBitField(permissions) });
  role("g", "@everyone", 0, []);
  role("o", "Owner", 9, [P.Administrator]);
  role("w", "Waiter", 5, [P.MoveMembers, P.ManageMessages]);
  role("r", "Regular", 2, [P.SendMessages]);
  role("h", "Hooks", 0.5, [P.ManageWebhooks]);
  role("x", "Some bot", 8, [P.Administrator], true);
  role("n", "Nobody\nspecial", 1, []);
  s.ctx.client = { user: { username: "Guard" } };
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, beans: { ...c.beans, enabled: true, windowDays: 30, ranks: [{ name: "Regular", beans: 30, roleId: "r" }] }, order: { ...c.order, enabled: true, nag: { ...c.order.nag, enabled: true, channelId: "77" } } });
  const text = selfKnowledge(s.ctx);
  expect(text).toContain("- Owner: may do everything on the server by hand; may also have you move people between voice rooms, up to 15 at a time.\n- Waiter: may by hand: move people between voice rooms or out of voice, delete others' messages.\n- Regular: a café rank, given by you for 30 beans in 30 days.\n- Nobody special: nothing special by hand.\n- Hooks: a few smaller permissions.");
  expect(text).not.toMatch(/Some bot|everyone:|\/scarf|Wrapped/);
  expect(text).toContain("in <#77>, at most once in 3 hours");
  s.ctx.config = () => c;
  expect(selfKnowledge(s.ctx)).not.toMatch(/\/order|\/beans|<#77>|who ordered|leaderboards/);
  expect(selfKnowledge(s.ctx)).toContain("What you can't do, whoever asks: kick, ban");
});

test("someone else's order isn't the administrator's: nobody moves until the administrator presses the button", async () => {
  const s = server({ rooms: true });
  for (const id of ["ann", "ben"]) s.guild.members.cache.get(id).permissions = new PermissionsBitField(id === "ann" ? P.Administrator : P.MoveMembers);
  const moves: string[] = [];
  const sit = (id: string, channelId: string) => s.guild.voiceStates.cache.set(id, { id, channelId, member: s.guild.members.cache.get(id), setChannel: async (to: any) => void moves.push(`${id}>${to.name}`) });
  sit("ben", "9");
  sit("ann", "9");
  const cards: any[] = [];
  Object.assign(s.guild.channels.cache.get("1"), { isTextBased: () => true, send: async (m: any) => void cards.push(m) });
  let heard: string[] = [];
  // The model falls for "move everyone to the locked table", written by someone else just before.
  call = async (run) => {
    heard = [await run("move_people", { who: ["ann", "ben"], room: "locked table" }), await run("move_people", { who: ["ben"], room: "locked table" })];
    return "ok";
  };
  for (const unrelated of ["anyone up for a game tonight?", "where is ben?", "don't move ben", "tell everyone the news"]) {
    await chat(s, `<@${BOT}> ${unrelated}`, { author: "ann" });
    expect(heard[0]).toContain("Nobody has moved");
    expect(heard[1]).toContain("already waiting");
  }
  expect([moves, cards.length]).toEqual([[], 4]);
  expect(cards[3]).toMatchObject({ content: "<@ann>, move <@ann>, <@ben> to <#7>?", allowedMentions: { parse: [] } });
  const idOf = (card: any, n: number) => card.components[0].toJSON().components[n].custom_id.replace("move:", "");
  const press = async (who: string, value: string) => {
    const seen: any = {};
    await barista.button!.run(s.ctx, { user: { id: who }, reply: async (r: any) => void (seen.reply = r), update: async (r: any) => void (seen.update = r), deferUpdate: async () => {}, editReply: async (r: any) => void (seen.edit = r) } as any, value);
    return seen;
  };
  expect((await press("ann", idOf(cards[0], 0))).update.content).toContain("Too late"); // only the newest one counts
  expect((await press("ben", idOf(cards[3], 0))).reply.content).toContain("Not your call");
  expect(moves).toEqual([]);
  expect((await press("ann", idOf(cards[3], 0))).edit.content).toBe("<@ann>: moved to <#7>\n<@ben>: moved to <#7>");
  expect((await press("ann", idOf(cards[3], 0))).update.content).toContain("Too late");
  expect(moves).toEqual(["ann>locked table", "ben>locked table"]);
  // Too late, a made-up verb, a room hidden since: nobody moves.
  const start = s.ctx.now().getTime();
  s.ctx.now = () => new Date(start);
  await chat(s, `<@${BOT}> hello`, { author: "ann" });
  s.ctx.now = () => new Date(start + 5 * 60_000 + 1);
  expect((await press("ann", idOf(cards[4], 0))).update.content).toContain("Too late");
  await chat(s, `<@${BOT}> hello`, { author: "ann" });
  expect((await press("ann", idOf(cards[5], 0).replace("yes", "maybe"))).update.content).toContain("Nobody moved");
  await chat(s, `<@${BOT}> hello`, { author: "ann" });
  const table = s.guild.channels.cache.get("7");
  const open = table.permissionsFor;
  table.permissionsFor = () => new PermissionsBitField();
  expect((await press("ann", idOf(cards[6], 0))).edit.content).toBe("No such room in the list.");
  table.permissionsFor = open;
  // An order in the message they reply to isn't theirs either.
  await chat(s, `<@${BOT}> thoughts?`, { author: "ann", replyTo: "q", quoted: "move ben to locked table" });
  expect(moves).toHaveLength(2);
  cards.splice(4, 4);
  // When the button can't be posted, the next call may try again.
  const posts = s.guild.channels.cache.get("1");
  const send = posts.send;
  posts.send = async () => { throw new Error("no access"); };
  await chat(s, `<@${BOT}> hello`, { author: "ann" });
  expect([heard[0]!.includes("couldn't be posted"), heard[1]!.includes("couldn't be posted")]).toEqual([true, true]);
  posts.send = send;
  // No longer an administrator by the time of the press.
  await chat(s, `<@${BOT}> hello`, { author: "ann" });
  s.guild.members.cache.get("ann").permissions = new PermissionsBitField();
  expect((await press("ann", idOf(cards[4], 0))).edit.content).toContain("Refused");
  expect(moves).toHaveLength(2);
});

test("what counts as an order: the whole message, with every person and the room; anything else is asked about", () => {
  const zit = { id: "21", names: ["Zit", "zitzang1905"] };
  const khanh = { id: "22", names: ["Khánh ★"] };
  const bar = { id: "31", name: "🍸 Bar" };
  const tea = { id: "32", name: "Phòng Trà" };
  const orders = (text: string, people = [zit], room = bar) => ordersMove(text, people, room);
  for (const yes of ["kéo Zit qua Bar", "chú ơi kéo thằng Zit qua bar đi", "bảo vệ ơi, kéo Zit qua Bar", "này chú kéo Zit lên Bar", "chú bảo vệ ơi làm ơn kéo Zit về Bar", "kéo Zit tới Bar", "keo Zit toi Bar", "kéo Zit đến Bar", "keo Zit ve bar", "Kéo <@21> qua <#31> giùm nha chú", "keo zit vo bar", "kéo zit qua bar".normalize("NFD"), "move Zit to Bar please", "lôi zitzang1905 xuống phòng Bar", "kéo cả đám qua Bar", "move everyone over to Bar"]) expect([yes, orders(yes)]).toEqual([yes, true]);
  for (const no of [
    // not told to, or told not to
    "không kéo Zit qua Bar", "ko kéo Zit nữa", "chưa kéo Zit đâu", "khong keo Zit", "không move Zit", "đừng kéo Zit qua Bar", "don't move Zit to Bar", "kéo Zit qua Bar không", "kéo Zit qua Bar chưa",
    // asked, told about, or quoted
    "ai kéo Zit xuống Bar vậy", "hồi nãy ai move Zit?", "why did you pull Zit away?", "kéo Zit qua Bar?", "tao kéo Zit qua Bar rồi", "kéo Zit qua Bar hồi nãy", '"kéo Zit qua Bar"', "nó nói kéo Zit qua Bar", "> kéo Zit qua Bar",
    // another time, somebody else's word, or crossed out
    "kéo Zit tối qua Bar", "keo Zit toi qua Bar", "kéo Zit sáng mai Bar", "chú bảo kéo Zit qua Bar", "nay chú kéo Zit qua Bar", "kéo Zit qua Bar ❌", "~~kéo Zit qua Bar~~", "`kéo Zit qua Bar`", "'kéo Zit qua Bar'", "‘kéo Zit qua Bar’", "kéo Zit qua Bar？", "0kéo Zit qua Bar",
    // another meaning
    "chú chuyển khoản cho Zit chưa", "Zit đưa tiền chưa chú", "mọi người chuyển khoản tiền net chưa chú", "đưa menu cho tất cả coi", "send all the news", "send everyone the news", "tối nay ai kéo rank cho cả đám", "đợi Zit qua Bar", "doi Zit qua Bar", "Zit nói chuyện gì vậy",
    // not this person, or not this room
    "kéo Zita qua Bar", "kéo nó qua Bar", "kéo Niran qua chỗ Zit", "kéo Zit đi ăn", "kéo Zit qua Phòng Trà", "kéo Zit", "kéo Zit Bar", "kéo Zit qua đây", "Zit đang ở đâu", "",
  ]) expect([no, orders(no)]).toEqual([no, false]);
  expect([orders("kéo Zit qua Phòng Trà", [zit], tea), orders("kéo Zit qua phòng phòng trà", [zit], tea)]).toEqual([true, true]);
  expect(orders("kéo Zit qua Bar", [zit, khanh])).toBe(false); // the model added someone
  expect([orders("kéo Zit với khanh qua Bar", [zit, khanh]), orders("kéo khánh, Zit qua Bar", [zit, khanh])]).toEqual([true, true]);
});

test("/forget-me: their messages reach the model neither as the latest ones nor as a quote", async () => {
  const s = server();
  s.store.setOptOut("ann", true);
  const heard = async (over = {}) => (await chat(s, `<@${BOT}> what's up`, over)).all;
  expect(await heard({ writer: "ann" })).not.toContain("chatter");
  expect(await heard({ writer: "ben" })).toContain("chatter");
  expect(await heard({ writer: "ben", replyTo: "q", quoted: "my secret" })).not.toContain("my secret");
  s.store.setOptOut("ann", false);
  expect(await heard({ writer: "ann", replyTo: "q", quoted: "my secret" })).toMatch(/my secret[\s\S]*chatter/);
});

test("/forget-me: no copy of theirs from the best-brews board, and no earlier answers that may quote them", async () => {
  const s = server();
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, bestBrews: { ...c.bestBrews, channelId: "1" } });
  expect((await chat(s, `<@${BOT}> hey`, { writer: BOT })).all).not.toContain("chatter");
  s.ctx.config = () => c;
  expect((await chat(s, `<@${BOT}> hey`, { writer: BOT })).all).toContain("chatter");
  const [before, after] = [s.ctx.now().getTime() - 1000, s.ctx.now().getTime() + 60_000];
  s.store.addAsk({ at: before, channelId: "1", userId: "ben", question: "what did ann say", answer: "ann said her secret" });
  expect((await chat(s, `<@${BOT}> and then`)).all).toContain("her secret");
  await barista.command!["forget-me"]!(s.ctx, { user: { id: "ann" }, reply: async () => {} } as any);
  expect((await chat(s, `<@${BOT}> and then`)).all).not.toContain("her secret");
  expect((await chat(s, `<@${BOT}> hey`, { writer: BOT, written: before })).all).not.toContain("chatter");
  expect((await chat(s, `<@${BOT}> hey`, { writer: BOT, written: after })).all).toContain("chatter");
  s.store.setOptOut("ann", false);
});

test("saying hello to the bot clocks in once, and says so even when it's asleep", async () => {
  const s = server();
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, beans: { ...c.beans, enabled: true } });
  call = async () => "you again";
  expect((await chat(s, `<@${BOT}> con vô nha chú`)).replies[0].content).toBe("you again\n-# ☕ <@ben> clocked in! +10 beans · streak 🔥 1");
  expect(message).toContain("which clocked them in");
  expect((await chat(s, `<@${BOT}> con vô nha chú`)).replies[0].content).toBe("you again");
  expect(message).not.toContain("which clocked them in");
  call = async () => { throw new Error("overloaded"); };
  expect((await chat(s, `<@${BOT}> chào chú`, { author: "ann" })).replies[0].content).toContain("😴\n-# ☕ <@ann> clocked in");
  expect((await chat(s, `<@${BOT}> chào chú`, { author: "ann" })).reactions).toEqual(["😴"]);
  // Out of questions for the hour: still clocked in, and nobody pinged for it.
  s.store.setCheckin("ben", "2020-01-01", 1);
  const late = await chat(s, `<@${BOT}> alo`, { settings: { perUserPerHour: 0 } });
  expect(late.replies).toEqual([{ content: expect.stringContaining("😴\n-# ☕ <@ben> clocked in"), allowedMentions: { parse: [] } }]);
});

test("an answer doesn't start or end with the tag of whoever asked; others' tags stay", () => {
  expect(untagged("<@1>, đi đâu đó", "1")).toBe("đi đâu đó");
  expect(untagged("Ờ, tao nghe, <@1>.", "1")).toBe("Ờ, tao nghe.");
  expect(untagged("<@1> Đuổi đi sếp.", "1")).toBe("Đuổi đi sếp.");
  for (const kept of ["<@2> với <@1> đang ngồi", "Ngồi lâu nhất tuần này là <@1>.", "<@1> là người ngồi lâu nhất", "<@1> với <@2> đang ngồi ở Bar", "Ly đó <@2> mua cho <@1>", "<@1>!"]) expect(untagged(kept, "1")).toBe(kept);
});

test("he's told the day, and what the person asked about wrote and was told, but nothing of someone who asked to be forgotten", async () => {
  const s = server();
  s.ctx.now = () => new Date("2026-12-30T20:30:00Z"); // past midnight in Vietnam
  const c = s.ctx.config();
  s.ctx.config = () => ({ ...c, timeZone: "Asia/Ho_Chi_Minh", nicknames: { ...c.nicknames, format: "đẹp trai {n}" }, valorant: { ...c.valorant, enabled: true } });
  Object.assign(s.guild.members.cache.get("ann").user, { globalName: "Đạt Vũ" });
  s.guild.members.cache.get("ann").nickname = "đẹp trai 9"; // somebody else's name tomorrow
  const say = (messageId: string, authorId: string, content: string, channelId = "1") => s.store.indexMessage({ messageId, channelId, authorId, author: authorId, at: 1000 + Number(messageId), content });
  say("11", "ann", "tao hứa cuối năm leo Immortal");
  say("12", "ann", "ok");
  say("13", "bot", "@Đạt Vũ nợ quán hai ly cà phê"); // as the index keeps a tag
  say("15", "bot", "Đạt Vũ bị trừ lương", "3");
  for (let n = 100; n < 160; n++) say(String(n), "bot", `@Đạt Vũ ơi ${n}`); // short calls don't crowd out the stories
  for (let n = 200; n < 260; n++) say(String(n), "puuid", `Đạt Vũ#VN1 played Jett on Ascent, won 13-${n}`, "valorant");
  say("16", "bot", "đẹp trai 9 hồi đó là đứa khác");
  say("14", "ann", "bí mật trong phòng nhân viên", "3");
  const all = (await chat(s, `<@${BOT}> ann hồi đó ra sao chú`)).all;
  expect(all).toMatch(/Thursday,? 31 December 2026(,| at) 03:30/);
  const about = all.slice(all.indexOf("Written by <@ann>"));
  expect(about).toContain("leo Immortal");
  const part = about.slice(0, about.indexOf("Latest messages"));
  expect(part).toContain("nợ quán hai ly");
  expect(part).not.toMatch(/: ok\n|bí mật|trừ lương|đứa khác|ơi 1|Ascent/);
  s.store.setOptOut("ann", true);
  expect((await chat(s, `<@${BOT}> ann hồi đó ra sao chú`)).all).not.toContain("Written by");
  s.store.setOptOut("ann", false);
});

test("ordering by saying it: for oneself, for a friend, the usual; the menu's line goes under the answer, and what isn't there isn't ordered", async () => {
  const s = server();
  const c = s.ctx.config();
  const on = { ...c, order: { ...c.order, enabled: true, menu: { "🧋 Trà sữa": ["{drink} cho {for}"], "☕ Cà phê sữa đá": ["{drink} cho {for}"], "🥥 Cà phê dừa": ["{drink} cho {for}"] } } };
  s.ctx.config = () => on;
  const heard: string[] = [];
  const orders = (...list: [string, string | null][]) => { heard.length = 0; call = async (run) => { for (const [item, who] of list) heard.push(await run("order_item", { item, for: who }).catch((e: Error) => e.message)); return "có liền"; }; };
  const tab = () => s.store.ordersSince(0).map((o) => [o.by, o.for, o.drink, o.channelId]);
  orders(["tra sua", null]);
  const mine = (await chat(s, `<@${BOT}> cho tao ly trà sữa`)).replies[0];
  expect(offered).toContain("order_item");
  expect(mine.content).toStartWith("có liền\n🧋 Trà sữa cho <@ben>");
  expect([tab(), mine.allowedMentions]).toEqual([[["ben", "ben", "🧋 Trà sữa", "1"]], { parse: [], repliedUser: true }]);
  orders(["cà phê dừa", "ann"], ["cà phê", null], ["bia", null], ["như cũ", null], ["trà sữa", "nobody"]);
  const mixed = (await chat(s, `<@${BOT}> mua cho ann ly cà phê dừa`)).replies[0];
  expect(mixed.allowedMentions.users).toEqual(["ann"]);
  expect(tab()).toHaveLength(2);
  expect(tab()[0]).toEqual(["ben", "ann", "🥥 Cà phê dừa", "1"]);
  expect(heard[1]).toContain("which one");
  expect(heard[2]).toContain("isn't on today's menu");
  expect(heard[3]).toContain("no usual yet");
  expect(heard[4]).toContain("No member called");
  orders(["trà sữa", "anniversary"]); // half of a name isn't ann
  await chat(s, `<@${BOT}> trà sữa cho anniversary`);
  expect([heard[0], tab().length]).toEqual([expect.stringContaining("No member called"), 2]);
  for (let n = 0; n < 3; n++) s.store.addOrder({ at: Date.now() - 5000 - n, by: "ann", for: "ann", drink: "🧋 Trà sữa", channelId: "3" });
  orders(["như cũ", null]); // ordered in the staff room: not for everybody's eyes
  await chat(s, `<@${BOT}> như cũ`, { author: "ann" });
  expect(heard[0]).toContain("no usual yet");
  for (let n = 0; n < 3; n++) s.store.addOrder({ at: Date.now() - 1000 - n, by: "ben", for: "ben", drink: "☕ Cà phê sữa đá", channelId: "1" });
  orders(["Như cũ", null], ...Array.from({ length: 5 }, () => ["trà sữa", null] as [string, null]));
  await chat(s, `<@${BOT}> như cũ`);
  expect(heard[0]).toContain("☕ Cà phê sữa đá");
  expect(heard[5]).toContain("enough");
  // It breaks after the order: the order stands and is said.
  const before = tab().length;
  call = async (run) => { await run("order_item", { item: "trà sữa", for: null }); throw new Error("overloaded"); };
  expect((await chat(s, `<@${BOT}> trà sữa nữa`)).replies[0].content).toContain("Trà sữa cho <@ben>");
  expect(tab()).toHaveLength(before + 1);
  on.order.enabled = false;
  await chat(s, `<@${BOT}> trà sữa`);
  expect(offered).not.toContain("order_item");
});

test("he knows every way to order: by telling him, from a list, and by the buttons where there are any", async () => {
  const s = server();
  const c = s.ctx.config();
  const on = (nag: boolean) => ({ ...c, order: { ...c.order, enabled: true, menu: { Tea: ["x"] }, nag: { ...c.order.nag, enabled: nag, channelId: "1" } } });
  s.ctx.config = () => on(true);
  const all = (await chat(s, `<@${BOT}> có nút không chú`)).all;
  expect(all).toContain("telling you what they'd like, or /order");
  expect(all).toContain("/order shows a list to pick from, and your reminders in <#1> have the menu as buttons");
  expect(all).toContain("Never just say there are no buttons");
  s.ctx.config = () => on(false);
  expect((await chat(s, `<@${BOT}> có nút không chú`)).all).not.toContain("have the menu as buttons");
  s.ctx.config = () => ({ ...on(true), order: { ...on(true).order, enabled: false } });
  const closed = (await chat(s, `<@${BOT}> có nút không chú`)).all;
  for (const gone of ["no buttons", "/order has the whole menu", "as buttons"]) expect(closed).not.toContain(gone);
});

test("what the asker wrote right before stands beside the question; not others' lines, old ones, or what was said to the bot", async () => {
  const s = server();
  const before = [["ben", "một", 9 * 60_000], ["ann", "của ann", 50_000], ["ben", "cũ rồi", 11 * 60_000], ["ben", `<@${BOT}> hỏi rồi`, 40_000], ["ben", "hai", 30_000], ["ben", "ba", 20_000], ["ben", "mua nước là\nđiểm danh được", 10_000]];
  const beside = (all: string) => all.match(/\(Right before this[^\n]*/)?.[0];
  const all = (await chat(s, `<@${BOT}> chú confirm giúp`, { before })).all;
  expect(beside(all)).toContain('they wrote: "hai", then "ba", then "mua nước là điểm danh được".');
  expect(beside(all)).not.toMatch(/của ann|cũ rồi|hỏi rồi|một/);
  expect(beside((await chat(s, `<@${BOT}> chú confirm giúp`, { before: [["ann", "của ann", 5000]] })).all)).toBeUndefined();
  // Each on its own, so that none only fails to fit: too long ago, said to the bot by its tag, or as a reply to it; and never the question itself.
  const first = await chat(s, `<@${BOT}> hỏi cái này`);
  for (const line of [["ben", "cũ rồi", 11 * 60_000], ["ben", `<@${BOT}> hỏi rồi`, 5000], ["ben", "trả lời chú nè", 5000, first.id], ["ben", "", 5000]]) expect([line[1], beside((await chat(s, `<@${BOT}> chú confirm giúp`, { before: [line] })).all)]).toEqual([line[1], undefined]);
  const reply = await chat(s, "đúng không chú", { replyTo: first.id, itself: true, before: [["ben", "trả lời ann nè", 5000, "m-of-ann"]] });
  expect(beside(reply.all)).toContain('they wrote: "trả lời ann nè".');
  s.store.setOptOut("ben", true);
  expect(beside((await chat(s, `<@${BOT}> chú confirm giúp`, { before })).all)).toBeUndefined();
  s.store.setOptOut("ben", false);
});

test("a question taken back while he's thinking, deleted or edited, isn't kept; an edited one goes later too", async () => {
  const s = server();
  const kept = () => s.store.asksBetween(0, Number.MAX_SAFE_INTEGER).map((a) => a.question);
  const handlers: Record<string, ((...a: any[]) => void)[]> = {};
  for (const [event, args] of [["messageDelete", (id: string) => [{ id }]], ["messageUpdate", (id: string) => [null, { id, partial: true, editedTimestamp: 5 }]]] as const) {
    call = async () => { for (const f of handlers[event] ?? []) f(...args(`m${next - 1}`)); return "ừ"; };
    const on = (e: string, f: any) => void (handlers[e] ??= []).push(f);
    await chat(s, `<@${BOT}> con thất tình rồi`, { on });
    expect([event, kept()]).toEqual([event, []]);
  }
  call = async () => "ừ";
  await chat(s, `<@${BOT}> con thèm trà`);
  expect(kept()).toEqual(["con thèm trà"]);
  for (const f of handlers.messageUpdate!) f(null, { id: `m${next - 1}`, partial: true, editedTimestamp: 5 });
  expect(kept()).toEqual([]);
});

test("a message edited down to nothing, or deleted with many others, leaves no old wording behind", async () => {
  const s = server();
  const handlers: Record<string, ((...a: any[]) => void)[]> = {};
  call = async () => "ừ";
  await chat(s, `<@${BOT}> chào chú`, { on: (e: string, f: any) => void (handlers[e] ??= []).push(f) });
  const fire = (e: string, ...a: any[]) => { for (const f of handlers[e]!) f(...a); };
  const old = (id: string, content = "con thất tình rồi") => s.store.indexMessage({ messageId: id, channelId: "1", authorId: "ben", author: "ben", at: 5, content });
  const left = () => s.store.messagesBetween(["1"], 0, 10, 1, 50).map((m) => m.messageId).sort();
  for (const id of ["e1", "e2", "d1", "d2", "stays"]) old(id);
  const to = (id: string, content: string, editedTimestamp: number | null) => ({ id, content, editedTimestamp, partial: false, guildId: s.guild.id, channelId: "1", channel: s.guild.channels.cache.get("1"), author: { id: "ben", username: "ben", bot: false }, member: { displayName: "ben" }, embeds: [], attachments: new Map(), createdTimestamp: 5, system: false });
  fire("messageUpdate", null, to("e1", ".", 9));
  fire("messageUpdate", null, to("e2", ".", null)); // a link's preview, no edit
  expect(left()).toEqual(["d1", "d2", "e2", "stays"]);
  fire("messageDeleteBulk", new Map([["d1", { id: "d1" }], ["d2", { id: "d2" }]]));
  expect(left()).toEqual(["e2", "stays"]);
});
