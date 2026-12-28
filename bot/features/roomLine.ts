// The line under a voice room's name: what's on its table ("3 cà phê sữa đá, 1 trà sữa, ngồi từ 21h").
// A cup lands where the person it was served to sits, and stays until the room is empty.
//
// People write in that line too, and theirs always wins. The event for a changed line names no
// author, so the bot knows itself by the last few texts it wrote.
//
// Tried on Discord, 2026-12-28: the event for a write can come before the write's own answer; an
// emptied room loses its line and start time at once, and coming back a second later starts a new
// one; a line written to an empty room stays there and greets the next guest.
//
// So a text of its own may turn up long after it was sent. The bot keeps knowing it, also when the
// table it was for is gone, and takes away whatever of its own no longer belongs (`sweep`).

import { ChannelType, Events, PermissionFlagsBits, Status, type VoiceBasedChannel } from "discord.js";
import type { BotConfig } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { fill, hourIn } from "../logic.ts";
import { loadVisible } from "../visibility.ts";

const KEPT = "room.lines";
const LOOK_MS = 10_000;
/** At most one write a minute per room: each is a request and a line in the server's audit log. */
const WRITE_MS = 60_000;
/** A drink ordered this long before sitting down is carried in. */
const CARRY_MS = 15 * 60_000;
const ASK_AGAIN_MS = 30_000;
/** A crowd is over once it's been smaller this long, so a dropped connection doesn't flicker. */
const THIN_MS = 5 * 60_000;
/** Discord's limit. */
const LONGEST = 500;

interface Cup {
  drink: string;
  /** Where it was ordered: it's counted only for a room whose whole audience could read that. */
  channelId: string;
}
interface Table {
  /** When the bot first saw someone here, and Discord's own start of the call, both in ms. */
  seen: number;
  start: number | null;
  cups: Cup[];
  /** The last texts written here, the newest last. */
  mine: string[];
  /** The last one Discord took, and when one was last tried. */
  wrote: string | null;
  tried: number;
  /** Someone wiped the bot's line, or Discord refused it: nothing more until the room has been empty. */
  hush: boolean;
  /** Enough people for the crowd's line, and since when there have been fewer again. */
  full?: boolean;
  thin?: number | null;
}
interface State {
  tables: Record<string, Table>;
  /** Every room's line as last heard; a room that isn't here has none. */
  lines: Record<string, string>;
  /** Discord's start of the call in every room that has one, in ms. */
  starts: Record<string, number>;
  /** The start of a call that only a bot kept going after everyone left: not the next people's. */
  held: Record<string, number>;
  /** Texts of the bot's own from tables that are gone: wherever one still stands, it's taken away. */
  old: Record<string, string[]>;
  /** Orders that have landed, and when they were made. */
  placed: Record<string, number>;
}

/** Whether Discord has told every room's line and start since this connection began. */
let known = false;
let askedAt = 0;
let looking = false;
/** Whether it was switched on the last time round. */
let was = false;
/** What's on its way to a room: stopped when a person is faster, since Discord may keep it waiting. */
const going = new Map<string, { text: string | null; stop: AbortController }>();
/** When taking a line away was last tried, while it hasn't worked. */
const swept = new Map<string, number>();
/** What each room's line was last worked out from, and when: that isn't cheap, so not every round without news. */
const worked = new Map<string, { from: string; at: number }>();

function read(ctx: Ctx): State {
  try {
    const s = JSON.parse(ctx.store.get(KEPT) ?? "null");
    if (s?.tables && s.lines && s.starts && s.held && s.old && s.placed) return s;
  } catch {
    // unreadable: every table starts clean
  }
  return { tables: {}, lines: {}, starts: {}, held: {}, old: {}, placed: {} };
}
/** Changes what's kept, in one go: nothing else runs between reading and writing it. */
function edit<T>(ctx: Ctx, change: (s: State) => T): T {
  const s = read(ctx);
  const before = JSON.stringify(s);
  const out = change(s);
  const after = JSON.stringify(s);
  if (after !== before) ctx.store.set(KEPT, after);
  return out;
}

/** "☕ Cà phê sữa đá" in the middle of a sentence. */
function plainDrink(drink: string): string {
  const words = drink.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]/gu, "").replace(/\s+/g, " ").trim() || drink;
  return words.charAt(0).toLowerCase() + words.slice(1);
}

