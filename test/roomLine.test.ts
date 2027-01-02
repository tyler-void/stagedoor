import { expect, test } from "bun:test";
import { ChannelType } from "discord.js";
import { parseConfig } from "../bot/config.ts";
import { lineFor, look, mayWrite, roomLine } from "../bot/features/roomLine.ts";
import { dice, hash } from "../bot/table.ts";
import { server } from "./fakeServer.ts";

const MINUTE = 60_000;
const NINE = Date.UTC(2026, 11, 28, 14); // 21:00 in Vietnam
const WORDS = { enabled: true, text: "{drinks}, ngồi từ {since}", more: "+{n} ly", late: { from: 2, to: 6, text: "{drinks}, chưa ai chịu về" }, crowd: { people: 0, text: "đông quá, kê thêm ghế rồi, {drinks}" } };
const COFFEE = "☕ Cà phê sữa đá";
const TEA = "🧋 Trà sữa";

/** The café, and as much of Discord as a room's line needs, as it behaved on 2026-12-28. */
function cafe() {
  const s = server({ rooms: true });
  // A copy: what a file leaves out is the defaults themselves, and tests change it.
  const config = structuredClone(parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", roomLine: WORDS }));
  let clock = NINE;
  let on: Record<string, ((...d: any[]) => void)[]> = {};
  const lines = new Map<string, string>();
  const starts = new Map<string, number>();
  const writes: [string, string | null][] = [];
  const asked: any[] = [];
  const hooks: { put: (id: string, status: string | null, signal?: AbortSignal) => unknown; after: () => void; queued: boolean; answer: boolean; events: boolean } = { put: () => {}, after: () => {}, queued: false, answer: true, events: true };
  const emit = (event: string, ...d: any[]) => (on[event] ?? []).forEach((f) => f(...d));
  const heard = (id: string, status: string | null) => hooks.events && emit("VOICE_CHANNEL_STATUS_UPDATE", { guild_id: config.guildId, id, status });
  const line = (id: string, status: string | null) => {
    if (status) lines.set(id, status);
    else lines.delete(id);
    heard(id, status);
  };
  const listen = { on: (event: string, f: any) => void (on[event] ??= []).push(f) };
  const tell = () => emit("CHANNEL_INFO", { guild_id: config.guildId, channels: [...s.guild.channels.cache.keys()].filter((id) => lines.has(id) || starts.has(id)).map((id) => ({ id, status: lines.get(id) ?? null, voice_start_time: starts.get(id) ?? null })) });
  s.guild.shard = { status: 0, send: (d: any) => { asked.push(d); if (hooks.answer) tell(); } };
  s.guild.members.me = { id: "bot" };
  const client = {
    ...listen, ws: listen,
    rest: { put: async (path: string, { body, signal }: any) => {
      const id = path.split("/")[2]!;
      const stopped = () => { if (signal?.aborted) throw new DOMException("This operation was aborted", "AbortError"); };
      await hooks.put(id, body.status, signal);
      if (hooks.queued) stopped(); // dropped before it went out
      writes.push([id, body.status]);
      line(id, body.status); // the event comes before the answer
      hooks.after();
      await Bun.sleep(0);
      stopped(); // too late: it has arrived
    } },
  };
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock), client });
  const seats = s.guild.voiceStates.cache;
  const count = (id: string | null) => [...seats.values()].filter((v: any) => v.channelId === id).length; // to Discord a bot keeps a call going too
  const go = (id: string, to: string | null) => {
    const from = seats.get(id)?.channelId ?? null;
    if (to) seats.set(id, { id, channelId: to });
    else seats.delete(id);
    emit("voiceStateUpdate", { channelId: from }, { id, channelId: to, guild: { id: config.guildId } });
    if (from && count(from) === 0) {
      starts.delete(from);
      emit("VOICE_CHANNEL_START_TIME_UPDATE", { guild_id: config.guildId, id: from, voice_start_time: null });
      if (lines.has(from)) line(from, null);
    }
    if (to && count(to) === 1) {
      starts.set(to, clock / 1000);
      emit("VOICE_CHANNEL_START_TIME_UPDATE", { guild_id: config.guildId, id: to, voice_start_time: clock / 1000 });
    }
  };
  const start = () => { on = {}; roomLine.attach!(s.ctx); void look(s.ctx); }; // it asks as soon as it's connected
  start();
  return {
    ...s, config, go, line, lines, starts, writes, asked, hooks, emit, tell, start,
    pass: (ms: number) => (clock += ms),
    order: (who: string, drink = COFFEE, channelId = "1", by = who) => s.store.addOrder({ at: clock, by, for: who, drink, channelId }),
    /** Rounds of the clock, ten seconds each. */
    rounds: async (n = 1) => { for (let k = 0; k < n; k++) { await look(s.ctx); clock += 10_000; } },
    kept: () => JSON.parse(s.store.get("room.lines") ?? "null"),
  };
}

