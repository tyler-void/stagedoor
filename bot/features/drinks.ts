// New drinks and dishes for the menu. A member asks the bot for one (a tool of ../askTools.ts); a card goes to the
// order channel, where a Café Owner or a role from the settings says yes or no. A yes is on the menu
// from the next day on, with lines the AI writes, and the same people can take it off again.

import { ActionRowBuilder, ButtonBuilder, type ButtonInteraction, ButtonStyle, MessageFlags, PermissionFlagsBits } from "discord.js";
import { z } from "zod";
import { writeJson } from "../ai.ts";
import type { BotConfig } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { cleanOption, cut, dayKey, fill, foldName } from "../logic.ts";

const KEY = "drinks";
/** Set while /order still has to be registered anew; tried again each minute until it works. */
const STALE = "drinks.stale";
/** An idea nobody decided on, or whose card is gone, stops waiting after this. */
const OPEN_MS = 7 * 86_400_000;
/** Discord takes 25 buttons under a message, and one is to be left alone. */
const MOST = 24;
/** Undecided ideas at once: all in all, and per person. */
const OPEN = 10;
const OPEN_EACH = 1;

interface Idea {
  id: string;
  at: number;
  /** As on the menu: "🥤 Soda chanh". */
  name: string;
  by: string;
  state: "open" | "yes" | "no" | "off";
  decidedBy: string | null;
  lines: string[];
  /** The first day on the menu, and whether that has been said. */
  from: string | null;
  said: boolean;
}

let cache: { text: string; ideas: Idea[] } | null = null;
/** The drinks of the last refresh: commands() is only given the settings, so they wait here. */
let extra: Record<string, string[]> = {};

function ideas(ctx: Ctx): Idea[] {
  const text = ctx.store.get(KEY) ?? "[]";
  if (cache?.text !== text) cache = { text, ideas: JSON.parse(text) };
  return structuredClone(cache.ideas);
}
const save = (ctx: Ctx, all: Idea[]) => ctx.store.set(KEY, JSON.stringify(all.filter((i) => i.state === "open" || i.state === "yes").concat(all.filter((i) => i.state === "no" || i.state === "off").slice(-50))));
const today = (ctx: Ctx) => dayKey(ctx.now(), ctx.config().timeZone);

/** The settings' drinks, then the members' that are on by today. */
export function menuOf(ctx: Ctx): Record<string, string[]> {
  extra = Object.fromEntries(ideas(ctx).filter((i) => i.state === "yes" && i.from !== null && i.from <= today(ctx)).map((i) => [i.name, i.lines]));
  return menuWith(ctx.config());
}
export const menuWith = (c: BotConfig): Record<string, string[]> => Object.fromEntries(Object.entries({ ...extra, ...c.order.menu }).sort(([a], [b]) => Number(b in c.order.menu) - Number(a in c.order.menu)).slice(0, 25)); // the settings' own first, and their lines win

/** May say what goes on the menu. */
export function mayDecide(ctx: Ctx, userId: string): boolean {
  const m = ctx.guild().members.cache.get(userId);
  return Boolean(m && (m.permissions.has(PermissionFlagsBits.Administrator) || ctx.config().order.suggest.roleIds.some((id) => m.roles.cache.has(id))));
}

