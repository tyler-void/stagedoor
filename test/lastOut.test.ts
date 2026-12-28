import { expect, spyOn, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { drawTable } from "../bot/drawTable.ts";
import { lastOut, lastOutFeature } from "../bot/features/lastOut.ts";
import { tab } from "../bot/features/tab.ts";
import { weekTable } from "../bot/features/table.ts";
import { type Box, cloudOf, HEIGHT, placeLabels, placeSlip, ringsOf, seat, WIDTH } from "../bot/table.ts";
import { server } from "./fakeServer.ts";

const MINUTE = 60_000;
const WEEK = "2026-12-21"; // a Monday
/** A moment in Vietnam, in the week's December. */
const at = (day: number, time: string) => Date.parse(`2026-12-${String(day).padStart(2, "0")}T${time}:00+07:00`);

function cafe() {
  const s = server({ rooms: true });
  const words = { enabled: true, title: "VÉ GIỮ XE", note: "{name} · về cuối" };
  const config = parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", voice: { enabled: true }, table: { enabled: true, lastOut: words }, wrapped: { enabled: true, channelId: "100000000000000001" } });
  config.wrapped.channelId = "1";
  let clock = at(22, "20:00");
  let heard: (before: any, now: any) => void = () => {};
  const start = () => lastOutFeature.attach!(s.ctx);
  Object.assign(s.ctx, { config: () => config, now: () => new Date(clock), client: { on: (_: string, f: any) => void (heard = f) } });
  start();
  const seats = s.guild.voiceStates.cache;
  /** Someone goes from where they sit to `to` (null: home), as discord.js tells it. */
  const go = async (when: number, id: string, to: string | null, guild = config.guildId) => {
    clock = when;
    const from = seats.get(id)?.channelId ?? null;
    if (to) seats.set(id, { id, channelId: to });
    else seats.delete(id);
    heard({ channelId: from }, { id, channelId: to, guild: { id: guild } });
    await Bun.sleep(1);
  };
  /** Voice counted for them until then: they had company. */
  const company = (id: string, until: number, from = until) => {
    for (let t = from; t <= until; t += 2 * MINUTE) s.store.extendSession(id, t);
  };
  /** Two people sit down in a room and leave it one after the other, the second at `when`. */
  const evening = async (first: string, last: string, when: number, room = "9") => {
    await go(when - 60 * MINUTE, first, room);
    await go(when - 60 * MINUTE, last, room);
    for (const id of [first, last]) company(id, when - MINUTE);
    await go(when - MINUTE, first, null);
    await go(when, last, null);
  };
  /** The minutes go by; nobody moves. */
  const minutes = async (from: number, to: number) => {
    for (clock = from; clock <= to; clock += MINUTE) await lastOutFeature.everyMinute!(s.ctx);
  };
  return { ...s, config, go, minutes, company, evening, start, ticket: () => lastOut(s.ctx, WEEK), set: (t: number) => (clock = t) };
}

test("the latest hour of the week's nights wins, counted from the evening: 04:12 beats 23:50, in either order", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(22, "23:50"));
  expect(c.ticket()).toEqual({ id: "ben", time: "23:50" });
  await c.evening("ben", "ann", at(24, "04:12"));
  expect(c.ticket()).toEqual({ id: "ann", time: "04:12" });
  await c.evening("ann", "ben", at(25, "23:59"));
  expect(c.ticket()).toEqual({ id: "ann", time: "04:12" });
  await c.evening("ann", "ben", at(27, "00:30"));
  expect(c.ticket()).toEqual({ id: "ann", time: "04:12" });
});

test("only between 23:00 and 08:00, and only of this week", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(22, "22:59"));
  await c.evening("ann", "ben", at(24, "08:00"));
  expect(c.ticket()).toBeNull();
  await c.evening("ann", "ben", at(21, "00:30")); // the night from Sunday to Monday
  expect(c.ticket()).toEqual({ id: "ben", time: "00:30" });
  await c.evening("ann", "ben", at(20, "23:40"));
  expect(lastOut(c.ctx, "2026-12-28")).toBeNull();
  await c.evening("ben", "ann", at(25, "07:59"));
  expect(c.ticket()).toEqual({ id: "ann", time: "07:59" });
});

