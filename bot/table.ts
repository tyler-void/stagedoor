// The café table: one shared table a week, and everyone leaves coffee rings on it.
//
// - A ring is an hour in voice; the last one is only as long as that hour is so far. A person's cup
//   has its own size.
// - Everyone drinks something of their own, and its stain has that colour, as their name tag does:
//   coffee, butterfly pea tea, matcha and so on. Neighbours get colours that are far apart.
// - Cups stand closer the more time two people spent in voice together.
// - A ring is darker the more of that day's voice was after midnight.
//
// A ring gets its place when it's first made and keeps it (Seats, kept in the store): seats shift a
// little as the week goes on, so a cup wanders, but nothing already on the table ever moves.
//
// Stains are drawn as pigment: each adds to a layer of its drink, and the paper shows through it the
// less, the thicker it is, so overlaps darken by themselves. The dark edge imitates the look of the
// coffee-ring effect (Deegan et al., Nature 389, 827, 1997); the flow behind it isn't modelled.
//
// Everything here is plain data in, pixels out: no Discord, no clock, no Math.random.

export const WIDTH = 1600;
export const HEIGHT = 1000;
const HOUR = 3600;
/** Less than this isn't a sit-down. */
const MIN_SECONDS = 5 * 60;

export interface Guest {
  id: string;
  /** Voice per day of the week so far, oldest first. */
  days: { seconds: number; night: number }[];
}
export interface Pair {
  a: string;
  b: string;
  seconds: number;
}
/** Where everyone's cup stands now, and where each of their rings was left. */
export interface Seats {
  week: string;
  now: Record<string, [number, number]>;
  rings: Record<string, [number, number][]>;
  /** What everyone drinks this week: a place in DRINKS. */
  drinks: Record<string, number>;
}
export interface Ring {
  x: number;
  y: number;
  /** The cup's radius. */
  r: number;
  /** How much of its hour has passed, 0 to 1. */
  part: number;
  /** Share of that day's voice after midnight, 0 to 1. */
  night: number;
  seed: number;
  /** A place in DRINKS. */
  drink: number;
}

/** How much red, green and blue a layer of each drink takes away, and its colour as ink on a name tag. */
export const DRINKS = [
  { name: "coffee", takes: [0.32, 0.6, 0.98], ink: "#6b3a1c" },
  { name: "butterfly pea tea", takes: [0.86, 0.6, 0.3], ink: "#2b4f82" },
  { name: "matcha", takes: [0.66, 0.4, 0.95], ink: "#4a6426" },
  { name: "hibiscus tea", takes: [0.3, 0.88, 0.66], ink: "#96304a" },
  { name: "orange juice", takes: [0.12, 0.47, 1.1], ink: "#a05404" },
  { name: "taro milk tea", takes: [0.56, 0.82, 0.38], ink: "#69437f" },
  { name: "bamboo charcoal", takes: [0.74, 0.72, 0.68], ink: "#403c3a" },
  { name: "mint tea", takes: [0.9, 0.42, 0.55], ink: "#1f675c" },
] as const;

// ---------- seeded chance: the same week, person and hour always give the same stain ----------