/** The line for these cups: the two most ordered, then how many more. Null without any, except in a crowd, whose line stands without them too. */
export function lineFor(c: BotConfig["roomLine"], drinks: string[], since: Date, now: Date, timeZone: string, full = false): string | null {
  if (drinks.length === 0 && !full) return null;
  const count = new Map<string, number>();
  for (const d of drinks) count.set(d, (count.get(d) ?? 0) + 1);
  const all = [...count].sort((a, b) => b[1] - a[1]);
  const more = all.slice(2).reduce((sum, [, n]) => sum + n, 0);
  const said = all.slice(0, 2).map(([d, n]) => `${n} ${plainDrink(d)}`).join(", ") + (more ? ` ${fill(c.more, { n: String(more) })}` : "");
  const hour = hourIn(now, timeZone);
  const { from, to } = c.late;
  const late = from <= to ? hour >= from && hour < to : hour >= from || hour < to;
  const minute = Number(new Intl.DateTimeFormat("en-GB", { timeZone, minute: "2-digit" }).format(since));
  const words = full ? c.crowd.text : late ? c.late.text : c.text;
  return fill(drinks.length ? words : words.replace(/[\s,]*\{drinks\}/, ""), { drinks: said, since: `${hourIn(since, timeZone)}h${minute ? String(minute).padStart(2, "0") : ""}` }).slice(0, LONGEST);
}

/** Whether the bot may put `text` there now: over nothing, or over a line of its own, when it says something new. */
export function mayWrite(t: Pick<Table, "mine" | "wrote" | "tried" | "hush">, line: string | null, text: string, now: number): boolean {
  if (t.hush || line === text || (line !== null && !t.mine.includes(line))) return false;
  // An older line of its own, heard late, isn't news: the newest one was taken.
  if (line !== null && t.wrote === text) return false;
  return t.tried === 0 || now - t.tried >= WRITE_MS;
}

/** The rooms with a line: ordinary voice rooms people sit in, and on a test bot only its own. */
function roomsOf(ctx: Ctx): VoiceBasedChannel[] {
  const c = ctx.config();
  const guild = ctx.guild();
  const aside = new Set([guild.afkChannelId, c.voiceRooms.lobbyChannelId, ...c.voice.ignoreChannels]);
  return [...guild.channels.cache.values()].filter((r): r is VoiceBasedChannel => r.type === ChannelType.GuildVoice && !aside.has(r.id) && (c.onlyChannels.length === 0 || c.onlyChannels.includes(r.id)));
}
const isBot = (ctx: Ctx, id: string) => Boolean(ctx.guild().members.cache.get(id)?.user.bot);
/** Who sits where, bots left out. */
const seats = (ctx: Ctx) => new Map([...ctx.guild().voiceStates.cache.values()].flatMap((s) => (s.channelId && !isBot(ctx, s.id) ? [[s.id, s.channelId] as const] : [])));

const clean = (s: State, roomId: string, now: number): Table => ({ seen: now, start: s.starts[roomId] ?? null, cups: [], mine: [], wrote: null, tried: 0, hush: false });

/** Puts the drinks on the way to `userId` on the table of the room they're in; each lands once. */
function land(ctx: Ctx, s: State, userId: string, roomId: string): void {
  const now = ctx.now().getTime();
  const table = (s.tables[roomId] ??= clean(s, roomId, now));
  for (const o of ctx.store.ordersSince(now - CARRY_MS).reverse()) {
    const key = `${o.at} ${o.for} ${o.drink}`;
    if (o.for !== userId || key in s.placed) continue;
    s.placed[key] = o.at;
    table.cups.push({ drink: o.drink, channelId: o.channelId });
  }
}

/** A table is gone. Its texts are remembered: one may still be up, or on its way. */
function retire(s: State, roomId: string): void {
  const t = s.tables[roomId];
  if (!t) return;
  s.old[roomId] = [...(s.old[roomId] ?? []), ...t.mine].slice(-6);
  delete s.tables[roomId];
  going.get(roomId)?.stop.abort();
}

