// /table: the week in voice as coffee rings on the café's one table (what each mark means and how
// it's drawn: ../table.ts). Café Wrapped carries the finished table; the next week starts clean.

import { fileURLToPath } from "node:url";
import { AttachmentBuilder, SlashCommandBuilder } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, daysBefore, duration, fill } from "../logic.ts";
import { t as say } from "../words.ts";
import { DRINKS, type Guest, type Pair, plainName, ringsOf, type Seats, seat, seated } from "../table.ts";
import type { Job } from "../drawTable.ts";
import { lastOut } from "./lastOut.ts";

const SEATS = "table.seats";
const REUSE_MS = 10 * 60_000;
const DRAW_MS = 30_000;
/** How many of those without rings are named: the words must fit Wrapped's field of 1,024 characters. */
const OTHERS = 12;

interface Drawn {
  image: Uint8Array;
  text: string;
  /** The same facts in words, for those who can't see the picture. */
  alt: string;
}
let made: { at: number; week: string; table: Drawn } | null = null;
let drawing: Promise<Drawn | null> | null = null;

/** The first day of the table's week: the day after Café Wrapped's. */
export function weekStart(ctx: Ctx): string {
  const { timeZone, wrapped } = ctx.config();
  const today = new Date(`${dayKey(ctx.now(), timeZone)}T12:00:00Z`).getUTCDay();
  return daysBefore(ctx.now(), timeZone, (today - wrapped.weekday - 1 + 14) % 7);
}

/** The ISO number of the week most of these seven days are in. */
export function weekNumber(firstDay: string): number {
  const middle = new Date(Date.parse(`${firstDay}T12:00:00Z`) + 3 * 86_400_000);
  const thursday = new Date(middle.getTime() + (4 - (middle.getUTCDay() || 7)) * 86_400_000);
  return Math.ceil(((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86_400_000 + 0.5) / 7);
}

/** This week's guests and their seats, moved along and remembered. */
function setTable(ctx: Ctx): { week: string; guests: Guest[]; others: Guest[]; pairs: Pair[]; seats: Seats } {
  const week = weekStart(ctx);
  const by = new Map<string, Guest>();
  for (const d of ctx.store.voiceDays(week)) {
    const g = by.get(d.userId) ?? { id: d.userId, days: [] };
    g.days.push({ seconds: d.seconds, night: d.night });
    by.set(d.userId, g);
  }
  const all = seated([...by.values()], Number.POSITIVE_INFINITY);
  const guests = all.slice(0, ctx.config().table.maxPeople);
  const pairs = ctx.store.topPairs(week, 10_000);
  let before: Seats | null = null;
  try {
    const kept = JSON.parse(ctx.store.get(SEATS) ?? "null");
    const spot = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
    if (kept?.now && kept.rings && Object.values(kept.now).every(spot) && Object.values(kept.rings).every((r) => Array.isArray(r) && r.every(spot)) && kept.drinks && Object.keys(kept.now).every((id) => Number.isInteger(kept.drinks[id]) && kept.drinks[id] >= 0 && kept.drinks[id] < DRINKS.length)) before = kept;
  } catch {
    // unreadable: everyone sits down anew
  }
  const seats = seat(week, guests, pairs, before);
  ctx.store.set(SEATS, JSON.stringify(seats));
  return { week, guests, others: all.slice(guests.length), pairs, seats };
}

const total = (g: Guest) => g.days.reduce((sum, d) => sum + d.seconds, 0);
const hours = (g: Guest) => (total(g) < 3600 ? `${Math.round(total(g) / 60)}m` : `${Math.floor(total(g) / 3600)}h`);

/** One drawing at a time: each takes about 150 MB, and the bot's container has 256. */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = turn.then(run);
  turn = mine.catch(() => {});
  return mine;
}

async function draw(job: Job): Promise<Uint8Array> {
  // fileURLToPath, not .pathname: on Windows .pathname is "/C:/...", which isn't a path.
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL("../drawTable.ts", import.meta.url))], {
    stdin: new Blob([JSON.stringify(job)]),
    stdout: "pipe",
    stderr: "pipe",
    env: {}, // it draws; it has no business with the bot's token or keys
    timeout: DRAW_MS,
  });
  const [image, complaint] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text()]);
  const code = await child.exited;
  if (code !== 0 || image.length === 0) throw new Error(child.signalCode ? `drawing was stopped (${child.signalCode})` : (complaint.trim().split("\n").findLast((l) => /error/i.test(l)) ?? `drawing failed (${code})`).slice(0, 200));
  return image;
}

