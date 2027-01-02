// The café's tab: every drink ordered is written down, and the guard has a word with whoever sits
// down in voice without one. The word comes with the menu as buttons, and one to be left alone.
//
// A person hears it at most once in `againHours`, not at all if they were bought a drink in that time,
// and never for a room that not everyone in the order channel can see.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { fill, foldName, pick, usualOf } from "../logic.ts";
import { t } from "../words.ts";
import { clockIn } from "./beans.ts";
import { menuOf } from "./drinks.ts";
import { loadMembers, loadVisible, roomsFrom } from "../visibility.ts";

const HOUR = 3_600_000;
const USUAL_MS = 30 * 24 * HOUR;
const QUIET = "tab.quiet";
/** When each person last heard it; kept, so a restart doesn't make him start over. */
const TOLD = "tab.told";
const toldAt = (ctx: Ctx): Record<string, number> => JSON.parse(ctx.store.get(TOLD) ?? "{}");
/** When each person's drink buttons last worked. */
const pressed = new Map<string, number>();

/** Who pressed "leave me alone". */
export const quiet = (ctx: Ctx) => new Set<string>(JSON.parse(ctx.store.get(QUIET) ?? "[]"));

/** Writes a drink down and says the menu's line; the guard cheers up when it's for someone who's sitting. */
export function serve(ctx: Ctx, o: { by: string; for: string; drink: string; channelId: string }): string {
  const c = ctx.config().order;
  const since = ctx.now().getTime() - c.nag.againHours * HOUR;
  const first = !ctx.store.orderedSince(o.for, since);
  ctx.store.addOrder({ at: ctx.now().getTime(), ...o });
  const line = fill(pick(menuOf(ctx)[o.drink] ?? []) ?? "☕ Here you go: one {drink}.", { drink: o.drink, user: `<@${o.by}>`, for: `<@${o.for}>` });
  // Only for a seat everyone here can see: cheering would tell on someone in a hidden room.
  const seat = ctx.guild().voiceStates.cache.get(o.for)?.channelId;
  const sitting = Boolean(seat) && roomsFrom(ctx.guild(), o.channelId).some((r) => r.id === seat);
  const happy = c.nag.enabled && first && sitting ? pick(c.nag.happy) : null;
  // Whoever orders is here, so it clocks them in for the day; being bought a drink doesn't.
  return [line, happy ? fill(happy, { user: `<@${o.for}>`, drink: o.drink }) : "", clockIn(ctx, o.by)?.replace(/^/, "-# ") ?? ""].filter(Boolean).join("\n");
}

/** The menu as buttons, with this person's usual first. Whoever presses that one just orders the drink. */
function menuButtons(ctx: Ctx, usual: string | null): ActionRowBuilder<ButtonBuilder>[] {
  const { nag } = ctx.config().order;
  const button = (d: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(`tab:d:${d}`.slice(0, 100)).setLabel(label.slice(0, 80)).setStyle(style);
  const drinks = Object.keys(menuOf(ctx)).filter((d) => d !== usual).map((d) => button(d, d, ButtonStyle.Secondary));
  if (usual) drinks.unshift(button(usual, fill(nag.usual, { drink: usual }), ButtonStyle.Success));
  const buttons = [
    ...drinks.slice(0, 24),
    new ButtonBuilder().setCustomId("tab:quiet").setLabel(nag.quiet.slice(0, 80)).setStyle(ButtonStyle.Danger),
  ];
  return Array.from({ length: Math.ceil(buttons.length / 5) }, (_, r) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(r * 5, r * 5 + 5)));
}

/** What someone usually orders, counted only from orders that everyone who reads `hereId` could see. */
export async function usualFor(ctx: Ctx, userId: string, hereId: string): Promise<string | null> {
  const visible = await loadVisible(ctx, hereId);
  return usualOf(ctx.store.ordersSince(ctx.now().getTime() - USUAL_MS).filter((o) => visible.has(o.channelId)), userId, Object.keys(menuOf(ctx)));
}

/** What on the menu someone means: its name with or without accents and emoji, or the only one that contains it. */
export function onMenu(menu: string[], said: string): string[] {
  const want = foldName(said);
  if (!want) return [];
  const exact = menu.filter((d) => foldName(d) === want);
  return exact.length ? exact : menu.filter((d) => ` ${foldName(d)} `.includes(` ${want} `) || ` ${want} `.includes(` ${foldName(d)} `));
}

