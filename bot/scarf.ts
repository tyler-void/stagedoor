// The café scarf: time in voice as knitting. After the real scarves people knit from data (one row
// per train ride, coloured by its delay), drawn under Fair Isle's own rule: two yarns per row.
//
// - A row is 15 minutes with someone in voice, oldest at the top.
// - Every member has a lane and a motif of their own, knitted while they're there. A whole motif is
//   8 rows, two hours: leave earlier and it stays unfinished.
// - The ground yarn says how full the café is; the pattern yarn turns gold after midnight.
// - Stretches with nobody there aren't knitted: a plain row marks a break, a garter ridge a new
//   night, and a band of firs a festive one.
//
// Everything here is plain data in, PNG bytes out: no Discord, no image library.

import { crc32, deflateSync } from "node:zlib";

export const SLOT_MS = 15 * 60_000;
export const LANE = 7;
const MIN_OVERLAP_MS = 5 * 60_000;

/** Seven stitches wide, eight rows tall; the last row is the plain one between repeats. */
export const MOTIFS: { name: string; rows: string[] }[] = [
  { name: "diamond", rows: ["...#...", "..###..", ".##.##.", "##...##", ".##.##.", "..###..", "...#...", "......."] },
  { name: "heart", rows: [".##.##.", "#######", "#######", "#######", ".#####.", "..###..", "...#...", "......."] },
  { name: "star", rows: ["#..#..#", ".#.#.#.", "..###..", "#######", "..###..", ".#.#.#.", "#..#..#", "......."] },
  { name: "fir", rows: ["...#...", "..###..", ".#####.", "..###..", ".#####.", "#######", "...#...", "......."] },
  { name: "cup", rows: ["..#.#..", ".#.#...", "#####..", "#####.#", "#####.#", "######.", ".###...", "......."] },
  { name: "cross", rows: ["##...##", "###.###", ".#####.", "..###..", ".#####.", "###.###", "##...##", "......."] },
  { name: "wave", rows: ["#...#..", "##.###.", ".###.##", "..#...#", "#...#..", "##.###.", ".###.##", "......."] },
  { name: "arrow", rows: ["...#...", "..###..", ".##.##.", "##.#.##", "#.###.#", "..#.#..", ".#...#.", "......."] },
  { name: "window", rows: ["#######", "#..#..#", "#..#..#", "#######", "#..#..#", "#..#..#", "#######", "......."] },
  { name: "cat", rows: ["#.....#", "##...##", "#######", "#.###.#", "#######", "###.###", ".#####.", "......."] },
  { name: "flower", rows: ["..#.#..", ".#####.", "###.###", ".#...#.", "###.###", ".#####.", "..#.#..", "......."] },
  { name: "bolt", rows: ["....##.", "...##..", "..##...", ".#####.", "...##..", "..##...", ".##....", "......."] },
  { name: "ghost", rows: ["..###..", ".#####.", ".#.#.#.", ".#####.", ".#####.", ".#####.", ".#.#.#.", "......."] },
  { name: "ladder", rows: [".#...#.", ".#####.", ".#...#.", ".#####.", ".#...#.", ".#####.", ".#...#.", "......."] },
  { name: "moon", rows: ["..###..", ".###...", "###....", "###....", "###....", ".###..#", "..####.", "......."] },
  { name: "checks", rows: ["##...##", "##...##", "..###..", "..###..", "..###..", "##...##", "##...##", "......."] },
];

export interface Session {
  userId: string;
  start: number;
  end: number;
}

export type Row =
  | { kind: "knit"; at: number; people: number; night: boolean; /** Per lane: the motif row being knitted, or null while they're away. */ lanes: (number | null)[] }
  | { kind: "break" }
  | { kind: "ridge" }
  | { kind: "festive"; line: number };

export interface Pattern {
  /** Lanes left to right; the member who stayed longest is in the middle. */
  lanes: { userId: string; rows: number }[];
  /** Members who didn't fit; they still count towards how full a row is. */
  others: number;
  rows: Row[];
}

const FIRS = ["...#....", "..###...", ".#####..", "...#...."];

/** Puts the longest stays in the middle: 5 3 1 2 4. */
function fromTheMiddle<T>(items: T[]): T[] {
  const out: T[] = [];
  items.forEach((x, i) => (i % 2 ? out.push(x) : out.unshift(x)));
  return out;
}

/**
 * Turns voice sessions into rows. `clock` gives a moment's local hour and its night (a day that
 * starts at noon, so an evening and the small hours after it are one night).
 */