test("the text: two drinks by name, the rest counted, no emoji; the late words between two and six; a time of day", () => {
  const at = (time: string) => new Date(`2026-12-28T${time}:00+07:00`);
  const say = (drinks: string[], since = "21:00", now = "22:00") => lineFor(WORDS, drinks, at(since), at(now), "Asia/Ho_Chi_Minh");
  expect(say([])).toBeNull();
  expect(say([COFFEE])).toBe("1 cà phê sữa đá, ngồi từ 21h");
  expect(say([TEA, COFFEE, COFFEE], "09:05")).toBe("2 cà phê sữa đá, 1 trà sữa, ngồi từ 9h05");
  expect(say([TEA, COFFEE, COFFEE, TEA, "Bia", "💧 Just water", COFFEE], "21:30")).toBe("3 cà phê sữa đá, 2 trà sữa +2 ly, ngồi từ 21h30");
  expect([say([TEA], "21:00", "01:59"), say([TEA], "21:00", "02:00"), say([TEA], "21:00", "05:59"), say([TEA], "21:00", "06:00")].map((l) => l!.endsWith("chịu về"))).toEqual([false, true, true, false]);
  const night = { ...WORDS, late: { ...WORDS.late, from: 23, to: 3 } };
  expect(["22:59", "23:00", "02:59", "03:00"].map((t) => lineFor(night, [TEA], at("21:00"), at(t), "Asia/Ho_Chi_Minh")!.endsWith("chịu về"))).toEqual([false, true, true, false]);
  expect(say(["☕"])).toStartWith("1 ☕");
  expect(say(["x".repeat(900)])!.length).toBe(500);
});

test("a crowd's line beats the late one, and stands without cups, comma and all", () => {
  const at = (time: string) => new Date(`2026-12-28T${time}:00+07:00`);
  const say = (drinks: string[], now: string, words = WORDS.crowd.text) => lineFor({ ...WORDS, crowd: { people: 5, text: words } }, drinks, at("21:00"), at(now), "Asia/Ho_Chi_Minh", true);
  expect(say([COFFEE, TEA, COFFEE], "22:00")).toBe("đông quá, kê thêm ghế rồi, 2 cà phê sữa đá, 1 trà sữa");
  expect(say([COFFEE], "03:00")).toBe("đông quá, kê thêm ghế rồi, 1 cà phê sữa đá");
  expect(say([], "22:00")).toBe("đông quá, kê thêm ghế rồi");
  expect(say([], "22:00", "đông, {drinks}, từ {since}")).toBe("đông, từ 21h");
});

test("whether it may write: over nothing or itself, once a minute, never over a person or after being wiped", () => {
  const t = { mine: ["a", "b"], wrote: "b", tried: 1000, hush: false };
  const later = 1000 + MINUTE;
  expect(mayWrite(t, null, "c", later)).toBe(true);
  expect(mayWrite(t, "b", "c", later)).toBe(true);
  expect(mayWrite(t, "b", "c", later - 1)).toBe(false);
  expect(mayWrite({ ...t, tried: 0 }, null, "c", 5)).toBe(true);
  expect(mayWrite(t, "leo rank", "c", later)).toBe(false);
  expect(mayWrite({ ...t, hush: true }, null, "c", later)).toBe(false);
  expect(mayWrite(t, "b", "b", later)).toBe(false);
  expect(mayWrite(t, "a", "b", later)).toBe(false); // its own older line, heard late
  expect(mayWrite(t, "a", "c", later)).toBe(true);
  expect(mayWrite(t, null, "b", later)).toBe(true); // a person's line is gone again
});