test("everybody has to be gone from every room all see; the AFK room, the lobby, ignored and hidden ones and bots don't keep it open", async () => {
  const c = cafe();
  await c.go(at(22, "20:00"), "ann", "7"); // still sits in the other room
  await c.go(at(22, "20:00"), "ben", "9");
  c.company("ben", at(23, "01:00"));
  await c.go(at(23, "01:01"), "ben", null);
  expect(c.ticket()).toBeNull();
  for (const how of [() => (c.guild.afkChannelId = "7"), () => (c.config.voiceRooms.lobbyChannelId = "7"), () => (c.config.voice.ignoreChannels = ["7"])]) {
    how();
    c.store.set("table.lastOut", "{}");
    await c.go(at(23, "00:30"), "ben", "9");
    await c.go(at(23, "01:02"), "ben", null);
    expect(c.ticket()).toEqual({ id: "ben", time: "01:02" });
    c.guild.afkChannelId = null;
    c.config.voiceRooms.lobbyChannelId = "";
    c.config.voice.ignoreChannels = [];
  }
  c.store.set("table.lastOut", "{}");
  await c.go(at(23, "01:03"), "ann", "10"); // a room not everyone sees
  await c.go(at(23, "01:03"), "bot", "9");
  await c.go(at(23, "01:03"), "ben", "9");
  await c.go(at(23, "01:04"), "ben", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "01:04" });
  c.store.set("table.lastOut", "{}");
  await c.go(at(23, "01:05"), "bot", null);
  c.company("ann", at(23, "01:05"));
  await c.go(at(23, "01:06"), "ann", null); // leaving the hidden room says nothing
  expect(c.ticket()).toBeNull();
});

test("walking to another open room or the lobby isn't going home; being put in the AFK room is, and so is a hidden room, as everyone saw it; other servers and an unknown member list say nothing", async () => {
  const c = cafe();
  c.guild.afkChannelId = "7";
  c.company("ben", at(23, "02:00"));
  await c.go(at(23, "02:00"), "ben", "9");
  c.guild.afkChannelId = null;
  await c.go(at(23, "02:01"), "ben", "7");
  expect(c.ticket()).toBeNull();
  c.config.voiceRooms = { ...c.config.voiceRooms, lobbyChannelId: "9" };
  await c.go(at(23, "02:01"), "ben", "9");
  expect(c.ticket()).toBeNull();
  c.config.voiceRooms = { ...c.config.voiceRooms, lobbyChannelId: "" };
  await c.go(at(23, "02:02"), "ben", "10");
  expect(c.ticket()).toEqual({ id: "ben", time: "02:02" });
  await c.go(at(23, "02:30"), "ben", null); // leaving the hidden room says nothing
  expect(c.ticket()).toEqual({ id: "ben", time: "02:02" });
  c.store.set("table.lastOut", "{}");
  c.guild.afkChannelId = "7";
  await c.go(at(23, "02:02"), "ben", "9");
  await c.go(at(23, "02:03"), "ben", null, "elsewhere");
  expect(c.ticket()).toBeNull();
  await c.go(at(23, "02:04"), "ben", "9");
  await c.go(at(23, "02:05"), "ben", "7");
  expect(c.ticket()).toEqual({ id: "ben", time: "02:05" });
  c.store.set("table.lastOut", "{}");
  c.guild.memberCount = 9;
  c.guild.members.fetch = async () => { throw new Error("timed out"); };
  await c.go(at(23, "02:06"), "ben", "9");
  await c.go(at(23, "02:07"), "ben", null);
  expect(c.ticket()).toBeNull();
});

