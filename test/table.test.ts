import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseConfig } from "../bot/config.ts";
import { table, tableFile, weekNumber, weekStart, weekTable } from "../bot/features/table.ts";
import { wrapped } from "../bot/features/wrapped.ts";
import { Store } from "../bot/store.ts";
import { type Box, cloudOf, DRAWABLE, DRINKS, type Guest, HEIGHT, paint, placeLabels, plainName, ringsOf, seat, seated, WIDTH } from "../bot/table.ts";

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

test("closer company sits closer, among people with as many hours", () => {
  for (let n = 0; n < 10; n++) {
    const people = ["a", "b", "c", "d"].map((x) => guest(`${x}${n}`, [6]));
    const s = seat(WEEK, people, [{ a: `a${n}`, b: `b${n}`, seconds: 6 * H }, { a: `a${n}`, b: `c${n}`, seconds: 600 }], null);
    expect(gap(s, `a${n}`, `b${n}`)).toBeLessThan(gap(s, `a${n}`, `d${n}`));
  }
});

test("one can tell whose rings are whose: big piles of inseparable people don't land on each other", () => {
  for (let n = 0; n < 20; n++) {
    const [a, b] = [guest(`a${n}`, [23]), guest(`b${n}`, [21])];
    const people = [a, b, ...[6, 6, 5, 2, 2, 1, 1].map((h, i) => guest(`${n}-${i}`, [h]))];
    const s = seat(WEEK, people, [{ a: a.id, b: b.id, seconds: 20 * H }, ...people.slice(2, 5).map((p) => ({ a: a.id, b: p.id, seconds: 4 * H }))], null);
    const far = (r: { x: number; y: number }, id: string) => Math.hypot(r.x - s.now[id]![0], r.y - s.now[id]![1]);
    const strays = [...ringsOf(a, s).filter((r) => far(r, b.id) < far(r, a.id)), ...ringsOf(b, s).filter((r) => far(r, a.id) < far(r, b.id))];
    expect(strays.length).toBeLessThanOrEqual(2);
    expect(s.drinks[a.id]).not.toBe(s.drinks[b.id]!);
  }
});

test("everyone keeps their drink all week, eight people have eight colours, and a name tag can be read", () => {
  const people = Array.from({ length: 12 }, (_, i) => guest(`p${i}`, [12 - i]));
  const first = seat(WEEK, people.slice(0, 8), [], null);
  expect(new Set(Object.values(first.drinks)).size).toBe(8);
  const later = seat(WEEK, people, [], first);
  for (const [id, drink] of Object.entries(first.drinks)) expect(later.drinks[id]).toBe(drink);
  expect(Math.max(...DRINKS.map((_, n) => Object.values(later.drinks).filter((d) => d === n).length))).toBe(2);
  expect(ringsOf(people[3]!, later).every((r) => r.drink === later.drinks.p3)).toBe(true);
  const light = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  for (const d of DRINKS) expect((light("#f7efdf") + 0.05) / (light(d.ink) + 0.05)).toBeGreaterThan(4.5);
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
  // Ornaments go; a name that would lose letters gives way to the username; stacked accents don't climb over the hours.
  expect(plainName("『TEAM』Khoa", "khoa")).toBe("TEAM Khoa");
  expect(plainName("꧁Minh꧂", "m")).toBe("Minh");
  expect(plainName("ᴍɪɴʜ ᴀɴʜ", "minh_01")).toBe("minh_01");
  expect(plainName("Иван I", "ivan")).toBe("ivan");
  expect(plainName("Tú สวัสดี", "tu.99")).toBe("tu.99");
  expect(plainName("٣٤٥ Ali", null)).toBe("Ali"); // nothing better to fall back on
  expect(plainName("K\u0335\u0321\u0322\u0334\u035dhoa")).toBe("Khoa");
  expect(plainName("Đặng Thị Mỹ Ưu".normalize("NFD"))).toBe("Đặng Thị Mỹ Ưu");
});