test("a drink ordered on the way is carried in, an older one isn't; no cups, no line", async () => {
  const c = cafe();
  c.order("ben", TEA);
  c.pass(1);
  c.go("ben", "9");
  c.go("ben", null);
  c.order("ben");
  c.pass(1);
  c.order("ann", TEA);
  c.pass(15 * MINUTE);
  c.go("ben", "9"); // the first was left on a table that's been cleared, the second is too old
  await c.rounds();
  expect(c.writes).toEqual([]);
  c.go("ben", null);
  c.order("ann");
  c.pass(MINUTE);
  c.go("ann", "9");
  await c.rounds();
  expect(c.writes).toEqual([["9", "1 cà phê sữa đá, ngồi từ 21h16"]]);
  expect(c.asked).toHaveLength(1);
});

test("a burst of orders is one more write, a minute after the first; nothing is written twice", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.go("ann", "9");
  c.order("ben");
  await c.rounds();
  c.order("ann"); c.pass(1); c.order("ben", TEA); c.pass(1); c.order("ann", COFFEE, "1", "ben"); // a treat lands by who drinks it
  await c.rounds(5);
  expect(c.writes).toHaveLength(1);
  await c.rounds(30);
  expect(c.writes.map((w) => w[1])).toEqual(["1 cà phê sữa đá, ngồi từ 21h", "3 cà phê sữa đá, 1 trà sữa, ngồi từ 21h"]);
});

test("walking off leaves the cup behind, going home too; an emptied room starts clean", async () => {
  const c = cafe();
  c.go("ann", "9");
  c.go("ben", "9");
  c.order("ben");
  c.go("ben", "7"); // within the same ten seconds
  await c.rounds();
  expect(c.writes).toEqual([["9", "1 cà phê sữa đá, ngồi từ 21h"]]);
  c.go("ben", null);
  c.pass(MINUTE);
  c.order("ann", TEA);
  await c.rounds();
  expect(c.lines.get("9")).toBe("1 cà phê sữa đá, 1 trà sữa, ngồi từ 21h");
  c.go("ann", null);
  c.pass(1600);
  c.go("ann", "9");
  await c.rounds(10);
  expect([c.lines.get("9"), c.writes.length]).toEqual([undefined, 2]);
  c.order("ann", TEA);
  await c.rounds();
  expect(c.lines.get("9")).toMatch(/^1 trà sữa, ngồi từ 21h\d+$/);
});

test("a music bot that stays keeps Discord's call going, but not the table: the line goes, and the next people start their own", async () => {
  const c = cafe();
  c.go("bot", "9");
  c.go("ben", "9");
  c.pass(1);
  c.order("bot", TEA);
  c.order("ben");
  await c.rounds();
  expect(c.lines.get("9")).toBe("1 cà phê sữa đá, ngồi từ 21h");
  c.go("ben", null);
  await Bun.sleep(1);
  expect([c.lines.has("9"), c.starts.has("9"), c.kept().tables]).toEqual([false, true, {}]);
  c.pass(30 * MINUTE);
  c.go("ann", "9");
  c.order("ann", TEA);
  await c.rounds();
  expect(c.lines.get("9")).toBe("1 trà sữa, ngồi từ 21h30");
  c.start(); // Discord still tells the old start
  c.pass(1);
  c.order("ann", TEA);
  await c.rounds(8);
  expect(c.lines.get("9")).toBe("2 trà sữa, ngồi từ 21h30");
  c.line("9", "nghe nhạc");
  c.go("ann", null);
  await Bun.sleep(1);
  expect(c.lines.get("9")).toBe("nghe nhạc"); // a person's stays
});

test("a treat stands where the one who drinks it sits, not the one who paid", async () => {
  const c = cafe();
  c.go("ann", "7");
  c.go("ben", "9");
  c.order("ben", COFFEE, "1", "ann");
  await c.rounds();
  expect(c.writes.map((w) => w[0])).toEqual(["9"]);
});

test("a person's line is never touched; when they take it away the bot may speak again; wiping the bot's own keeps it quiet until the room was empty", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.line("9", "đang leo rank");
  c.order("ben");
  await c.rounds(10);
  expect(c.writes).toEqual([]);
  c.line("9", null);
  await c.rounds();
  expect(c.lines.get("9")).toBe("1 cà phê sữa đá, ngồi từ 21h");
  c.line("9", "chơi Lego"); // replaced
  c.order("ben", TEA);
  await c.rounds(10);
  expect(c.lines.get("9")).toBe("chơi Lego");
  c.line("9", null);
  await c.rounds();
  expect(c.lines.get("9")).toContain("trà sữa");
  c.line("9", null); // wiped
  c.order("ben", TEA);
  await c.rounds(10);
  expect(c.lines.has("9")).toBe(false);
  c.line("9", "x"); c.line("9", null);
  await c.rounds(10);
  expect(c.lines.has("9")).toBe(false);
  c.go("ben", null);
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  expect(c.lines.get("9")).toContain("1 cà phê sữa đá");
});