export function knit(sessions: Session[], from: number, to: number, clock: (at: number) => { hour: number; night: string }, options: { maxLanes?: number; festive?: (night: string) => boolean } = {}): Pattern {
  const slots = new Map<number, Set<string>>();
  // Presence per slot is summed first: rejoining twice in a quarter still makes one stay.
  const present = new Map<string, number>();
  for (const s of sessions) {
    const start = Math.max(s.start, from);
    const end = Math.min(s.end, to);
    for (let slot = Math.floor(start / SLOT_MS); slot * SLOT_MS < end; slot++) {
      const ms = Math.min(end, (slot + 1) * SLOT_MS) - Math.max(start, slot * SLOT_MS);
      const key = `${slot} ${s.userId}`;
      present.set(key, (present.get(key) ?? 0) + ms);
    }
  }
  const counts = new Map<string, number>();
  for (const [key, ms] of present) {
    if (ms < MIN_OVERLAP_MS) continue;
    const [slot, userId] = key.split(" ") as [string, string];
    slots.set(Number(slot), (slots.get(Number(slot)) ?? new Set()).add(userId));
    counts.set(userId, (counts.get(userId) ?? 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const shown = ranked.slice(0, options.maxLanes ?? 11);
  const lanes = fromTheMiddle(shown).map(([userId, rows]) => ({ userId, rows }));

  const rows: Row[] = [];
  const phase = new Map<string, number>();
  let last = null as { slot: number; night: string } | null;
  for (const slot of [...slots.keys()].sort((a, b) => a - b)) {
    const here = slots.get(slot) as Set<string>;
    const { hour, night } = clock(slot * SLOT_MS);
    if (night !== last?.night) {
      if (options.festive?.(night)) for (let line = 0; line < FIRS.length; line++) rows.push({ kind: "festive", line });
      else if (last) rows.push({ kind: "ridge" });
    } else if (slot !== last.slot + 1) rows.push({ kind: "break" });
    if (last && slot !== last.slot + 1) phase.clear();
    for (const id of [...phase.keys()]) if (!here.has(id)) phase.delete(id);
    for (const id of here) phase.set(id, ((phase.get(id) ?? -1) + 1) % 8);
    rows.push({ kind: "knit", at: slot * SLOT_MS, people: here.size, night: hour < 5, lanes: lanes.map((l) => phase.get(l.userId) ?? null) });
    last = { slot, night };
  }
  // A festive night starts with its firs, before anyone has sat down.
  const tonight = clock(to).night;
  if (last && tonight !== last.night && options.festive?.(tonight)) for (let line = 0; line < FIRS.length; line++) rows.push({ kind: "festive", line });
  return { lanes, others: ranked.length - shown.length, rows };
}

/** Every member keeps their motif for good: the first free one, starting from a place set by their ID. */
export function assignMotifs(userIds: string[], known: Record<string, number>): Record<string, number> {
  const out = { ...known };
  for (const id of userIds) {
    if (out[id] !== undefined) continue;
    const start = Number(BigInt(id) % BigInt(MOTIFS.length));
    // Only those on this scarf need to differ: a server can have more members than there are motifs.
    const used = new Set(userIds.map((u) => out[u]).filter((m) => m !== undefined));
    let m = start;
    for (let i = 0; i < MOTIFS.length && used.has(m); i++) m = (m + 1) % MOTIFS.length;
    out[id] = m;
  }
  return out;
}

type Rgb = [number, number, number];
/** Ground yarns, from one person alone to a full house. */
const GROUND: Rgb[] = [[38, 52, 84], [32, 92, 104], [44, 116, 78], [176, 88, 40], [168, 40, 48]];
const CREAM: Rgb = [242, 230, 206];
const GOLD: Rgb = [246, 190, 72];
const REST: Rgb = [30, 32, 48];
const RED: Rgb = [178, 34, 44];
const TABLE: Rgb = [17, 17, 27];

export const groundFor = (people: number): Rgb => GROUND[Math.min(Math.max(people, 1), GROUND.length) - 1] as Rgb;

/** How one stitch catches the light: coverage and brightness per pixel, drawn at 4×4 samples. */
function stitchTile(w: number, h: number, purl: boolean): { tall: number; cover: Float32Array; light: Float32Array } {
  const tall = Math.ceil(h * 1.55);
  const cover = new Float32Array(w * tall);
  const light = new Float32Array(w * tall);
  const N = 4;
  for (let y = 0; y < tall; y++)
    for (let x = 0; x < w; x++) {
      let hit = 0;
      let sum = 0;
      for (let k = 0; k < N * N; k++) {
        const u = (x + ((k % N) + 0.5) / N) / w;
        const v = (y + (Math.floor(k / N) + 0.5) / N) / h;
        // A knit stitch is a V of two plump legs; a purl one is a bump lying across the row.
        const side = u < 0.5 ? u : 1 - u;
        const [ax, ay, bx, by, r] = purl ? [0.12, 0.62, 0.5, 0.42, 0.3] : [0.2, 0.22, 0.41, 1.28, 0.215];
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.min(1, Math.max(0, ((side - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
        const d = Math.hypot(side - ax - t * dx, (v - ay - t * dy) * (purl ? 1 : 0.8)) / r;
        if (d > 1) continue;
        hit++;
        const round = Math.sqrt(1 - d * d);
        const twist = 0.07 * Math.sin((v * 2.1 + (u < 0.5 ? side : -side) * 3.2) * Math.PI * 2);
        sum += 0.42 + 0.6 * round + twist - (purl ? 0 : 0.16 * t);
      }
      cover[y * w + x] = hit / (N * N);
      light[y * w + x] = hit ? sum / hit : 0;
    }
  return { tall, cover, light };
}

/** Small, repeatable unevenness, so no two stitches are quite alike. */
const wobble = (a: number, b: number) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export function drawScarf(p: Pattern, motifs: Record<string, number>): Uint8Array {
  const stitches = p.lanes.length * (LANE + 1) + 3;
  const edge: Row = { kind: "ridge" };
  const rows: Row[] = [edge, edge, ...p.rows, edge, edge];
  const w = Math.min(16, Math.max(8, Math.floor(860 / stitches)));
  // A long week gets flatter stitches rather than an endless picture.
  const h = Math.max(5, Math.min(Math.round(w * 0.86), Math.floor(1900 / rows.length)));
  const margin = 26;
  const fringe = 34;
  const width = stitches * w + margin * 2;
  const height = rows.length * h + fringe * 2 + margin * 2;
  const px = new Uint8Array(width * height * 3);
  for (let i = 0; i < px.length; i += 3) px.set(TABLE, i);
  const knitTile = stitchTile(w, h, false);
  const purlTile = stitchTile(w, h, true);
  const blend = (x: number, y: number, c: Rgb, light: number, cover: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height || cover <= 0) return;
    const i = (y * width + x) * 3;
    for (let k = 0; k < 3; k++) px[i + k] = Math.min(255, Math.max(0, (px[i + k] as number) * (1 - cover) + (c[k] as number) * light * cover));
  };

  const top = margin + fringe;
  // The knitted fabric is closed: a dark backing shows between stitches instead of the table.
  const yarnsOf = (row: Row): [Rgb, Rgb] => {
    if (row.kind === "knit") return [groundFor(row.people), row.night ? GOLD : CREAM];
    if (row.kind === "festive") return [RED, CREAM];
    return row.kind === "ridge" ? [CREAM, CREAM] : [REST, REST];
  };
  const inPattern = (row: Row, x: number): boolean => {
    const at = x - 2;
    if (row.kind === "festive") return FIRS[row.line]?.[((at % 8) + 8) % 8] === "#";
    if (row.kind !== "knit" || at < 0) return false;
    const lane = Math.floor(at / (LANE + 1));
    const line = row.lanes[lane];
    const owner = p.lanes[lane];
    if (line === null || line === undefined || !owner) return false;
    return MOTIFS[motifs[owner.userId] ?? 0]?.rows[line]?.[at % (LANE + 1)] === "#";
  };

  for (const [y0, dir] of [[top, -1], [top + rows.length * h, 1]] as const)
    for (let x = 0; x < stitches; x += 2) {
      const cx = margin + (x + 0.5) * w + w / 2;
      const long = fringe - 4 - wobble(x, dir) * 9;
      const lean = (wobble(x, dir + 5) - 0.5) * 7;
      const thick = w * 0.34;
      for (let s = 0; s < long; s++)
        for (let o = -Math.ceil(thick); o <= Math.ceil(thick); o++) {
          const off = o / thick;
          const sway = lean * (s / long) ** 2;
          blend(Math.round(cx + o + sway), Math.round(y0 + dir * s), CREAM, 0.4 + 0.5 * Math.sqrt(Math.max(0, 1 - off * off)) + 0.08 * Math.sin(s * 0.9 + o), Math.min(1, Math.max(0, (1.1 - Math.abs(off)) * 3)));
        }
    }

  rows.forEach((row, r) => {
    const [ground] = yarnsOf(row);
    for (let y = 0; y < h; y++) for (let x = 0; x < stitches * w; x++) blend(margin + x, top + r * h + y, ground, 0.3, 1);
  });
  rows.forEach((row, r) => {
    const [ground, contrast] = yarnsOf(row);
    const tile = row.kind === "ridge" ? purlTile : knitTile;
    for (let x = 0; x < stitches; x++) {
      const yarn = inPattern(row, x) ? contrast : ground;
      const tone = 0.94 + wobble(x, r) * 0.12;
      for (let y = 0; y < tile.tall; y++)
        for (let i = 0; i < w; i++) {
          const k = y * w + i;
          blend(margin + x * w + i, top + r * h + y, yarn, (tile.light[k] as number) * tone, tile.cover[k] as number);
        }
    }
  });
  return png(width, height, px);
}

/** An 8-bit RGB PNG. */
export function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    out.set(body, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", new Uint8Array())]);
}