const buttons = (ctx: Ctx, i: Idea) => {
  const s = ctx.config().order.suggest;
  const b = (what: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(`drink:${what}:${i.id}`).setLabel(label.slice(0, 80)).setStyle(style);
  if (i.state === "open") return [new ActionRowBuilder<ButtonBuilder>().addComponents(b("yes", s.yes, ButtonStyle.Success), b("no", s.no, ButtonStyle.Danger))];
  return i.state === "yes" ? [new ActionRowBuilder<ButtonBuilder>().addComponents(b("off", s.off, ButtonStyle.Secondary))] : [];
};

/** The card as the idea stands now. */
function cardOf(ctx: Ctx, i: Idea, decidedBy?: string) {
  const s = ctx.config().order.suggest;
  const words = i.state === "yes" ? s.saidYes : i.state === "no" ? s.saidNo : i.state === "off" ? s.saidOff : null;
  const who = decidedBy ?? i.decidedBy;
  return { content: cut([fill(s.card, { user: `<@${i.by}>`, drink: i.name }), words && who ? fill(words, { user: `<@${who}>`, drink: i.name }) : ""].filter(Boolean).join("\n"), 2000), components: buttons(ctx, i), allowedMentions: { parse: [] as [] } };
}

let asked = 0;
/** Has /order list the drinks as they are now; when Discord won't, everyMinute tries again. */
async function register(ctx: Ctx): Promise<boolean> {
  const mine = ++asked;
  ctx.store.set(STALE, "1");
  try {
    menuOf(ctx);
    await ctx.refreshCommands?.();
    if (mine === asked) ctx.store.set(STALE, ""); // else a later change is still on its way
    return true;
  } catch (err) {
    ctx.log(`drinks: /order isn't up to date yet: ${(err as Error).message}`);
    return false;
  }
}

/** Puts an idea up for a decision. What it returns is what the model hears. */
export async function suggest(ctx: Ctx, by: string, input: unknown): Promise<string> {
  const { order } = ctx.config();
  if (!order.enabled || !order.suggest.enabled) return "Refused: the menu takes no ideas.";
  const { name = "", emoji = "" } = (input ?? {}) as { name?: string; emoji?: string };
  const clean = cleanOption(name.replace(/[*_~|`\\[\](){}<>#]|\p{Extended_Pictographic}\uFE0F?/gu, (c) => (c === "<" ? c : " ")));
  if (!clean.ok || clean.text.length > 30 || foldName(clean.text).length < 2) return "Refused: it needs a plain name of 2 to 30 characters, without links or tags.";
  const cup = /^\p{Extended_Pictographic}\uFE0F?$/u.test(emoji.trim()) ? emoji.trim() : "🍽️";
  const full = `${cup} ${clean.text}`;
  const all = ideas(ctx).filter((i) => i.state !== "open" || ctx.now().getTime() - i.at < OPEN_MS);
  const same = (n: string) => foldName(n) === foldName(full);
  if ([...Object.keys(order.menu), ...all.filter((i) => i.state === "yes").map((i) => i.name)].some(same)) return "Not needed: it's on the menu already, or will be tomorrow.";
  const open = all.filter((i) => i.state === "open");
  if (open.some((i) => same(i.name))) return "Not needed: someone asked for it already, and it's waiting for a decision.";
  if (open.filter((i) => i.by === by).length >= OPEN_EACH) return "Refused: this person has an idea waiting for a decision already.";
  if (open.length >= OPEN || Object.keys(order.menu).length + all.filter((i) => i.state === "yes").length + open.length >= MOST) return "Refused: there's no room for more on the menu, or too many ideas are waiting.";
  const channel = ctx.guild().channels.cache.get(order.suggest.channelId);
  if (!channel?.isTextBased()) return "Failed: the channel for ideas isn't there.";
  const idea: Idea = { id: ctx.now().getTime().toString(36), at: ctx.now().getTime(), name: full, by, state: "open", decidedBy: null, lines: [], from: null, said: false };
  while (all.some((i) => i.id === idea.id)) idea.id += "0";
  save(ctx, [...all, idea]); // first, so two at once can't both pass
  try {
    await channel.send(cardOf(ctx, idea));
  } catch (err) {
    save(ctx, ideas(ctx).filter((i) => i.id !== idea.id));
    throw err;
  }
  ctx.log(`drinks: ${full}, asked for by ${by}`);
  return `Put up for a decision in <#${order.suggest.channelId}>: "${full}". ${mayDecide(ctx, by) ? "The person asking may decide it: tell them to press ✅ on the card there." : "A Café Owner or one of the deciding roles has to say yes."} Then it's on the menu from tomorrow. Nothing is decided yet.`;
}

const Lines = z.object({ lines: z.array(z.string()) });
/** What's said when it's ordered: written by the AI, checked, and plain ones when it can't. */
async function linesFor(ctx: Ctx, name: string): Promise<string[]> {
  const s = ctx.config().order.suggest;
  const plain = s.lines.map((l) => fill(l, { drink: name, for: "{for}" }));
  const examples = Object.values(ctx.config().order.menu).flatMap((l) => l.slice(0, 1)).slice(0, 7);
  try {
    const { lines } = await writeJson(ctx, "drink lines", Lines, `A drink or dish was added to the café's menu. Write 12 lines, one of which is posted when it's ordered. Each is under 100 characters, has {for} exactly once (the person who gets it), and starts with its emoji. For a dish, joke about eating, not drinking. Dry and surprising, 12 different jokes; mostly Vietnamese with a little English, in the voice of the examples, not in yours. No insults, nothing about looks, family or illness.\nExamples:\n${examples.join("\n")}`, `Added: ${name}`);
    const good = [...new Set(lines.map((l) => l.replace(/\s+/g, " ").trim()))].filter((l) => l.length <= 160 && l.split("{for}").length === 2 && !/@|https?:|<[#&]/.test(l));
    if (good.length >= 4) return good.slice(0, 12);
    ctx.log(`drinks: only ${good.length} usable lines for ${name}`);
  } catch (err) {
    ctx.log(`drinks: no lines for ${name}: ${(err as Error).message}`);
  }
  return plain;
}

export const drinks: Feature = {
  name: "drinks",

  button: {
    prefix: "drink",
    async run(ctx, i: ButtonInteraction, value) {
      const s = ctx.config().order.suggest;
      const [what, id] = value.split(":");
      const only = (content: string) => i.reply({ content, flags: MessageFlags.Ephemeral });
      if (!mayDecide(ctx, i.user.id)) return void (await only(s.notYours));
      const all = ideas(ctx);
      const idea = all.find((x) => x.id === id);
      if (!idea || !(what === "off" ? idea.state === "yes" : (what === "yes" || what === "no") && idea.state === "open")) {
        // Decided already, but this card doesn't show it: an earlier press may have failed halfway.
        await (idea && idea.state !== "open" ? i.update(cardOf(ctx, idea)) : only(s.done));
        return;
      }
      idea.state = what as Idea["state"];
      idea.decidedBy = i.user.id;
      if (what === "yes") {
        idea.from = dayKey(new Date(ctx.now().getTime() + 86_400_000), ctx.config().timeZone);
        idea.lines = s.lines.map((l) => fill(l, { drink: idea.name, for: "{for}" }));
      }
      save(ctx, all); // before anything slow: a second press finds it decided
      ctx.log(`drinks: ${idea.name}: ${what}, by ${i.user.username}`);
      // What was decided stands even if the card can't be redrawn; the next press on it draws it again.
      await i.update(cardOf(ctx, idea)).catch((err) => ctx.log(`drinks: the card didn't change: ${(err as Error).message}`));
      if (what === "off") await register(ctx);
      if (what !== "yes") return;
      const lines = await linesFor(ctx, idea.name);
      const now = ideas(ctx);
      const kept = now.find((x) => x.id === id);
      if (kept) {
        kept.lines = lines;
        save(ctx, now);
      }
    },
  },

  async everyMinute(ctx) {
    const { order } = ctx.config();
    if (!order.enabled) return;
    const all = ideas(ctx);
    const fresh = all.filter((i) => i.state === "yes" && !i.said && i.from !== null && i.from <= today(ctx));
    if (fresh.length === 0 && !ctx.store.get(STALE)) return;
    if (!(await register(ctx)) || fresh.length === 0) return;
    // Read again: someone may have pressed something meanwhile.
    const now = ideas(ctx);
    for (const i of now) if (fresh.some((f) => f.id === i.id)) i.said = true;
    save(ctx, now);
    if (!order.suggest.enabled) return;
    const channel = ctx.guild().channels.cache.get(order.suggest.channelId);
    if (channel?.isTextBased()) await channel.send({ content: cut(fill(order.suggest.onMenu, { drinks: fresh.map((i) => `**${i.name}** (<@${i.by}>)`).join(", ") }), 2000), allowedMentions: { parse: [] } });
  },
};