/** A word with someone who sat down a moment ago, if they still sit there without a drink. */
export async function haveAWord(ctx: Ctx, userId: string): Promise<void> {
  const c = ctx.config().order;
  if (!c.enabled || !c.nag.enabled) return;
  const guild = ctx.guild();
  const now = ctx.now().getTime();
  const since = now - c.nag.againHours * HOUR;
  /** The room they sit in without a drink, if there's a word to be had about it now. */
  const room = (): string | null => {
    const seat = guild.voiceStates.cache.get(userId);
    if (!seat?.channelId || !seat.member || seat.member.user.bot || seat.channelId === guild.afkChannelId) return null;
    return (toldAt(ctx)[userId] ?? 0) > since || ctx.store.orderedSince(userId, since) || quiet(ctx).has(userId) ? null : seat.channelId;
  };
  if (!room()) return;
  // Everything that takes time comes first: meanwhile they may move, order or have been told already,
  // so it's all checked again after it, with nothing to wait for until the message goes.
  if (!(await loadMembers(ctx))) return;
  const visible = c.nag.usual ? await loadVisible(ctx, c.nag.channelId) : new Set<string>();
  const roomId = room();
  if (!roomId || !roomsFrom(guild, c.nag.channelId).some((r) => r.id === roomId)) return;
  // Their usual shows in this channel, so it's counted only from orders everyone here could see.
  const usual = c.nag.usual ? usualOf(ctx.store.ordersSince(now - USUAL_MS).filter((o) => visible.has(o.channelId)), userId, Object.keys(menuOf(ctx))) : null;
  const channel = guild.channels.cache.get(c.nag.channelId);
  if (!channel?.isTextBased()) return ctx.log(`tab: channel ${c.nag.channelId} not found`);
  ctx.store.set(TOLD, JSON.stringify({ ...Object.fromEntries(Object.entries(toldAt(ctx)).filter(([, at]) => at > since)), [userId]: now }));
  await channel.send({ content: fill(pick(c.nag.lines) ?? "", { user: `<@${userId}>`, room: `<#${roomId}>` }), components: menuButtons(ctx, usual), allowedMentions: { users: [userId] } });
}

/** The tab in words, for the bot's answers: only drinks ordered where everyone who reads the answer can look. */
export function tabFor(ctx: Ctx, visible: ReadonlySet<string>): string {
  const now = ctx.now().getTime();
  const all = ctx.store.ordersSince(now - 7 * 24 * HOUR).filter((o) => visible.has(o.channelId));
  const name = (id: string) => {
    const u = ctx.guild().members.cache.get(id)?.user;
    return `<@${id}> "${u?.globalName ?? u?.username ?? "someone who left"}"`;
  };
  const per = (orders: typeof all) => {
    const by = new Map<string, string[]>();
    for (const o of orders) by.set(o.for, [...(by.get(o.for) ?? []), `${o.drink}${o.by === o.for ? "" : ` (paid by ${name(o.by)})`}`]);
    return [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 25).map(([id, drinks]) => `- ${name(id)}: ${drinks.length} (${drinks.slice(0, 5).join(", ")}${drinks.length > 5 ? ", …" : ""})`).join("\n");
  };
  const today = all.filter((o) => o.at >= now - 24 * HOUR);
  return [`Last 24 hours: ${today.length} drinks.`, per(today), `Last 7 days: ${all.length} drinks.`, all.length > today.length ? per(all) : ""].filter(Boolean).join("\n");
}

export const tab: Feature = {
  name: "tab",

  button: {
    prefix: "tab",
    async run(ctx, i, value) {
      const c = ctx.config().order;
      if (value === "quiet") {
        const who = quiet(ctx);
        const on = !who.delete(i.user.id);
        if (on) who.add(i.user.id);
        ctx.store.set(QUIET, JSON.stringify([...who]));
        await i.reply({ content: on ? c.nag.quietOn : c.nag.quietOff, flags: MessageFlags.Ephemeral });
        return;
      }
      const drink = Object.keys(menuOf(ctx)).find((d) => `d:${d}` === value || (value.length >= 90 && `d:${d}`.startsWith(value)));
      if (!c.enabled || !drink) return void (await i.reply({ content: t(ctx.config(), "🫗 That's off the menu now."), flags: MessageFlags.Ephemeral }));
      const now = ctx.now().getTime();
      if (now - (pressed.get(i.user.id) ?? 0) < 20_000) return void (await i.reply({ content: t(ctx.config(), "🥤 One at a time."), flags: MessageFlags.Ephemeral }));
      pressed.set(i.user.id, now);
      await i.reply({ content: serve(ctx, { by: i.user.id, for: i.user.id, drink, channelId: i.channelId }), allowedMentions: { parse: [] } });
    },
  },

  attach(ctx) {
    ctx.client.on(Events.VoiceStateUpdate, (before, now) => {
      // Coming in from outside; walking from room to room isn't.
      if (now.guild.id !== ctx.config().guildId || before.channelId || !now.channelId) return;
      const { nag } = ctx.config().order;
      if (nag.enabled) setTimeout(() => void haveAWord(ctx, now.id).catch((err) => ctx.log(`tab: ${(err as Error).message}`)), nag.afterSeconds * 1000);
    });
  },
};