/** The last person left. Discord takes the line away itself, unless another bot (music, say) stays and keeps the call going. */
function emptied(ctx: Ctx, s: State, roomId: string): void {
  retire(s, roomId);
  if (!s.starts[roomId] || !ctx.guild().voiceStates.cache.some((v) => v.channelId === roomId)) return;
  s.held[roomId] = s.starts[roomId]; // that call goes on, but the next people's evening starts with them
  delete s.starts[roomId];
}

/** A line of the bot's own that isn't the present table's. */
const isStray = (s: State, roomId: string): boolean => {
  const line = s.lines[roomId];
  return Boolean(line && !s.tables[roomId]?.mine.includes(line) && s.old[roomId]?.includes(line));
};

/** A room's line changed, whoever did it. */
function heard(s: State, roomId: string, line: string | null): void {
  const before = s.lines[roomId] ?? null;
  const t = s.tables[roomId];
  const g = going.get(roomId);
  const own = line !== null && (t?.mine.includes(line) || s.old[roomId]?.includes(line));
  if (g && line !== g.text && !own) g.stop.abort();
  if (line === null) {
    delete s.lines[roomId];
    if (t && before !== null && t.mine.includes(before)) t.hush = true; // someone wiped the bot's line
    return;
  }
  s.lines[roomId] = line;
  if (!t?.hush || !t.mine.includes(line)) return;
  // One that was on its way when they wiped it.
  s.old[roomId] = [...(s.old[roomId] ?? []), line].slice(-6);
  t.mine = t.mine.filter((m) => m !== line);
}

/** Discord's start of the call in a room. Another one than before: another evening, on a clean table. */
function started(ctx: Ctx, s: State, roomId: string, start: number | null): void {
  if (start !== null && s.held[roomId] === start) return;
  delete s.held[roomId];
  if (start === null) return void delete s.starts[roomId];
  s.starts[roomId] = start;
  const t = s.tables[roomId];
  if (!t || t.start === start) return;
  if (t.start === null) t.start = start;
  else {
    retire(s, roomId);
    s.tables[roomId] = clean(s, roomId, ctx.now().getTime());
  }
}

/** Sends a room's new line, or none. "stopped": a person was faster, or the table is gone; whether it arrived isn't known then. */
async function send(ctx: Ctx, roomId: string, text: string | null): Promise<"done" | "stopped" | { code?: number; message: string }> {
  const mine = { text, stop: new AbortController() };
  going.set(roomId, mine);
  try {
    await ctx.client.rest.put(`/channels/${roomId}/voice-status`, { body: { status: text }, reason: "what's on the table", signal: mine.stop.signal });
    return "done";
  } catch (err) {
    return mine.stop.signal.aborted ? "stopped" : (err as { code?: number; message: string });
  } finally {
    if (going.get(roomId) === mine) going.delete(roomId);
  }
}
const GONE = 10003;
const REFUSED = [50013, 50001];

/** Takes away every line of the bot's own that no longer belongs: under an emptied room, or left from the people before. */
async function sweep(ctx: Ctx): Promise<void> {
  for (const roomId of Object.keys(read(ctx).lines)) {
    const now = ctx.now().getTime();
    const s = read(ctx); // again for each: people write meanwhile
    const line = s.lines[roomId] as string;
    if (!isStray(s, roomId) || going.has(roomId) || now - (swept.get(roomId) ?? Number.NEGATIVE_INFINITY) < WRITE_MS) continue;
    swept.set(roomId, now);
    const how = await send(ctx, roomId, null);
    if (how === "stopped") continue;
    if (how === "done") swept.delete(roomId);
    else if (how.code !== GONE) ctx.log(`roomLine: couldn't clear a line: ${how.message}`);
    edit(ctx, (now) => {
      if (how === "done") {
        if (now.lines[roomId] === line) delete now.lines[roomId]; // no event yet
      } else if (how.code === GONE || REFUSED.includes(how.code ?? 0)) delete now.old[roomId]; // trying again won't help
    });
  }
}