test("an old event of its own that comes late neither silences it nor makes it write again; without any events it still knows its line", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  const first = c.writes[0]![1];
  c.order("ben", TEA);
  await c.rounds(8);
  expect(c.writes).toHaveLength(2);
  c.emit("VOICE_CHANNEL_STATUS_UPDATE", { guild_id: c.config.guildId, id: "9", status: first });
  c.emit("VOICE_CHANNEL_STATUS_UPDATE", { guild_id: "elsewhere", id: "9", status: "x" });
  await c.rounds(10);
  expect(c.writes).toHaveLength(2);
  c.order("ben", TEA);
  await c.rounds();
  expect(c.writes).toHaveLength(3);
  c.hooks.events = false;
  c.order("ben", TEA);
  await c.rounds(20);
  expect(c.writes).toHaveLength(4);
});

test("only drinks ordered where everyone who sees the room can read, and each lands once", async () => {
  const c = cafe();
  c.go("ann", "9");
  c.order("ann", COFFEE, "3"); // the staff room
  c.pass(1);
  c.order("ann", COFFEE, "deleted");
  await c.rounds(3);
  expect(c.writes).toEqual([]);
  c.go("ann", "10"); // staff only: but those cups stand on the other table
  await c.rounds(3);
  expect(c.writes).toEqual([]);
  c.order("ann", TEA, "3");
  await c.rounds();
  expect(c.writes).toEqual([["10", expect.stringContaining("1 trà sữa,")]]);
  c.guild.memberCount = 9; // who sees the room isn't known
  c.guild.members.fetch = async () => { throw new Error("timed out"); };
  c.order("ann", TEA, "3");
  await c.rounds(10);
  expect(c.writes).toHaveLength(1);
});

test("not under the AFK room, the lobby, ignored rooms and stages; a test bot only under its own", async () => {
  const under = async (set: (c: ReturnType<typeof cafe>) => void) => {
    const c = cafe();
    set(c);
    c.go("ben", "9");
    c.order("ben");
    await c.rounds();
    return c.writes.length;
  };
  expect(await under(() => {})).toBe(1);
  expect(await under((c) => (c.guild.afkChannelId = "9"))).toBe(0);
  expect(await under((c) => (c.config.voiceRooms.lobbyChannelId = "9"))).toBe(0);
  expect(await under((c) => (c.config.voice.ignoreChannels = ["9"]))).toBe(0);
  expect(await under((c) => (c.guild.channels.cache.get("9").type = ChannelType.GuildStageVoice))).toBe(0);
  expect(await under((c) => (c.config.onlyChannels = ["7"]))).toBe(0);
  expect(await under((c) => (c.config.onlyChannels = ["9"]))).toBe(1);
  expect(await under((c) => (c.config.roomLine.enabled = false))).toBe(0);
});

test("a drink ordered in the lobby is carried into the room it opens", async () => {
  const c = cafe();
  c.config.voiceRooms.lobbyChannelId = "7";
  c.go("ben", "7");
  c.order("ben");
  await c.rounds();
  c.go("ben", "9");
  await c.rounds();
  expect(c.writes).toHaveLength(1);
});

test("a restart in the middle of an evening: the same cups, nothing written twice, nothing before Discord has answered", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  c.hooks.answer = false;
  c.start();
  c.order("ben", TEA);
  await c.rounds(9);
  expect([c.writes.length, c.asked.length]).toEqual([1, 4]); // asked again every 30 seconds, not every round
  c.tell();
  await c.rounds(9);
  expect(c.writes.map((w) => w[1])).toEqual(["1 cà phê sữa đá, ngồi từ 21h", "1 cà phê sữa đá, 1 trà sữa, ngồi từ 21h"]);
  c.emit("shardReady"); // a new session of the connection
  await c.rounds();
  expect(c.asked).toHaveLength(5);
});

test("people who sit there already when it connects: Discord's own start of the evening", async () => {
  const c = cafe();
  c.hooks.answer = false;
  c.start();
  c.go("ben", "9");
  c.pass(10 * MINUTE);
  c.order("ben");
  c.hooks.answer = true;
  await c.rounds(2);
  expect(c.writes).toEqual([["9", "1 cà phê sữa đá, ngồi từ 21h"]]);
});