test("who fell asleep alone isn't the last guest, and neither is who left before the others came back", async () => {
  const c = cafe();
  await c.go(at(23, "00:00"), "ben", "9");
  c.company("ben", at(23, "03:00"));
  await c.go(at(23, "03:31"), "ben", null);
  expect(c.ticket()).toBeNull();
  await c.go(at(23, "03:31"), "ben", "9");
  c.set(at(23, "03:29"));
  await c.go(at(23, "03:29"), "ben", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "03:29" });
  // Dropping by alone afterwards changes nothing, whatever company others have elsewhere.
  c.company("bot", at(23, "04:05"), at(23, "03:40"));
  await c.go(at(23, "04:00"), "ann", "9");
  await c.go(at(23, "04:10"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "03:29" });
  // Sitting apart isn't company, nor is a bot, nor who sits in a hidden room.
  await c.go(at(23, "04:20"), "ann", "9");
  await c.go(at(23, "04:20"), "ben", "7");
  await c.go(at(23, "04:20"), "bot", "9");
  await c.minutes(at(23, "04:20"), at(23, "04:25"));
  await c.go(at(23, "04:26"), "ben", null);
  await c.go(at(23, "04:27"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "03:29" });
  // Together again, even if it ends after the night: nobody was last.
  await c.go(at(23, "05:00"), "ann", "9");
  await c.go(at(23, "05:00"), "ben", "9");
  await c.minutes(at(23, "05:01"), at(23, "05:02"));
  expect(c.ticket()).toBeNull();
  await c.go(at(23, "09:01"), "ann", null);
  await c.go(at(23, "09:01"), "ben", null);
  expect(c.ticket()).toBeNull();
});

test("meeting again the next afternoon doesn't take the night's ticket away; the next evening has its own", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(23, "04:12"));
  for (const [from, to] of [["07:59", "07:59"], ["08:00", "08:30"], ["14:00", "15:00"]] as const) {
    const early = from === "07:59";
    for (const id of ["ann", "ben"]) await c.go(at(23, from), id, "9");
    c.company("ann", at(23, to), at(23, from));
    if (early) c.store.set("spare", c.store.get("table.lastOut")!);
    await c.minutes(at(23, from), at(23, to));
    expect(c.ticket()).toEqual(early ? null : { id: "ben", time: "04:12" });
    if (early) c.store.set("table.lastOut", c.store.get("spare")!);
    c.guild.voiceStates.cache.clear();
  }
  await c.go(at(23, "15:00"), "ann", "9");
  await c.go(at(23, "15:01"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "04:12" });
  await c.go(at(23, "18:30"), "ann", "9");
  c.company("ann", at(23, "19:30"), at(23, "18:30"));
  await c.go(at(23, "19:31"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "04:12" });
  await c.evening("ann", "ben", at(27, "23:10")); // the first night is kept all week
  expect(c.ticket()).toEqual({ id: "ben", time: "04:12" });
});

test("company in a hidden room changes nothing, whenever it comes to light", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(22, "23:10"));
  for (const id of ["ann", "ben"]) await c.go(at(24, "01:00"), id, "9");
  for (const id of ["ann", "ben"]) c.company(id, at(24, "02:00"), at(24, "01:00"));
  await c.go(at(24, "02:01"), "ann", "10");
  await c.go(at(24, "02:02"), "ben", "10"); // both go on in a hidden room
  await c.minutes(at(24, "02:03"), at(24, "03:00"));
  for (const id of ["ann", "ben"]) c.company(id, at(24, "03:00"), at(24, "02:02"));
  for (const id of ["ann", "ben"]) await c.go(at(24, "03:01"), id, null);
  expect(c.ticket()).toEqual({ id: "ben", time: "02:02" });
  await c.go(at(24, "05:00"), "ann", "9"); // drops by alone
  await c.go(at(24, "05:05"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ben", time: "02:02" });
  await c.evening("ann", "ben", at(24, "15:01"));
  expect(c.ticket()).toEqual({ id: "ben", time: "02:02" });
});