async function write(ctx: Ctx, roomId: string, text: string): Promise<void> {
  // Remembered before it goes out: the event may be faster than the answer.
  const sent = edit(ctx, (s) => {
    const t = s.tables[roomId] as Table;
    t.mine = [...t.mine.filter((m) => m !== text), text].slice(-3);
    t.tried = ctx.now().getTime();
    return { seen: t.seen, line: s.lines[roomId] ?? null };
  });
  const how = await send(ctx, roomId, text);
  if (how === "stopped") return;
  if (how !== "done") {
    const room = ctx.guild().channels.cache.get(roomId);
    if (how.code === GONE || !room) return;
    if (!REFUSED.includes(how.code ?? 0)) return ctx.log(`roomLine: ${how.message}`);
    const me = ctx.guild().members.me;
    const may = me ? room.permissionsFor(me) : null;
    const missing = (["ViewChannel", "SetVoiceChannelStatus", "ManageChannels"] as const).filter((p) => !may?.has(PermissionFlagsBits[p]));
    ctx.log(`roomLine: may not write under ${room.name}: ${missing.join(", ") || how.message}`);
  }
  edit(ctx, (s) => {
    const t = s.tables[roomId];
    if (t?.seen !== sent.seen) return;
    if (how !== "done") t.hush = true;
    else {
      t.wrote = text;
      if (!t.hush && (s.lines[roomId] ?? null) === sent.line) s.lines[roomId] = text; // no event yet
    }
  });
}

/** Asks for every room's line and start; the answer comes as CHANNEL_INFO. */
function ask(ctx: Ctx): void {
  const now = ctx.now().getTime();
  if (now - askedAt < ASK_AGAIN_MS) return;
  askedAt = now;
  ctx.guild().shard.send({ op: 43, d: { guild_id: ctx.config().guildId, fields: ["status", "voice_start_time"] } } as never);
}

/** One round, every ten seconds: cups land, and rooms with something new to say get their line. */
export async function look(ctx: Ctx): Promise<void> {
  const { enabled } = ctx.config().roomLine;
  if (enabled && !was) {
    // Nothing was followed while it was off.
    known = false;
    askedAt = 0;
  }
  was = enabled;
  const nothing = (s: State) => Object.keys(s.tables).length === 0 && !Object.keys(s.lines).some((id) => isStray(s, id));
  if (looking || (!enabled && nothing(read(ctx)))) return;
  // Cut off from Discord, it can't hear what people write.
  if (ctx.guild().shard.status !== Status.Ready) return;
  if (!known) return ask(ctx);
  looking = true;
  try {
    if (!enabled) {
      edit(ctx, (s) => Object.keys(s.tables).forEach((id) => retire(s, id)));
      await sweep(ctx);
      known = !nothing(read(ctx)); // lines aren't followed any longer once all of its own are gone
      return;
    }
    const rooms = new Set(roomsOf(ctx).map((r) => r.id));
    const at = seats(ctx);
    const now = ctx.now().getTime();
    edit(ctx, (s) => {
      const taken = new Set(at.values());
      for (const id of Object.keys(s.tables)) {
        if (!taken.has(id)) emptied(ctx, s, id);
        else if (!rooms.has(id)) retire(s, id);
      }
      for (const kept of [s.lines, s.starts, s.held, s.old]) for (const id of Object.keys(kept)) if (!ctx.guild().channels.cache.has(id)) delete kept[id];
      for (const [key, when] of Object.entries(s.placed)) if (when < now - 2 * CARRY_MS) delete s.placed[key];
      for (const [userId, roomId] of at) if (rooms.has(roomId)) land(ctx, s, userId, roomId);
      const { people } = ctx.config().roomLine.crowd;
      for (const [id, t] of Object.entries(s.tables)) {
        const many = people > 0 && [...at.values()].filter((r) => r === id).length >= people;
        if (many) Object.assign(t, { full: true, thin: null });
        else if (t.full && now - (t.thin ??= now) >= THIN_MS) Object.assign(t, { full: false, thin: null });
        if (people === 0) t.full = false;
      }
    });
    await sweep(ctx);
    await Promise.all(
      Object.entries(read(ctx).tables).map(async ([id, before]) => {
        const line = read(ctx).lines[id] ?? null;
        // Without cups or a crowd there's nothing to say, but a crowd's line may still be up.
        if (before.hush || (before.cups.length === 0 && !before.full && line === null) || (line !== null && !before.mine.includes(line)) || (before.tried > 0 && now - before.tried < WRITE_MS)) return;
        const from = `${before.seen} ${before.cups.length} ${before.full} ${hourIn(ctx.now(), ctx.config().timeZone)} ${line}`;
        const last = worked.get(id);
        if (last?.from === from && now - last.at < WRITE_MS) return;
        worked.set(id, { from, at: now });
        const visible = before.cups.length ? await loadVisible(ctx, id) : new Set<string>();
        // Read again: people come, go and write while that loads.
        const s = read(ctx);
        const t = s.tables[id];
        if (!t || !known) return;
        const text = lineFor(ctx.config().roomLine, t.cups.filter((cup) => visible.has(cup.channelId)).map((cup) => cup.drink), new Date(t.start ?? t.seen), ctx.now(), ctx.config().timeZone, t.full);
        if (text && mayWrite(t, s.lines[id] ?? null, text, ctx.now().getTime())) await write(ctx, id, text);
        // The crowd is gone, or the room was opened to people who can't read where any of it was ordered. (Nothing visible at all: that couldn't be worked out.)
        if (!text && (visible.size > 0 || t.cups.length === 0)) {
          edit(ctx, (s) => {
            const open = s.tables[id] as Table;
            s.old[id] = [...(s.old[id] ?? []), ...open.mine].slice(-6);
            Object.assign(open, { mine: [], wrote: null });
          });
        }
      }),
    );
    await sweep(ctx);
  } finally {
    looking = false;
  }
}