test("what happened while it was away counts: another evening, a person's line, the bot's line wiped", async () => {
  const away = async (change: (c: ReturnType<typeof cafe>) => void) => {
    const c = cafe();
    c.go("ben", "9");
    c.order("ben");
    await c.rounds();
    c.hooks.answer = false;
    c.start();
    change(c);
    c.pass(20 * MINUTE);
    c.hooks.answer = true;
    c.order("ben", TEA);
    await c.rounds(3);
    return c;
  };
  const again = await away((c) => { c.starts.set("9", NINE / 1000 + 600); c.lines.delete("9"); });
  expect(again.lines.get("9")).toBe("1 trà sữa, ngồi từ 21h10");
  expect((await away((c) => c.lines.set("9", "leo rank"))).lines.get("9")).toBe("leo rank");
  expect((await away((c) => c.lines.delete("9"))).lines.has("9")).toBe(false);
  // Its line stayed under a room that emptied: taken away, so it doesn't greet the next guests.
  const empty = await away((c) => { c.guild.voiceStates.cache.clear(); c.starts.delete("9"); });
  expect([empty.lines.has("9"), empty.writes.at(-1)]).toEqual([false, ["9", null]]);
});

test("everyone leaves while a line is on its way: it's taken back, also when others sit down already", async () => {
  for (const [others, second] of [[false, false], [true, false], [false, true], [true, true]]) {
    const c = cafe();
    c.go("ben", "9");
    c.order("ben");
    if (second) {
      await c.rounds(8);
      c.order("ben", TEA);
    }
    c.hooks.put = async (_, status) => {
      if (!status) return;
      c.go("ben", null);
      c.pass(1000);
      if (others) c.go("ann", "9");
    };
    await c.rounds();
    expect([c.lines.has("9"), c.writes.at(-1)]).toEqual([false, ["9", null]]);
    if (!others) continue;
    c.hooks.put = () => {};
    c.order("ann", TEA);
    await c.rounds();
    expect(c.lines.get("9")).toStartWith("1 trà sữa");
  }
});

test("a person who writes while the bot's line waits its turn, or right after it, keeps theirs", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  c.hooks.queued = true;
  c.hooks.put = () => c.line("9", "leo rank");
  await c.rounds(9);
  expect([c.lines.get("9"), c.writes.length, c.log]).toEqual(["leo rank", 0, []]);
  c.line("9", null);
  c.hooks.put = () => {};
  c.hooks.after = () => c.line("9", "nghỉ xíu");
  await c.rounds();
  c.hooks.after = () => {};
  c.order("ben", TEA);
  await c.rounds(9);
  expect([c.lines.get("9"), c.writes.length]).toEqual(["nghỉ xíu", 1]);
});

test("a line somebody left under the empty room is theirs; and when no event comes at all, its own isn't written again", async () => {
  const c = cafe();
  c.line("9", "phòng này của tao");
  c.go("ben", "9");
  c.order("ben");
  await c.rounds(9);
  expect(c.writes).toEqual([]);
  const deaf = cafe();
  deaf.hooks.events = false;
  deaf.go("ben", "9");
  deaf.order("ben");
  await deaf.rounds(30);
  expect(deaf.writes).toHaveLength(1);
});

test("someone wipes the bot's line while its next one waits: that one doesn't go up, and if it did, it's taken back", async () => {
  for (const queued of [true, false]) {
    const c = cafe();
    c.go("ben", "9");
    c.order("ben");
    await c.rounds(8);
    c.order("ben", TEA);
    c.hooks.queued = queued;
    c.hooks.put = (_, status) => void (status && c.line("9", null));
    await c.rounds(9);
    expect(c.lines.has("9")).toBe(false);
  }
});

test("a person's line that comes while the bot takes its own away stays, there and in the next room", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.go("ann", "7");
  c.order("ben"); c.pass(1); c.order("ann");
  await c.rounds();
  c.hooks.queued = true;
  c.hooks.put = () => { c.line("7", "của tao"); c.line("9", "của tao nữa"); };
  c.config.roomLine.enabled = false;
  await c.rounds(9);
  expect([...c.lines.values()].sort()).toEqual(["của tao", "của tao nữa"]);
});