test("a room that's deleted the moment it empties still counts", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(22, "23:10")); // the member list is here now
  c.company("ben", at(23, "02:00"));
  await c.go(at(23, "02:00"), "ben", "9");
  const gone = c.go(at(23, "02:01"), "ben", null);
  c.guild.channels.cache.delete("9");
  await gone;
  expect(c.ticket()).toEqual({ id: "ben", time: "02:01" });
});

test("a broken note costs a ticket at most", async () => {
  const c = cafe();
  for (const odd of ["{", "null", "[]", '{"2026-12-22":null}', '{"2026-12-22":{"id":5,"at":1}}', '{"2026-12-22":{"id":"ben","at":"x"}}', '{"2026-12-22":{"id":"ben","at":1e300}}']) {
    c.store.set("table.lastOut", odd);
    expect(c.ticket()).toBeNull();
    await c.evening("ann", "ben", at(22, "23:50"));
    expect(c.ticket()).toEqual({ id: "ben", time: "23:50" });
  }
});

test("a restart in between: what was noted is kept, and the evening goes on", async () => {
  const c = cafe();
  await c.evening("ann", "ben", at(22, "23:50"));
  await c.go(at(23, "00:10"), "ann", "9");
  c.company("ann", at(23, "01:00"));
  c.start(); // a new listener, the same store
  expect(c.ticket()).toEqual({ id: "ben", time: "23:50" });
  await c.go(at(23, "01:01"), "ann", null);
  expect(c.ticket()).toEqual({ id: "ann", time: "01:01" });
});

test("only on Wrapped's table: in the picture and in its description; not for who has no cup there or wants to be left alone", async () => {
  const c = cafe();
  c.store.add("ann", "2026-12-22", { voiceSeconds: 3 * 3600 });
  await c.evening("ann", "ben", at(23, "04:12"));
  const jobs: any[] = [];
  const spawn = spyOn(Bun, "spawn").mockImplementation(((_: unknown, o: { stdin: Blob }) => {
    jobs.push(o.stdin.json());
    return { stdout: new Blob(["png"]).stream(), stderr: new Blob([""]).stream(), exited: Promise.resolve(0) };
  }) as any);
  try {
    const finished = async () => ({ alt: (await weekTable(c.ctx, { finished: true }))!.alt, ticket: (await jobs.at(-1)).ticket });
    expect((await finished()).ticket).toBeUndefined(); // ben has no cup
    c.store.add("ben", "2026-12-23", { voiceSeconds: 2 * 3600 });
    const done = await finished();
    expect(done.ticket).toEqual({ who: 1, title: "VÉ GIỮ XE", time: "04:12", note: "ben · về cuối" });
    expect(done.alt).toContain("VÉ GIỮ XE, 04:12, ben · về cuối");
    const during = await weekTable(c.ctx);
    expect([(await jobs.at(-1)).ticket, during!.alt.includes("04:12")]).toEqual([undefined, false]);
    await finished();
    expect((await weekTable(c.ctx))!.alt).not.toContain("04:12"); // nor in the one kept for ten minutes
    await tab.button!.run(c.ctx, { user: { id: "ben" }, reply: async () => {} } as any, "quiet");
    expect((await finished()).ticket).toBeUndefined();
    await tab.button!.run(c.ctx, { user: { id: "ben" }, reply: async () => {} } as any, "quiet");
    expect((await finished()).ticket).toBeDefined();
    c.config.table.lastOut.enabled = false;
    expect((await finished()).ticket).toBeUndefined();
  } finally {
    spawn.mockRestore();
  }
});