export const roomLine: Feature = {
  name: "roomLine",

  attach(ctx) {
    const on = () => ctx.config().roomLine.enabled;
    const tidy = () => void sweep(ctx).catch((err) => ctx.log(`roomLine: ${(err as Error).message}`));
    const here = (d: { guild_id: string }) => d.guild_id === ctx.config().guildId;
    known = false;
    was = on();
    askedAt = 0;
    worked.clear();
    swept.clear();
    going.clear();

    ctx.client.on(Events.VoiceStateUpdate, (before, now) => {
      if (now.guild.id !== ctx.config().guildId || before.channelId === now.channelId || !on() || isBot(ctx, now.id)) return;
      const rooms = new Set(roomsOf(ctx).map((r) => r.id));
      const taken = new Set(seats(ctx).values());
      edit(ctx, (s) => {
        // What they ordered while sitting there stays there; what they ordered on the way comes with them.
        if (known && before.channelId && rooms.has(before.channelId)) land(ctx, s, now.id, before.channelId);
        if (before.channelId && !taken.has(before.channelId)) emptied(ctx, s, before.channelId);
        if (known && now.channelId && rooms.has(now.channelId)) land(ctx, s, now.id, now.channelId);
      });
      // Discord is about to clear an empty room itself; one a bot stays in, it won't.
      if (known && ctx.guild().voiceStates.cache.some((v) => v.channelId === before.channelId)) tidy();
    });

    // discord.js has no events of its own for these; it passes them on by name.
    const raw = ctx.client.ws as unknown as { on(event: string, run: (d: any) => void): void };
    raw.on("VOICE_CHANNEL_STATUS_UPDATE", (d) => {
      if (here(d) && (on() || known)) edit(ctx, (s) => heard(s, d.id, d.status || null));
    });
    raw.on("VOICE_CHANNEL_START_TIME_UPDATE", (d) => {
      if (here(d) && on()) edit(ctx, (s) => started(ctx, s, d.id, d.voice_start_time ? d.voice_start_time * 1000 : null));
    });
    raw.on("CHANNEL_INFO", (d) => {
      if (!here(d)) return;
      const told = new Map<string, { status?: string | null; voice_start_time?: number | null }>((d.channels ?? []).map((r: { id: string }) => [r.id, r]));
      edit(ctx, (s) => {
        const taken = new Set(seats(ctx).values());
        for (const id of new Set([...told.keys(), ...Object.keys(s.lines), ...Object.keys(s.starts), ...Object.keys(s.tables)])) {
          const { status, voice_start_time: start } = told.get(id) ?? {};
          if (!taken.has(id)) emptied(ctx, s, id); // while it was away
          started(ctx, s, id, start ? start * 1000 : null);
          heard(s, id, status || null);
        }
      });
      known = true;
      tidy();
    });
    // A new session of the connection may have missed changes; a resumed one is told them all.
    ctx.client.on(Events.ShardReady, () => {
      known = false;
      askedAt = 0;
    });
    setInterval(() => void look(ctx).catch((err) => ctx.log(`roomLine: ${(err as Error).message}`)), LOOK_MS).unref();
  },

  sync: look,
};