test("a line it may no longer take away is said once, and one that failed is tried again for the next people", async () => {
  const c = cafe();
  c.go("ann", "10");
  c.order("ann", COFFEE, "3");
  await c.rounds();
  c.guild.channels.cache.get("10").permissionsFor = c.guild.channels.cache.get("9").permissionsFor;
  c.hooks.put = () => { throw Object.assign(new Error("Missing Permissions"), { code: 50013 }); };
  await c.rounds(60);
  expect(c.log).toEqual(["roomLine: couldn't clear a line: Missing Permissions"]);
  const music = cafe();
  music.go("bot", "9");
  music.go("ben", "9");
  music.order("ben");
  await music.rounds();
  let tries = 0;
  music.hooks.put = () => { if (++tries < 2) throw Object.assign(new Error("503"), { code: 0 }); };
  music.go("ben", null);
  await Bun.sleep(1);
  music.go("ann", "9");
  music.order("ann", TEA);
  await music.rounds(9);
  expect(music.lines.get("9")).toStartWith("1 trà sữa");
});

/** Two people here are a crowd, so the café's two will do. */
const crowd = (people = 2) => {
  const c = cafe();
  c.config.roomLine.crowd = { ...WORDS.crowd, people };
  return c;
};

test("one more stool: at once from so many people on, and over only after five minutes with fewer", async () => {
  const c = crowd();
  c.go("ben", "9");
  c.go("bot", "9"); // no stool for a bot
  await c.rounds(3);
  expect(c.writes).toEqual([]);
  c.go("ann", "9");
  await c.rounds();
  expect(c.lines.get("9")).toBe("đông quá, kê thêm ghế rồi");
  c.order("ben");
  await c.rounds(7);
  expect(c.lines.get("9")).toBe("đông quá, kê thêm ghế rồi, 1 cà phê sữa đá");
  for (let n = 0; n < 3; n++) { // a connection that keeps dropping
    c.go("ann", null);
    await c.rounds(29);
    c.go("ann", "9");
    await c.rounds();
  }
  expect(c.writes).toHaveLength(2);
  c.go("ann", null);
  await c.rounds(30);
  expect(c.lines.get("9")).toStartWith("đông quá");
  await c.rounds();
  expect(c.lines.get("9")).toBe("1 cà phê sữa đá, ngồi từ 21h");
});

test("a crowd that thinned out without a drink leaves no line; a person's own line beats a crowd; switching the crowd off ends it", async () => {
  const c = crowd();
  c.go("ben", "9");
  c.go("ann", "9");
  await c.rounds(2);
  c.go("ann", null);
  await c.rounds(33);
  expect(c.lines.has("9")).toBe(false);
  expect(c.writes.map((w) => w[1])).toEqual(["đông quá, kê thêm ghế rồi", null]);
  c.line("9", "leo rank");
  c.go("ann", "9");
  await c.rounds(9);
  expect(c.lines.get("9")).toBe("leo rank");
  c.line("9", null);
  await c.rounds();
  expect(c.lines.get("9")).toBe("đông quá, kê thêm ghế rồi");
  c.config.roomLine.crowd.people = 0;
  await c.rounds(9);
  expect(c.lines.has("9")).toBe(false);
  const three = crowd(3);
  three.go("ben", "9");
  three.go("ann", "9");
  await three.rounds(9);
  expect(three.writes).toEqual([]);
});

test("a crowd in a room says nothing of drinks its readers couldn't see ordered; a restart doesn't end it", async () => {
  const c = crowd();
  c.go("ben", "9");
  c.go("ann", "9");
  c.order("ann", COFFEE, "3");
  await c.rounds();
  expect(c.lines.get("9")).toBe("đông quá, kê thêm ghế rồi");
  c.go("ann", null);
  await c.rounds(6);
  c.start();
  await c.rounds(20);
  expect(c.lines.get("9")).toBe("đông quá, kê thêm ghế rồi");
});

test("switched on again later: Discord's own start of the evening, not the moment it was switched on", async () => {
  const c = cafe();
  await c.rounds();
  c.config.roomLine.enabled = false;
  await c.rounds();
  c.go("ben", "9");
  c.pass(30 * MINUTE);
  c.config.roomLine.enabled = true;
  c.order("ben");
  await c.rounds(3);
  expect(c.lines.get("9")).toMatch(/ngồi từ 21h$/);
});

