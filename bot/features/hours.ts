// The café's opening hours: a word in the morning, a soft close at night, and the day's book once
// everybody has gone home: who came, how long they sat in voice, and what they had.
//
// Time is counted here, minute by minute, in rooms that everyone who reads the channel can see. The
// record of voice time also has hidden rooms, and a daily list from it would tell on who sat there.

import type { Ctx, Feature } from "../context.ts";
import { cut, dayKey, duration, fill, hourIn, pick } from "../logic.ts";
import { loadMembers, loadVisible } from "../visibility.ts";
import { openRooms, seats } from "./lastOut.ts";

const HOUR = 3_600_000;
const KEPT = "hours";
/** The rooms have to stay empty this long before he locks up: a dropped connection isn't going home. */
const EMPTY_MS = 5 * 60_000;
/** Customers listed by name in the book, what's listed of each, and the room a message has for it all. */
const ROWS = 15;
const ITEMS = 6;
const LONGEST = 1600;
/** Back after he closed, people keep him up again once they've sat this many minutes, all together; less is a look around the door. */
const AGAIN = 10;
/** A day he couldn't close is closed late, but not this late: then nobody cares any more. */
const STALE_MS = 24 * HOUR;

interface State {
  /** The day he last opened, and the night (the day it began) he last called time. */
  opened: string;
  called: string;
  /** Called time, and the book isn't out yet. */
  closing: boolean;
  emptySince: number | null;
  /** What the running book counts from, and everyone's minutes in it. */
  since: number;
  minutes: Record<string, number>;
  /** When he last looked around. */
  last: number;
}

function read(ctx: Ctx): State | null {
  try {
    const s = JSON.parse(ctx.store.get(KEPT) ?? "null");
    return s && typeof s.since === "number" && typeof s.last === "number" && typeof s.called === "string" && s.minutes && typeof s.minutes === "object" ? s : null;
  } catch {
    return null;
  }
}

/** The book of the day `day`, with orders up to `until`, or the line for one without anybody. */
async function book(ctx: Ctx, s: State, day: string, until: number): Promise<string> {
  const c = ctx.config().hours;
  const visible = await loadVisible(ctx, c.channelId);
  const orders = ctx.store.ordersSince(s.since).filter((o) => o.at < until && visible.has(o.channelId));
  const had = new Map<string, Map<string, number>>();
  for (const o of orders) {
    const mine = had.get(o.for) ?? new Map<string, number>();
    had.set(o.for, mine.set(o.drink, (mine.get(o.drink) ?? 0) + 1));
  }
  const customers = [...new Set([...Object.keys(s.minutes), ...had.keys()])]
    .map((id) => ({ id, minutes: s.minutes[id] ?? 0, items: [...(had.get(id) ?? [])] }))
    .sort((a, b) => b.minutes - a.minutes || b.items.length - a.items.length);
  if (customers.length === 0) return c.nobody;
  const date = day.split("-").reverse().slice(0, 2).join("/");
  const all = customers.slice(0, ROWS).map((p) =>
    fill(c.row, {
      user: `<@${p.id}>`,
      time: p.minutes ? duration(p.minutes * 60) : "0m",
      items: p.items.length ? p.items.slice(0, ITEMS).map(([d, n]) => (n > 1 ? `${d} x${n}` : d)).join(", ") + (p.items.length > ITEMS ? ", …" : "") : c.nothing,
    }),
  );
  // Whole rows only: half a mention is noise.
  const rows = all.filter((_, n) => all.slice(0, n + 1).join("\n").length <= LONGEST);
  return [
    fill(c.book, { date, customers: String(customers.length), orders: String(orders.length), time: duration(customers.reduce((sum, p) => sum + p.minutes, 0) * 60) }),
    ...rows,
    customers.length > rows.length ? fill(c.more, { n: String(customers.length - rows.length) }) : "",
  ].filter(Boolean).join("\n");
}

async function say(ctx: Ctx, text: string): Promise<void> {
  const channel = ctx.guild().channels.cache.get(ctx.config().hours.channelId);
  if (!channel?.isTextBased()) return ctx.log(`hours: channel ${ctx.config().hours.channelId} not found`);
  await channel.send({ content: cut(text, 2000), allowedMentions: { parse: [] } });
}

async function tick(ctx: Ctx): Promise<void> {
  const config = ctx.config();
  const c = config.hours;
  if (!c.enabled) return;
  const now = ctx.now();
  const at = now.getTime();
  const hour = hourIn(now, config.timeZone);
  const today = dayKey(now, config.timeZone);
  const nightOf = (ms: number) => dayKey(new Date(ms - c.open * HOUR), config.timeZone); // the small hours belong to the evening before
  const night = nightOf(at);
  const evening = hour >= c.close || hour < c.open;
  // Switched on in the middle of a day or a night: he says nothing about when it began.
  const s: State = read(ctx) ?? { opened: hour < c.open ? "" : today, called: evening ? night : "", closing: false, emptySince: null, since: at, minutes: {}, last: at };
  const keep = () => ctx.store.set(KEPT, JSON.stringify(s));

  if (!(await loadMembers(ctx))) return; // who sees which room isn't known, and that isn't an empty café
  const rooms = await openRooms(ctx, c.channelId); // none may be left: the bot's own rooms go when they empty
  const sitting = [...new Set(seats(ctx).filter((v) => rooms.has(v.channelId)).map((v) => v.id))];
  const said: string[] = [];
  const anew = (since: number) => Object.assign(s, { closing: false, since, minutes: {} });
  // A day that never got closed: somebody stayed till morning, or he was away. One long past is dropped.
  const before = nightOf(s.last);
  if (before !== night && at - s.last >= STALE_MS) anew(at);
  else if (before !== night && (s.closing || s.called !== before)) {
    said.push([s.closing ? pick(c.closed) : "", await book(ctx, s, before, s.last)].filter(Boolean).join("\n"));
    anew(s.last); // what was ordered since then is the new day's
  }
  s.last = at;
  for (const id of sitting) s.minutes[id] = (s.minutes[id] ?? 0) + 1;
  s.emptySince = sitting.length ? null : (s.emptySince ?? at);

  if (evening && s.called !== night) {
    s.called = night;
    s.closing = true;
    if (sitting.length && hour === c.close) said.push(fill(pick(c.closing) ?? "", { n: String(sitting.length) }));
    else if (!sitting.length) s.emptySince = at - EMPTY_MS; // nobody there to wait for
  }
  // Closed already, or switched on in the middle of a night, and people sit all the same: he closes behind them too, with a book of its own.
  else if (evening && !s.closing && sitting.length && Object.values(s.minutes).reduce((sum, n) => sum + n, 0) >= AGAIN) s.closing = true;
  const opens = hour === c.open && s.opened !== today;
  // The last one out closes the day.
  if (s.closing && s.emptySince !== null && at - s.emptySince >= EMPTY_MS) {
    said.push([pick(c.closed), await book(ctx, s, s.called, at)].filter(Boolean).join("\n"));
    anew(at);
  }
  if (opens) {
    s.opened = today;
    said.push(fill(pick(c.opening) ?? "", { n: String(sitting.length) }));
  }
  keep(); // before anything is sent: said once at most, also when sending fails
  for (const text of said) if (text) await say(ctx, text);
}

export const hours: Feature = { name: "hours", everyMinute: tick };
