import { expect, test } from "bun:test";
import { parseConfig } from "../bot/config.ts";
import { table, tableFile, weekNumber, weekStart, weekTable } from "../bot/features/table.ts";
import { wrapped } from "../bot/features/wrapped.ts";
import { Store } from "../bot/store.ts";
import { type Box, cloudOf, type Guest, HEIGHT, paint, placeLabels, plainName, ringsOf, seat, seated, WIDTH } from "../bot/table.ts";

const H = 3600;
const WEEK = "2026-12-21";
const guest = (id: string, ...days: [number, number?][]): Guest => ({ id, days: days.map(([h, night = 0]) => ({ seconds: h * H, night: h * H * night })) });
const gap = (s: ReturnType<typeof seat>, a: string, b: string) => Math.hypot(s.now[a]![0] - s.now[b]![0], s.now[a]![1] - s.now[b]![1]);
const off = (b: Box) => b.x < 0 || b.y < 0 || b.x + b.w > WIDTH || b.y + b.h > HEIGHT;
const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("a ring per hour, the last as long as its hour so far, shaded by its own day's nights", () => {
  const g = guest("a", [2, 0], [1.5, 1]);
  const rings = ringsOf(g, seat(WEEK, [g], [], null));
  expect(rings.map((r) => [r.part, r.night])).toEqual([[1, 0], [1, 0], [1, 1], [0.5, 1]]);
  expect(seated([g, guest("b", [0.05]), guest("c", [9])], 12).map((x) => x.id)).toEqual(["c", "a"]); // 3 minutes isn't a sit-down
  expect(seated([g, guest("c", [9])], 1).map((x) => x.id)).toEqual(["c"]);
});

test("the same data gives the same picture, byte for byte", () => {
  const people = [guest("a", [5, 0.5]), guest("b", [3])];
  const pairs = [{ a: "a", b: "b", seconds: 2 * H }];
  const draw = () => {
    const s = seat(WEEK, people, pairs, null);
    return Bun.hash(paint(WEEK, people.flatMap((g) => ringsOf(g, s))));
  };
  expect(draw()).toBe(draw());
});

test("an hour more for one moves nobody's rings, their own older ones included, all week long", () => {
  let people = [guest("a", [5]), guest("b", [3]), guest("c", [2])];
  let pairs = [{ a: "a", b: "b", seconds: 2 * H }];
  let s = seat(WEEK, people, pairs, null);
  for (let n = 0; n < 30; n++) {
    const before = structuredClone(s);
    const [who, ...rest] = [people[n % 3] as Guest, ...people.filter((_, k) => k !== n % 3)];
    people = [{ ...who, days: [...who.days, { seconds: H, night: 0 }] }, ...rest];
    pairs = [{ a: "a", b: "b", seconds: 2 * H }, { a: "b", b: "c", seconds: n * H }];
    s = seat(WEEK, people, pairs, before);
    for (const [id, rings] of Object.entries(before.rings)) expect(s.rings[id]!.slice(0, rings.length)).toEqual(rings);
    for (const id of ["a", "b", "c"]) expect(Math.hypot(s.now[id]![0] - before.now[id]![0], s.now[id]![1] - before.now[id]![1])).toBeLessThan(32);
  }
  expect(Object.values(s.rings).flat()).toHaveLength(40);
  const next = seat("2026-12-28", [guest("a", [1])], [], s); // the next week starts clean
  expect(Object.keys(next.rings)).toEqual(["a"]);
  expect(next.rings.a).toHaveLength(1);
});

test("closer company sits closer, and an hour's visitor isn't inseparable from a regular", () => {
  const people = [guest("reg1", [28]), guest("reg2", [27]), guest("visitor", [1]), guest("loner", [6])];
  const s = seat(WEEK, people, [{ a: "reg1", b: "reg2", seconds: 26 * H }, { a: "reg1", b: "visitor", seconds: H }], null);
  expect(gap(s, "reg1", "reg2")).toBeLessThan(260);
  expect(gap(s, "reg1", "visitor")).toBeGreaterThan(gap(s, "reg1", "reg2") + 80);
});

test("labels never cover each other or the title and never leave the page, for any company", () => {
  for (let n = 1; n <= 12; n++)
    for (let seed = 0; seed < 12; seed++) {
      const people = Array.from({ length: n }, (_, i) => guest(`${seed}-${i}`, [((i * 7 + seed * 3) % 30) + 0.3]));
      const pairs = people.flatMap((a, i) => people.slice(i + 1).map((b, j) => ({ a: a.id, b: b.id, seconds: ((i + j + seed) % 4) * H * 5 })));
      const s = seat(WEEK, people, pairs, null);
      const title = { x: 40, y: 30, w: 560, h: 96 };
      const boxes = placeLabels(people.map((g) => cloudOf(ringsOf(g, s))), people.map((_, i) => ({ w: 150 + (i % 5) * 60, h: 58 })), [title]);
      boxes.forEach((b, i) => {
        expect(off(b)).toBe(false);
        for (const o of [...boxes.slice(i + 1), title]) expect(hit(b, o)).toBe(false);
      });
    }
});