test("/table and Wrapped at the same moment: one drawing after the other, each its own picture", async () => {
  const c = cafe();
  for (const id of ["ann", "ben"]) c.store.add(id, "2026-12-22", { voiceSeconds: 3 * 3600 });
  await c.evening("ann", "ben", at(23, "04:12"));
  let running = 0;
  let most = 0;
  const spawn = spyOn(Bun, "spawn").mockImplementation((() => {
    most = Math.max(most, ++running);
    return { stdout: new Blob(["png"]).stream(), stderr: new Blob([""]).stream(), exited: Bun.sleep(5).then(() => (running--, 0)) };
  }) as any);
  try {
    c.set(at(26, "12:00"));
    const [plain, last] = await Promise.all([weekTable(c.ctx), weekTable(c.ctx, { finished: true })]);
    expect([most, plain!.alt.includes("04:12"), last!.alt.includes("04:12")]).toEqual([1, false, true]);
    // One that fails doesn't hold up the next.
    spawn.mockImplementationOnce((() => { throw new Error("no paper"); }) as any);
    await expect(weekTable(c.ctx, { finished: true })).rejects.toThrow("no paper");
    expect(await weekTable(c.ctx, { finished: true })).not.toBeNull();
  } finally {
    spawn.mockRestore();
  }
});

test("the slip lies by its owner's rings, on the page, never on a name or the title, on any table", () => {
  let far = 0;
  for (let n = 0; n < 40; n++) {
    const roll = (k: number) => Math.abs(Math.sin(n * 12.9 + k * 78.2) * 43758.5) % 1;
    const guests = Array.from({ length: 2 + (n % 11) }, (_, k) => ({ id: `g${n}-${k}`, days: [{ seconds: Math.round((0.3 + roll(k) * 14) * 3600), night: 0 }] }));
    const seats = seat(WEEK, guests, guests.slice(1).map((g, k) => ({ a: guests[k]!.id, b: g.id, seconds: Math.round(roll(k + 50) * 9000) })), null);
    const clouds = guests.map((g) => cloudOf(ringsOf(g, seats)));
    const title: Box = { x: 40, y: 30, w: 600, h: 96 };
    const taken = [...placeLabels(clouds, clouds.map(() => ({ w: 300, h: 58 })), [title]), title];
    const who = n % clouds.length;
    const size = { w: 260, h: 185 };
    const p = placeSlip(clouds, who, size, taken)!;
    const box = { x: p.x - size.w / 2, y: p.y - size.h / 2, ...size };
    expect(box.x >= 0 && box.y >= 0 && box.x + box.w <= WIDTH && box.y + box.h <= HEIGHT).toBe(true);
    for (const b of taken) expect(box.x < b.x + b.w && b.x < box.x + box.w && box.y < b.y + b.h && b.y < box.y + box.h).toBe(false);
    const own = clouds[who]!;
    far = Math.max(far, Math.hypot(Math.max(own.x - box.x - box.w, box.x - own.x - own.w, 0), Math.max(own.y - box.y - box.h, box.y - own.y - own.h, 0)));
  }
  expect(far).toBeLessThan(100);
  expect(placeSlip([{ x: 700, y: 400, w: 200, h: 200 }], 0, { w: 260, h: 185 }, [{ x: 0, y: 0, w: WIDTH, h: HEIGHT }])).toBeNull();
});

test("the ticket is really drawn, long words and all, and only when there is one", async () => {
  const ring = { x: 800, y: 500, r: 80, part: 1, night: 0, seed: 1, drink: 0 };
  const job = { week: WEEK, title: "T", guests: [{ name: "ben", hours: "1h", rings: [ring] }] };
  const [without, short, long] = [await drawTable(job), await drawTable({ ...job, ticket: { who: 0, title: "VÉ GIỮ XE", time: "04:12", note: "ben · về cuối" } }), await drawTable({ ...job, ticket: { who: 0, title: "VÉ <GIỮ> XE & ".repeat(9), time: "04:12", note: "W".repeat(200) } })];
  expect(new Set([without, short, long].map((p) => Bun.hash(p))).size).toBe(3);
}, 20_000);

test("off by default, and its words are checked", () => {
  const read = (table: object) => parseConfig({ guildId: "100000000000000000", table });
  expect(read({ enabled: true }).table.lastOut.enabled).toBe(false);
  for (const bad of [null, { title: "" }, { note: 5 }, { title: "x".repeat(61) }, { note: "a\u0007" }]) expect(() => read({ enabled: true, lastOut: bad })).toThrow("table.lastOut");
});