test("the same words two evenings in a row are the second evening's own; while Discord fails, taking a line away is tried once a minute", async () => {
  const c = cafe();
  c.config.roomLine.text = "{drinks}";
  for (let evening = 0; evening < 2; evening++) {
    c.go("ben", "9");
    c.order("ben");
    await c.rounds(20);
    expect(c.lines.get("9")).toBe("1 cà phê sữa đá");
    c.go("ben", null);
    c.pass(20 * MINUTE);
  }
  expect(c.writes).toHaveLength(2);
  c.go("bot", "9");
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  c.hooks.put = () => { throw Object.assign(new Error("503"), { code: 0 }); };
  c.go("ben", null);
  await c.rounds(30); // five minutes
  expect(c.log.length).toBeGreaterThanOrEqual(5);
  expect(c.log.length).toBeLessThanOrEqual(6);
  c.hooks.put = () => { throw Object.assign(new Error("Missing Access"), { code: 50001 }); };
  await c.rounds(60);
  expect(c.log.filter((l) => l.includes("Missing Access"))).toHaveLength(1);
});

test("in whatever order things happen: no person's line it knew of is touched, and none of its own stays where it doesn't belong", async () => {
  const wrong: string[] = [];
  for (let seed = 0; seed < 250; seed++) {
    const roll = dice(hash(`room line ${seed}`));
    const c = cafe();
    const room = "9";
    if (seed % 2) c.config.roomLine.text = "{drinks}"; // the same words from one evening to the next
    // Discord a little later each time: a request waits, arrives, its event travels, its answer too.
    const todo: { t: number; run: () => void }[] = [];
    let t = 0;
    let news = 0;
    const later = (ms: number, run: () => void) => todo.push({ t: t + ms, run });
    let real: string | null = null;
    let told: string | null = null;
    const own = new Set<string>();
    const change = (status: string | null) => {
      real = status;
      news = Math.max(news + 0.001, t + roll() * 900); // events keep their order
      later(news - t, () => { told = status; c.emit("VOICE_CHANNEL_STATUS_UPDATE", { guild_id: c.config.guildId, id: room, status }); });
    };
    c.ctx.client.rest.put = (_: string, { body, signal }: any) =>
      new Promise((ok, no) => {
        const abort = () => no(new DOMException("aborted", "AbortError"));
        if (body.status) own.add(body.status);
        signal.addEventListener("abort", abort);
        later(roll() < 0.2 ? roll() * 20_000 : roll() * 600, () => {
          if (signal.aborted && roll() < 0.8) return;
          if (!signal.aborted && told !== null && told === real && !own.has(told)) wrong.push(`${seed}: over "${told}"`);
          change(body.status);
          later(roll() * 900, () => ok(undefined));
        });
      });
    const people = ["ann", "ben"];
    const seated = () => people.filter((p) => c.guild.voiceStates.cache.get(p));
    if (roll() < 0.3) c.go("bot", room);
    for (let n = 0; n < 40; n++) {
      later(roll() * 240_000, () => {
        const who = people[Math.floor(roll() * 2)]!;
        const what = roll();
        if (what < 0.4) {
          c.go(who, c.guild.voiceStates.cache.get(who) ? null : room);
          if (!c.guild.voiceStates.cache.size && real !== null) { real = null; later(0, () => { told = null; c.emit("VOICE_CHANNEL_STATUS_UPDATE", { guild_id: c.config.guildId, id: room, status: null }); }); }
        } else if (what < 0.8) c.order(who, roll() < 0.5 ? COFFEE : TEA);
        else if (seated().length) change(what < 0.9 ? `người ${n}` : null);
      });
    }
    for (let s = 0; s < 600; s += 10) later(s * 1000, () => void look(c.ctx));
    while (todo.length) {
      todo.sort((a, b) => a.t - b.t);
      const next = todo.shift()!;
      c.pass(Math.max(0, next.t - t));
      t = Math.max(t, next.t);
      next.run();
      await new Promise((done) => setImmediate(done));
    }
    const mine = c.kept().tables[room]?.mine ?? [];
    if (real !== null && own.has(real) && !mine.includes(real)) wrong.push(`${seed}: "${real}" stayed, ${seated().length} people`);
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("cut off from Discord it writes nothing", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  c.guild.shard.status = 5;
  await c.rounds(3);
  expect(c.writes).toEqual([]);
  c.guild.shard.status = 0;
  await c.rounds();
  expect(c.writes).toHaveLength(1);
});

test("a room opened to people who can't read where it was ordered: the line goes; without news the audience is worked out once a minute", async () => {
  const c = cafe();
  c.go("ann", "10");
  c.order("ann", COFFEE, "3");
  await c.rounds();
  expect(c.lines.has("10")).toBe(true);
  let scans = 0;
  const indexed = c.store.indexedChannels.bind(c.store);
  c.store.indexedChannels = () => (scans++, indexed());
  await c.rounds(18);
  expect(scans).toBeGreaterThan(0);
  expect(scans).toBeLessThanOrEqual(4);
  c.guild.channels.cache.get("10").permissionsFor = c.guild.channels.cache.get("9").permissionsFor;
  await c.rounds(8);
  expect(c.lines.has("10")).toBe(false);
  c.order("ann", TEA, "1");
  await c.rounds(8);
  expect(c.lines.get("10")).toStartWith("1 trà sữa,");
});

test("a room that's ignored from now on loses its line", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  c.config.voice.ignoreChannels = ["9"];
  await c.rounds();
  expect(c.lines.has("9")).toBe(false);
});

test("switched off while Discord is having trouble: tried again until the line is gone", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  await c.rounds();
  c.config.roomLine.enabled = false;
  let tries = 0;
  c.hooks.put = () => { if (++tries < 3) throw Object.assign(new Error("503"), { code: 0 }); };
  await c.rounds(14);
  expect([tries, c.lines.has("9"), c.kept().tables]).toEqual([3, false, {}]);
});