async function make(ctx: Ctx, finished: boolean): Promise<Drawn | null> {
  const { week, guests, others, pairs, seats } = setTable(ctx);
  if (guests.length === 0) return null;
  const guild = ctx.guild();
  // Real names, not nicknames: the nickname ladder makes everyone "đẹp trai N".
  const nameOf = (id: string) => {
    const user = guild.members.cache.get(id)?.user;
    return plainName(user?.globalName, user?.username, ctx.store.totals(id, "0000-00-00").name);
  };
  const title = fill(ctx.config().table.title, { week: String(weekNumber(week)) });
  const last = finished ? lastOut(ctx, week) : null;
  const who = guests.findIndex((g) => g.id === last?.id);
  const words = ctx.config().table.lastOut;
  const ticket = last && who >= 0 ? { who, title: words.title, time: last.time, note: fill(words.note, { name: nameOf(last.id) }) } : undefined;
  const job = { week, title, ticket, guests: guests.map((g) => ({ name: nameOf(g.id), hours: hours(g), rings: ringsOf(g, seats) })) };
  const image = await inTurn(() => draw(job));
  const nearest = pairs.find((p) => guests.some((g) => g.id === p.a) && guests.some((g) => g.id === p.b));
  const night = (g: Guest) => Math.round((100 * g.days.reduce((sum, d) => sum + d.night, 0)) / total(g));
  const c = ctx.config();
  const text = [
    guests.map((g) => `<@${g.id}> ${hours(g)}`).join(" · "),
    others.length ? `${say(c, "Also dropped by:")} ${others.slice(0, OTHERS).map((g) => `<@${g.id}>`).join(" ")}${others.length > OTHERS ? ` ${say(c, "and {n} more", { n: others.length - OTHERS })}` : ""}` : "",
    `-# ${say(c, "A ring is an hour in voice, the last one still being drawn. Everyone's drink has its own colour. Darker: after midnight. Closer cups: more time together.")}`,
  ];
  const alt = `${title}.${ticket ? ` ${say(c, "By {name}'s rings lies a small pink slip: {title}, {time}, {note}.", { name: nameOf(last!.id), ...ticket })}` : ""} ${say(c, "Rings left by everyone's drinks on a paper table, one per hour in voice.")} ${guests.map((g) => say(c, "{name}: {hours}, {night}% after midnight", { name: nameOf(g.id), hours: hours(g), night: night(g) })).join("; ")}.${nearest ? ` ${say(c, "Closest together: {a} and {b}, {time}.", { a: nameOf(nearest.a), b: nameOf(nearest.b), time: duration(nearest.seconds) })}` : ""}`;
  return { image, text: text.filter(Boolean).join("\n"), alt: alt.slice(0, 1024) };
}

/** The table so far, drawn at most every 10 minutes; null when nobody has sat down yet. Throws when it can't be drawn. `finished`: Café Wrapped's, drawn anew, with the last guest's ticket, which /table never shows. */
export async function weekTable(ctx: Ctx, options: { finished?: boolean } = {}): Promise<Drawn | null> {
  if (options.finished) return make(ctx, true);
  const now = ctx.now().getTime();
  if (made && made.week === weekStart(ctx) && Math.abs(now - made.at) < REUSE_MS) return made.table;
  drawing ??= make(ctx, false).finally(() => (drawing = null));
  const table = await drawing;
  if (table) made = { at: now, week: weekStart(ctx), table };
  return table;
}

export const tableFile = (t: Drawn) => new AttachmentBuilder(Buffer.from(t.image), { name: "table.png", description: t.alt });

export const table: Feature = {
  name: "table",

  commands(config) {
    if (!config.table.enabled || !config.voice.enabled) return [];
    return [new SlashCommandBuilder().setName("table").setDescription(say(config, "The café's table this week: a coffee ring for every hour in voice")).toJSON()];
  },

  command: {
    async table(ctx, i) {
      await i.deferReply();
      let t: Drawn | null;
      try {
        t = await weekTable(ctx);
      } catch (err) {
        ctx.log(`table: couldn't draw it: ${(err as Error).message}`);
        await i.editReply(say(ctx.config(), "☕ The table is being wiped. Try again in a moment."));
        return;
      }
      if (!t) return void (await i.editReply(say(ctx.config(), "☕ The table is still clean: nobody has sat down in voice this week.")));
      await i.editReply({ content: `${say(ctx.config(), "☕ **The café's table this week**")}\n${t.text}`, files: [tableFile(t)], allowedMentions: { parse: [] } });
    },
  },

  async everyMinute(ctx) {
    // Seats move along every hour, so a new ring is left where its cup stood then, whenever it's drawn.
    const c = ctx.config();
    if (c.table.enabled && c.voice.enabled && ctx.now().getMinutes() === 0) setTable(ctx);
  },
};