export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return h >>> 0;
}
/** A number in [0, 1) for each step of a seed. */
export function dice(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- who sits where ----------

const seconds = (g: Guest) => g.days.reduce((sum, d) => sum + d.seconds, 0);
/** A cup of their own size, the same every week. */
export const cupOf = (id: string) => 62 + (hash(`cup ${id}`) % 31);
const AREA = { left: 215, right: WIDTH - 215, top: 285, bottom: HEIGHT - 265 };
const keepIn = (p: [number, number]): [number, number] => [Math.min(AREA.right, Math.max(AREA.left, p[0])), Math.min(AREA.bottom, Math.max(AREA.top, p[1]))];

/** How far from the seat a ring may land, when this many are there already. */
const spread = (left: number) => (left === 0 ? 8 : 24 + 9 * Math.sqrt(left));
/** How far someone's pile reaches from their seat. */
const pile = (g: Guest) => cupOf(g.id) + spread(Math.ceil(seconds(g) / HOUR) - 1);

/**
 * How far apart two cups want to stand: the piles just run into each other when neither was there
 * without the other, and stand clear of each other when they never met. An hour's visitor isn't
 * inseparable from a regular just because the regular is always in.
 */
const wanted = (a: Guest, b: Guest, together: number) => (pile(a) + pile(b)) * (1.1 - 0.3 * shareOf(a, b, together));
const shareOf = (a: Guest, b: Guest, together: number) => Math.min(1, together / Math.max(1, Math.sqrt(seconds(a) * seconds(b))));

/** What a newcomer drinks: of the least poured, the colour furthest from what stands near them. */
function pour(at: [number, number], others: { at: [number, number]; drink: number }[]): number {
  const poured = DRINKS.map((_, n) => others.filter((o) => o.drink === n).length);
  const least = Math.min(...poured);
  const unlike = (a: number, b: number) => Math.hypot(...DRINKS[a]!.takes.map((t, i) => t - (DRINKS[b]!.takes[i] as number)));
  const clash = (n: number) => others.reduce((sum, o) => sum + 1 / ((0.15 + unlike(n, o.drink)) * (120 + Math.hypot(at[0] - o.at[0], at[1] - o.at[1]))), 0);
  return DRINKS.map((_, n) => n).filter((n) => poured[n] === least).reduce((best, n) => (clash(n) < clash(best) ? n : best));
}

/** Those who get a cup: the most voice first. */
export const seated = (guests: Guest[], max: number) =>
  guests.filter((g) => seconds(g) >= MIN_SECONDS).sort((a, b) => seconds(b) - seconds(a) || (a.id < b.id ? -1 : 1)).slice(0, max);

/** How far a cup may be pushed at one update once it has a seat. */
const NUDGE = 30;
/** The table is wider than it is deep, and so is the company around it. */
const WIDE = 1.2;

/**
 * The seats after this update. People keep theirs, moved a little towards where their company sits;
 * newcomers sit down near whoever they know best. Rings that weren't there yet are left at today's seat.
 */
export function seat(week: string, guests: Guest[], pairs: Pair[], before: Seats | null): Seats {
  const old = before?.week === week ? before : null;
  const together = new Map(pairs.map((p) => [`${p.a} ${p.b}`, p.seconds]));
  const shared = (a: string, b: string) => together.get(`${a} ${b}`) ?? together.get(`${b} ${a}`) ?? 0;
  const at = new Map<string, [number, number]>();
  for (const g of guests) {
    const known = old?.now[g.id];
    if (known) at.set(g.id, [...known]);
  }
  for (const g of guests) {
    if (at.has(g.id)) continue;
    const roll = dice(hash(`${week} seat ${g.id}`));
    const friend = [...at.keys()].map((id) => ({ id, s: shared(id, g.id) })).sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1))[0];
    const [fx, fy] = friend && friend.s > 0 ? (at.get(friend.id) as [number, number]) : [WIDTH / 2, (AREA.top + AREA.bottom) / 2];
    // Beside their friend rather than above or below: names and tags read across.
    const angle = (roll() - 0.5) * 1.6 + (roll() < 0.5 ? Math.PI : 0);
    const away = friend ? wanted(g, guests.find((x) => x.id === friend.id) as Guest, friend.s) : 0;
    at.set(g.id, keepIn([fx + Math.cos(angle) * away * WIDE, fy + Math.sin(angle) * away]));
  }
  // Springs between every two cups, a few hundred small steps; the closer the company, the stiffer.
  const start = new Map([...at].map(([id, p]) => [id, [...p] as [number, number]]));
  for (let step = 0; step < 400; step++) {
    const cool = 0.12 * (1 - step / 400);
    for (let i = 0; i < guests.length; i++)
      for (let j = i + 1; j < guests.length; j++) {
        const [a, b] = [guests[i] as Guest, guests[j] as Guest];
        const [p, q] = [at.get(a.id) as [number, number], at.get(b.id) as [number, number]];
        const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
        const d = Math.hypot(dx / WIDE, dy) || 1;
        const want = wanted(a, b, shared(a.id, b.id));
        // Room for everyone's pile comes first; the more two were together, the more they're also pulled in.
        const pull = d < want ? d - want : (d - want) * 0.4 * shareOf(a, b, shared(a.id, b.id));
        const k = (cool * pull) / d; // the same share of both axes, so the wide metric holds
        at.set(a.id, keepIn([p[0] + dx * k, p[1] + dy * k]));
        at.set(b.id, keepIn([q[0] - dx * k, q[1] - dy * k]));
      }
    // The whole company leans towards the middle of the table, so nobody is stuck along its edge.
    for (const [id, [x, y]] of at) at.set(id, [x + (WIDTH / 2 - x) * cool * 0.03, y + ((AREA.top + AREA.bottom) / 2 - y) * cool * 0.12]);
  }
  const now: Seats["now"] = { ...old?.now };
  const rings: Seats["rings"] = { ...old?.rings };
  for (const g of guests) {
    let [x, y] = at.get(g.id) as [number, number];
    if (old?.now[g.id]) {
      const [ox, oy] = start.get(g.id) as [number, number];
      const d = Math.hypot(x - ox, y - oy);
      if (d > NUDGE) [x, y] = [ox + ((x - ox) * NUDGE) / d, oy + ((y - oy) * NUDGE) / d];
    }
    now[g.id] = [Math.round(x), Math.round(y)];
    const left = [...(rings[g.id] ?? [])];
    while (left.length < Math.ceil(seconds(g) / HOUR)) {
      const roll = dice(hash(`${week} ring ${g.id} ${left.length}`));
      const angle = roll() * Math.PI * 2;
      const away = Math.sqrt(roll()) * spread(left.length);
      left.push([Math.round(x + Math.cos(angle) * away), Math.round(y + Math.sin(angle) * away)]);
    }
    rings[g.id] = left;
  }
  const drinks: Seats["drinks"] = { ...old?.drinks };
  for (const g of guests) drinks[g.id] ??= pour(now[g.id] as [number, number], Object.entries(drinks).map(([id, drink]) => ({ at: now[id] as [number, number], drink })));
  return { week, now, rings, drinks };
}