test("not allowed: said once with the permission's name, and quiet until the room was empty; other trouble is tried again a minute later", async () => {
  const c = cafe();
  c.go("ben", "9");
  c.order("ben");
  c.hooks.put = () => { throw Object.assign(new Error("Missing Permissions"), { code: 50013 }); };
  await c.rounds(20);
  c.order("ben");
  await c.rounds(20);
  expect(c.log).toEqual(["roomLine: may not write under Balcony: SetVoiceChannelStatus, ManageChannels"]);
  c.go("ben", null);
  c.go("ben", "9");
  c.order("ben");
  let tries = 0;
  c.hooks.put = () => { if (++tries < 3) throw Object.assign(new Error("503"), { code: 0 }); };
  await c.rounds(13);
  expect([tries, c.writes.length]).toEqual([3, 1]);
  c.hooks.put = () => { throw Object.assign(new Error("Unknown Channel"), { code: 10003 }); };
  c.order("ben");
  await c.rounds(7);
  expect(c.log).toHaveLength(3);
});

test("switched off: the bot's lines go, people's stay; also when it was switched off before a start", async () => {
  for (const restart of [false, true]) {
    const c = cafe();
    c.go("ben", "9");
    c.go("ann", "7");
    c.order("ben"); c.pass(1); c.order("ann");
    await c.rounds();
    expect(c.lines.size).toBe(2);
    c.line("7", "leo rank");
    c.config.roomLine.enabled = false;
    if (restart) c.start();
    await c.rounds(4);
    expect([...c.lines]).toEqual([["7", "leo rank"]]);
    expect(c.kept().tables).toEqual({});
    const n = c.asked.length;
    await c.rounds(9);
    expect(c.asked).toHaveLength(n);
    c.config.roomLine.enabled = true;
    c.order("ben", TEA);
    await c.rounds(2);
    expect(c.lines.get("9")).toContain("1 trà sữa");
  }
});

test("odd things kept from before don't stop it, and what's kept doesn't grow", async () => {
  for (const odd of ["{", "null", "[]", '{"tables":{}}']) {
    const c = cafe();
    c.store.set("room.lines", odd);
    c.go("ben", "9");
    c.order("ben");
    await c.rounds();
    expect(c.writes).toHaveLength(1);
    c.guild.channels.cache.delete("9");
    c.go("ben", null);
    c.pass(40 * MINUTE);
    await c.rounds();
    expect(c.kept()).toEqual({ tables: {}, lines: {}, starts: {}, held: {}, old: {}, placed: {} });
  }
});

test("off by default; its settings are checked", () => {
  const read = (line: unknown) => () => parseConfig({ guildId: "100000000000000000", roomLine: line });
  expect(parseConfig({ guildId: "100000000000000000" }).roomLine.enabled).toBe(false);
  for (const bad of [null, { text: "hi" }, { more: "" }, { late: null }, { late: { from: 24 } }, { late: { to: 1.5 } }, { late: { text: 5 } }, { crowd: null }, { crowd: { people: 1 } }, { crowd: { people: 2.5 } }, { crowd: { text: "hi" } }]) expect(read(bad)).toThrow("roomLine");
  expect(read({ text: "{drinks}" })).not.toThrow();
});