test("every letter a name may keep is in the font", () => {
  const font = readFileSync(new URL("../bot/fonts/PlaypenSans-SemiBold.ttf", import.meta.url));
  const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + i * 16);
  const cmap = font.readUInt32BE(tables.find((t) => font.toString("latin1", t, t + 4) === "cmap")! + 8);
  const has = new Set<number>();
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (font.readUInt16BE(at) !== 4) continue;
    const n = font.readUInt16BE(at + 6) / 2;
    for (let s = 0; s < n; s++) {
      const [end, start, delta, range] = [14, 16 + 2 * n, 16 + 4 * n, 16 + 6 * n].map((o) => font.readUInt16BE(at + o + 2 * s)) as [number, number, number, number];
      for (let c = start; c <= end && c < 0xffff; c++) {
        const glyph = range === 0 ? (c + delta) & 0xffff : font.readUInt16BE(at + 16 + 6 * n + 2 * s + range + 2 * (c - start));
        if (glyph !== 0) has.add(c);
      }
    }
  }
  const missing = Array.from({ length: 0xffff }, (_, c) => c).filter((c) => (c < 0xd800 || c > 0xdfff) && DRAWABLE.test(String.fromCharCode(c)) && !has.has(c));
  expect(missing.map((c) => String.fromCharCode(c))).toEqual([]);
});

test("the rings are really on the paper: darker where they are, darker still after midnight", () => {
  const light = (g: Guest | null) => {
    const px = paint(WEEK, g ? ringsOf(g, seat(WEEK, [g], [], null)) : []);
    return px.reduce((sum, v) => sum + v, 0) / px.length;
  };
  const [clean, day, night] = [light(null), light(guest("a", [12])), light(guest("a", [12, 1]))];
  expect(day).toBeLessThan(clean - 0.5);
  expect(night).toBeLessThan(day - 0.1);
});

/** A café on Thursday 24 December 2026, 22:00 in Vietnam. */
function cafe(over: object = {}) {
  const store = new Store(":memory:");
  const log: string[] = [];
  let now = Date.UTC(2026, 11, 24, 15);
  const config = structuredClone(parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh", voice: { enabled: true }, table: { enabled: true, title: "Bàn số 1, tuần {week}", ...over } }));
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
  c.config.wrapped.weekday = 3; // Wrapped on Wednesdays: the week starts on Thursday
  c.at(Date.UTC(2026, 11, 24, 15));
  expect(weekStart(c.ctx)).toBe("2026-12-24");
  c.at(Date.UTC(2026, 11, 23, 15));
  expect(weekStart(c.ctx)).toBe("2026-12-17");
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

test("seats are remembered, moved along on the hour, and set anew when what was kept makes no sense", async () => {
  const c = cafe();
  c.store.add("ann", "2026-12-22", { voiceSeconds: 2 * H });
  await table.everyMinute!(c.ctx); // 22:00
  const kept = JSON.parse(c.store.get("table.seats")!);
  expect(kept.week).toBe("2026-12-21");
  expect(kept.rings.ann).toHaveLength(2);
  c.store.add("ann", "2026-12-24", { voiceSeconds: H });
  c.at(Date.UTC(2026, 11, 24, 15, 30));
  await table.everyMinute!(c.ctx);
  expect(JSON.parse(c.store.get("table.seats")!).rings.ann).toHaveLength(2); // not on the hour
  c.at(Date.UTC(2026, 11, 24, 16));
  await table.everyMinute!(c.ctx);
  const later = JSON.parse(c.store.get("table.seats")!);
  expect(later.rings.ann.slice(0, 2)).toEqual(kept.rings.ann);
  expect(later.rings.ann).toHaveLength(3);
  for (const odd of ["{", '{"week":"2026-12-21"}', '{"week":"2026-12-21","now":{"ann":"x"},"rings":{}}', '{"week":"2026-12-21","now":{},"rings":{"ann":[[null,1]]}}', JSON.stringify({ ...later, drinks: undefined }), JSON.stringify({ ...later, drinks: { ann: 99 } })]) {
    c.store.set("table.seats", odd);
    await table.everyMinute!(c.ctx);
    const now = JSON.parse(c.store.get("table.seats")!);
    expect(now.rings.ann.flat().every(Number.isFinite)).toBe(true);
    expect(now.now.ann.every(Number.isFinite)).toBe(true);
    expect(now.drinks.ann).toBeLessThan(DRINKS.length);
  }
});

test("drawing gets none of the bot's environment, and the words fit however many came", async () => {
  const c = cafe();
  for (let n = 0; n < 60; n++) c.store.add(`1000000000000000${String(n).padStart(3, "0")}`, "2026-12-22", { voiceSeconds: (2 + n / 60) * H });
  const spawn = spyOn(Bun, "spawn");
  try {
    const t = await weekTable(c.ctx, { finished: true });
    const options = spawn.mock.calls[0]![1] as { env: unknown; timeout: number };
    expect(options.env).toEqual({}); // not toMatchObject: an empty object there matches any environment
    expect(options.timeout).toBe(30_000);
    expect(t!.text.length).toBeLessThanOrEqual(1024);
    expect(t!.text).toContain("and 36 more");
  } finally {
    spawn.mockRestore();
  }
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