/** A person's rings, hour by hour through their week. */
export function ringsOf(g: Guest, seats: Seats): Ring[] {
  const total = seconds(g);
  const out: Ring[] = [];
  for (let n = 0; n * HOUR < total; n++) {
    const place = seats.rings[g.id]?.[n];
    if (!place) break;
    // The day this hour began on: its share after midnight is the ring's shade.
    let passed = 0;
    const day = g.days.find((d) => (passed += d.seconds) > n * HOUR);
    out.push({ x: place[0], y: place[1], r: cupOf(g.id), part: Math.min(1, total / HOUR - n), night: day ? Math.min(1, day.night / Math.max(1, day.seconds)) : 0, seed: hash(`${seats.week} stain ${g.id} ${n}`), drink: seats.drinks[g.id] ?? 0 });
  }
  return out;
}

// ---------- drawing ----------

/** Smooth noise around a circle: `n` random heights, eased from one to the next. */
function around(roll: () => number, n: number): (turn: number) => number {
  const v = Array.from({ length: n }, roll);
  return (turn) => {
    const t = (((turn % 1) + 1) % 1) * n;
    const i = Math.floor(t);
    const f = t - i;
    const e = f * f * (3 - 2 * f);
    return (v[i % n] as number) * (1 - e) + (v[(i + 1) % n] as number) * e;
  };
}