test("names the font can draw: accents kept, fancy letters made plain, the rest dropped or replaced", () => {
  expect(plainName("Trần Đức 🧋")).toBe("Trần Đức");
  expect(plainName("𝓜𝓲𝓷𝓱")).toBe("Minh");
  expect(plainName("ミミ", "mimi_01")).toBe("mimi_01");
  expect(plainName(null, "🧋", undefined)).toBe("?");
  expect(plainName("a".repeat(40))).toHaveLength(16);
});

/** A café on Thursday 24 December 2026, 22:00 in Vietnam. */
function cafe(over: object = {}) {
  const store = new Store(":memory:");
  const log: string[] = [];
  let now = Date.UTC(2026, 11, 24, 15);
  const config = parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", voice: { enabled: true }, table: { enabled: true, title: "Bàn số 1, tuần {week}", ...over } });
  const member = (id: string, globalName: string) => [id, { user: { id, username: id, globalName }, displayName: "đẹp trai 1" }] as const;
  const posts: any[] = [];
  const guild = { members: { cache: new Map([member("ann", "Ánh"), member("ben", "Bảo")]) }, channels: { cache: new Map([["100000000000000001", { isTextBased: () => true, send: async (m: any) => void posts.push(m) }]]) } };
  const ctx: any = { store, config: () => config, now: () => new Date(now), log: (m: string) => log.push(m), guild: () => guild };
  return { ctx, store, log, posts, config, at: (ms: number) => (now = ms) };
}

test("the week starts the day after Wrapped's, and has its ISO number", () => {
  const c = cafe();
  expect(weekStart(c.ctx)).toBe("2026-12-21");
  c.at(Date.UTC(2026, 11, 27, 16, 30)); // Sunday, 23:30: still the same table
  expect(weekStart(c.ctx)).toBe("2026-12-21");
  c.at(Date.UTC(2026, 11, 27, 17, 1)); // Monday
  expect(weekStart(c.ctx)).toBe("2026-12-28");
  expect([weekNumber("2026-12-14"), weekNumber("2026-12-21"), weekNumber("2026-12-28"), weekNumber("2027-01-04")]).toEqual([51, 52, 53, 1]);
});

test("/table: draws in a process of its own, with real names in the words, and reuses the picture for 10 minutes", async () => {
  const c = cafe({ maxPeople: 1 });
  expect(await weekTable(c.ctx)).toBeNull();
  c.store.add("ann", "2026-12-20", { voiceSeconds: 50 * H }); // last week
  c.store.add("ann", "2026-12-22", { voiceSeconds: 2.5 * H });
  c.store.add("ben", "2026-12-23", { voiceSeconds: H });
  c.store.addPair("ann", "ben", "2026-12-23", H);
  const [one, two] = await Promise.all([weekTable(c.ctx), weekTable(c.ctx)]);
  expect(one).toBe(two as NonNullable<typeof two>); // asked for twice at once, drawn once
  const image = one!.image;
  expect([...image.slice(1, 4)]).toEqual([80, 78, 71]);
  expect([new DataView(image.buffer, image.byteOffset).getUint32(16), new DataView(image.buffer, image.byteOffset).getUint32(20)]).toEqual([WIDTH, HEIGHT]);
  expect(one!.text).toContain("<@ann> 2h");
  expect(one!.text).toContain("Also dropped by: <@ben>");
  expect(one!.alt).toContain("tuần 52");
  expect(one!.alt).toContain("Ánh: 2h");
  expect(one!.alt).not.toContain("đẹp trai");
  expect(tableFile(one!).description).toBe(one!.alt);
  c.store.add("ann", "2026-12-24", { voiceSeconds: H });
  c.at(Date.UTC(2026, 11, 24, 15, 9));
  expect(await weekTable(c.ctx)).toBe(one);
  c.at(Date.UTC(2026, 11, 24, 15, 11));
  expect((await weekTable(c.ctx))!.text).toContain("<@ann> 3h");
}, 20_000);

test("Café Wrapped carries the table; when it can't be drawn, the words still go out", async () => {
  const run = async (broken: boolean) => {
    const c = cafe();
    Object.assign(c.config.wrapped, { enabled: true, channelId: "100000000000000001", weekday: 0, hour: 21 });
    c.store.add("ann", "2026-12-26", { voiceSeconds: 3 * H }, "ann");
    c.at(Date.UTC(2026, 11, 27, 14, 5));
    if (broken) c.store.voiceDays = () => { throw new Error("no yarn"); };
    await wrapped.everyMinute!(c.ctx);
    return { post: c.posts[0], log: c.log.join() };
  };
  const fine = await run(false);
  expect(fine.post.files).toHaveLength(1);
  expect(JSON.stringify(fine.post.embeds[0])).toContain("attachment://table.png");
  const plain = await run(true);
  expect(plain.post.files).toEqual([]);
  expect(JSON.stringify(plain.post.embeds[0])).toContain("Café Wrapped");
  expect(plain.log).toContain("no table: no yarn");
}, 20_000);

test("off by default; its settings are checked", () => {
  const base = { guildId: "100000000000000000" };
  expect(table.commands!(parseConfig(base))).toEqual([]);
  expect(() => parseConfig({ ...base, table: { enabled: true, maxPeople: 40 } })).toThrow("table.maxPeople");
});