/** Adds one ring to the layers: how much red, green and blue is taken away at each spot. */
export function stain(layers: Float32Array, ring: Ring): void {
  const { takes } = DRINKS[ring.drink] ?? DRINKS[0];
  const roll = dice(ring.seed);
  const bend = [2, 3, 4, 5].map((k) => ({ k, by: ((roll() + 0.35) * 5.2) / k, at: roll() * Math.PI * 2 }));
  const fine = around(roll, 29);
  const broad = around(roll, 6);
  const wet = around(roll, 5);
  const patchy = around(roll, 17);
  const from = roll();
  const squash = 0.95 + roll() * 0.1;
  const strength = (0.42 + 0.68 * ring.night) * (0.7 + roll() * 0.6);
  const reach = ring.r * 1.06 + 20;
  for (let y = Math.max(0, Math.floor(ring.y - reach)); y < Math.min(HEIGHT, ring.y + reach); y++)
    for (let x = Math.max(0, Math.floor(ring.x - reach)); x < Math.min(WIDTH, ring.x + reach); x++) {
      const dx = x - ring.x;
      const dy = (y - ring.y) * squash;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < ring.r - 26 || d > reach) continue;
      const angle = Math.atan2(dy, dx);
      const turn = angle / (Math.PI * 2);
      const wobble = bend.reduce((sum, b) => sum + b.by * Math.sin(b.k * angle + b.at), 0);
      const half = 4 + broad(turn) * 5.5;
      const off = (d - (ring.r + wobble + (fine(turn) - 0.5) * 2.6)) / half;
      if (off < -1.6 || off > 1.6) continue;
      // How far round the hour has got: a full hour closes, except where the cup barely touched.
      const gone = (((turn - from) % 1) + 1) % 1;
      const part = Math.max(0.22, ring.part); // a few minutes still leave a mark one can find
      const drawn = ring.part >= 1 ? 1 : smooth((part - gone) * 9) * smooth(gone * 9);
      const touch = (0.1 + 0.9 * smooth((wet(turn) - 0.12) * 1.9)) * (0.75 + 0.5 * patchy(turn));
      // Flat and thin in the middle, a dark line where the edge dried, the outer one darker.
      const body = 0.55 * smooth((1.3 - Math.abs(off)) * 1.9);
      const edge = 0.6 * Math.exp(-(((off - 0.9) * half) ** 2) / 4.5) + 0.32 * Math.exp(-(((off + 0.9) * half) ** 2) / 4);
      const thick = strength * touch * drawn * (body + edge);
      const i = (y * WIDTH + x) * 3;
      for (let n = 0; n < 3; n++) layers[i + n] = (layers[i + n] as number) + thick * (takes[n] as number);
    }
}
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

const PAPER = [246, 237, 219] as const;

/** Warm paper with a little cloud and grain, and what was spilled on it, as RGB bytes. */
export function paint(week: string, rings: Ring[]): Uint8Array {
  const layers = new Float32Array(WIDTH * HEIGHT * 3);
  for (const r of rings) stain(layers, r);
  const roll = dice(hash(`${week} paper`));
  const [cols, rows] = [9, 7];
  const cloud = Array.from({ length: cols * rows }, roll);
  const out = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    const v = (y / HEIGHT) * (rows - 1.001);
    const j = Math.floor(v);
    const fy = smooth(v - j);
    for (let x = 0; x < WIDTH; x++) {
      const u = (x / WIDTH) * (cols - 1.001);
      const k = Math.floor(u);
      const fx = smooth(u - k);
      const c = (a: number, b: number) => cloud[b * cols + a] as number;
      const shade = (c(k, j) * (1 - fx) + c(k + 1, j) * fx) * (1 - fy) + (c(k, j + 1) * (1 - fx) + c(k + 1, j + 1) * fx) * fy;
      // Grain in 2×2 blocks, in few steps: it reads as paper and still packs small.
      const g = ((hash2(x >> 1, y >> 1) % 5) - 2) * 1.6;
      const i = y * WIDTH + x;
      for (let n = 0; n < 3; n++) out[i * 3 + n] = Math.max(0, Math.min(255, ((PAPER[n] as number) - shade * 16 + g) * Math.exp(-(layers[i * 3 + n] as number) * (1 + g * 0.02))));
    }
  }
  return out;
}
const hash2 = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};

// ---------- labels ----------

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const shared = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const both = (a: Box, b: Box): Box => {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
};
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where each label goes: close to its own rings, best under them, and rather on bare table than on
 * someone else's rings, which would name the wrong person. Never on another label (or in `taken`),
 * never off the page. `clouds` are the rings' outlines.
 */
export function placeLabels(clouds: Box[], sizes: { w: number; h: number }[], taken: Box[]): Box[] {
  const placed: Box[] = [];
  const gap = 10;
  clouds.forEach((c, n) => {
    const { w, h } = sizes[n] as { w: number; h: number };
    const inside = (x: number, y: number): Box => ({ x: Math.round(Math.min(WIDTH - w - 24, Math.max(24, x))), y: Math.round(Math.min(HEIGHT - h - 24, Math.max(24, y))), w, h });
    const [mx, my] = [c.x + c.w / 2 - w / 2, c.y + c.h / 2 - h / 2];
    const under = inside(mx, c.y + c.h + 4);
    const middle = { x: c.x + c.w / 2, y: c.y + c.h / 2 };
    const tries = [under, inside(mx, my), inside(mx, c.y - h - 4), inside(c.x + c.w + 6, my), inside(c.x - w - 6, my)];
    for (let ring = 1; ring < 40; ring++) for (let a = 0; a < 16; a++) tries.push(inside(mx + Math.cos((a / 8) * Math.PI) * ring * 40, my + Math.sin((a / 8) * Math.PI) * ring * 30));
    // What it covers of others' rings, unless they're its own too (a shared pile), what it covers of
    // its own (less bad), the way to its own middle, and above all any gap between it and its rings.
    const cost = (t: Box) =>
      clouds.reduce((sum, o, k) => sum + (k === n ? shared(t, o) * 0.3 : Math.max(0, shared(t, o) - shared(t, both(o, c)))), 0) + 14 * Math.hypot((t.x + w / 2 - middle.x) * 0.7, t.y + h / 2 - middle.y) + 160 * (Math.max(0, Math.hypot(Math.max(c.x - t.x - w, t.x - c.x - c.w, 0), Math.max(c.y - t.y - h, t.y - c.y - c.h, 0)) - 8));
    const free = tries.filter((t) => ![...placed, ...taken].some((o) => overlap({ x: t.x - gap, y: t.y - gap, w: w + 2 * gap, h: h + 2 * gap }, o)));
    placed.push(free.reduce((best, t) => (cost(t) < cost(best) ? t : best), free[0] ?? under));
  });
  return placed;
}

/**
 * Where a slip of paper goes (its middle): beside its owner's rings, as near as it can get, and rather
 * on those than on anyone else's. Never on a name or the title (`taken`): null when there's no room.
 */
export function placeSlip(clouds: Box[], who: number, size: { w: number; h: number }, taken: Box[]): { x: number; y: number } | null {
  const { w, h } = size;
  const own = clouds[who] as Box;
  let best: { cost: number; x: number; y: number } | null = null;
  for (let x = 24; x <= WIDTH - w - 24; x += 12) {
    for (let y = 24; y <= HEIGHT - h - 24; y += 12) {
      const spot = { x, y, w, h };
      if (taken.some((b) => overlap(spot, b))) continue;
      const gap = Math.hypot(Math.max(own.x - x - w, x - own.x - own.w, 0), Math.max(own.y - y - h, y - own.y - own.h, 0));
      const others = Math.min(1, clouds.reduce((sum, b, k) => sum + (k === who ? 0 : shared(spot, b)), 0) / (w * h)); // piles overlap: it can't cover more than all of itself
      const cost = gap / 60 + others * 3 + Math.max(0, shared(spot, own) / (w * h) - 0.15) * 2;
      if (!best || cost < best.cost) best = { cost, x: x + w / 2, y: y + h / 2 };
    }
  }
  return best && { x: best.x, y: best.y };
}

/** The outline of someone's rings. */
export function cloudOf(rings: Ring[]): Box {
  const x = Math.min(...rings.map((r) => r.x - r.r));
  const y = Math.min(...rings.map((r) => r.y - r.r));
  return { x, y, w: Math.max(...rings.map((r) => r.x + r.r)) - x, h: Math.max(...rings.map((r) => r.y + r.r)) - y };
}

/** What the label's font has, of what names use: ASCII, and the accented letters of Latin and Vietnamese. */
export const DRAWABLE = /[ -~À-ÖØ-öø-ēĖ-īĮ-ķĹ-ľŁ-ňŊ-ōŐ-žƠơƯưẠ-ỹ]/u;

/** A name the label's font can draw: fancy letters made plain, emoji and ornaments left out. A name that would lose letters gives way to the next one that doesn't. */
export function plainName(...names: (string | null | undefined)[]): string {
  let short: string | null = null;
  for (const name of names) {
    const whole = (name ?? "").normalize("NFKC").normalize("NFC");
    const kept = [...whole].map((c) => (DRAWABLE.test(c) ? c : /\p{M}/u.test(c) ? "" : " ")).join("").replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(kept)) continue;
    const label = [...kept].slice(0, 16).join("").trim();
    if (![...whole].some((c) => /[\p{L}\p{N}]/u.test(c) && !DRAWABLE.test(c))) return label;
    short ??= label;
  }
  return short ?? "?";
}
