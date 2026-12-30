// Café Wrapped: once a week (Sunday night by default), the week in review: hours in voice, the best
// duo, the night owl, the longest session, the chattiest, streaks, new badges, and the week in
// Valorant from daily-drip's match log. With the AI on, the barista adds a few lines about it.
// /wrapped shows the week so far, without the AI lines.

import { EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { aiReady, writeText } from "../ai.ts";
import type { Ctx, Feature } from "../context.ts";
import { ACHIEVEMENTS, dayKey, daysBefore, duration, hourIn } from "../logic.ts";
import { t } from "../words.ts";
import type { BotConfig } from "../config.ts";
import { scarfFile, weekScarf } from "./scarf.ts";
import { tableFile, weekTable } from "./table.ts";

interface Week {
  from: string;
  to: string;
  members: number;
  voiceSeconds: number;
  messages: number;
  topVoice: { userId: string; seconds: number }[];
  duo: { a: string; b: string; seconds: number } | null;
  nightOwl: { userId: string; seconds: number } | null;
  longest: { userId: string; ms: number } | null;
  chattiest: { userId: string; messages: number } | null;
  streak: { userId: string; streak: number } | null;
  badges: { userId: string; name: string }[];
  valorant: {
    games: number;
    wins: number;
    losses: number;
    topAgent: string | null;
    bestGame: { riotName: string | null; agent: string; map: string; acs: number; kda: string } | null;
    players: { riotName: string; games: number; wins: number }[];
  } | null;
}

function weekOf(ctx: Ctx): Week {
  const tz = ctx.config().timeZone;
  const now = ctx.now();
  const since = daysBefore(now, tz, 6);
  const sinceMs = Date.parse(`${since}T00:00:00Z`) - 14 * 3_600_000; // generous: covers any time zone's midnight
  const board = ctx.store.voiceBoard(since);
  const active = board.filter((r) => r.voiceSeconds > 0 || r.messages > 0);
  const night = [...board].sort((a, b) => b.nightSeconds - a.nightSeconds)[0];
  const chatty = [...board].sort((a, b) => b.messages - a.messages)[0];
  const longest = ctx.store.longestSessions(sinceMs, 1)[0];
  const duo = ctx.store.topPairs(since, 1)[0];
  const streak = ctx.store.topStreaks(daysBefore(now, tz, 1), 1)[0];
  const names = new Map(ACHIEVEMENTS.map((a) => [a.key, a.name]));
  const matches = ctx.config().valorant.enabled ? ctx.store.matchesSince(sinceMs) : [];
  let valorant: Week["valorant"] = null;
  if (matches.length) {
    const games = new Set(matches.map((m) => m.matchId)).size;
    const agents = new Map<string, number>();
    const players = new Map<string, { games: number; wins: number }>();
    for (const m of matches) {
      agents.set(m.agent, (agents.get(m.agent) ?? 0) + 1);
      const p = players.get(m.riotName ?? "?") ?? { games: 0, wins: 0 };
      p.games++;
      if (m.result === "win") p.wins++;
      players.set(m.riotName ?? "?", p);
    }
    const best = [...matches].filter((m) => m.acs !== null).sort((a, b) => (b.acs ?? 0) - (a.acs ?? 0))[0];
    valorant = {
      games,
      wins: matches.filter((m) => m.result === "win").length,
      losses: matches.filter((m) => m.result === "loss").length,
      topAgent: [...agents.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      bestGame: best ? { riotName: best.riotName, agent: best.agent, map: best.map, acs: best.acs ?? 0, kda: `${best.kills}/${best.deaths}/${best.assists}` } : null,
      players: [...players.entries()].map(([riotName, p]) => ({ riotName, ...p })).sort((a, b) => b.games - a.games),
    };
  }
  return {
    from: since,
    to: dayKey(now, tz),
    members: active.length,
    voiceSeconds: board.reduce((s, r) => s + r.voiceSeconds, 0),
    messages: board.reduce((s, r) => s + r.messages, 0),
    topVoice: board.filter((r) => r.voiceSeconds > 0).slice(0, 3).map((r) => ({ userId: r.userId, seconds: r.voiceSeconds })),
    duo: duo && duo.seconds > 0 ? duo : null,
    nightOwl: night && night.nightSeconds > 0 ? { userId: night.userId, seconds: night.nightSeconds } : null,
    longest: longest && longest.ms > 0 ? { userId: longest.userId, ms: longest.ms } : null,
    chattiest: chatty && chatty.messages > 0 ? { userId: chatty.userId, messages: chatty.messages } : null,
    streak: streak && streak.streak > 1 ? streak : null,
    badges: ctx.store.achievementsSince(sinceMs).map((b) => ({ userId: b.userId, name: names.get(b.key) ?? b.key })),
    valorant,
  };
}

function embedOf(c: BotConfig, week: Week, comment: string | null, sneak: boolean): EmbedBuilder {
  const u = (id: string) => `<@${id}>`;
  const medal = ["🥇", "🥈", "🥉"];
  const embed = new EmbedBuilder()
    .setColor(0xc27c4e)
    .setTitle(t(c, sneak ? "☕ Café Wrapped: the week so far" : "☕ Café Wrapped: your week at the café"))
    .setDescription(
      [
        comment,
        t(c, "**{n}** customers · 🎙️ **{voice}** in voice · 💬 **{messages}** messages", { n: week.members, voice: duration(week.voiceSeconds), messages: week.messages }),
        `-# ${week.from} → ${week.to}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
  if (week.topVoice.length) embed.addFields({ name: t(c, "🎙️ Most time at the café"), value: week.topVoice.map((t, n) => `${medal[n]} ${u(t.userId)} · ${duration(t.seconds)}`).join("\n") });
  const awards = [
    week.duo && t(c, "🤝 **Best duo:** {a} & {b} · {time} together", { a: u(week.duo.a), b: u(week.duo.b), time: duration(week.duo.seconds) }),
    week.nightOwl && t(c, "🦉 **Night owl:** {user} · {time} after midnight", { user: u(week.nightOwl.userId), time: duration(week.nightOwl.seconds) }),
    week.longest && t(c, "🏃 **Longest session:** {user} · {time} straight", { user: u(week.longest.userId), time: duration(Math.round(week.longest.ms / 1000)) }),
    week.chattiest && t(c, "💬 **Chattiest:** {user} · {n} messages", { user: u(week.chattiest.userId), n: week.chattiest.messages }),
    week.streak && t(c, "🔥 **Longest streak:** {user} · {n} days", { user: u(week.streak.userId), n: week.streak.streak }),
  ].filter(Boolean);
  if (awards.length) embed.addFields({ name: t(c, "🏆 This week's awards"), value: awards.join("\n") });
  if (week.valorant) {
    const v = week.valorant;
    const lines = [
      `${t(c, "**{n}** games · {w}W {l}L", { n: v.games, w: v.wins, l: v.losses })}${v.topAgent ? ` · ${t(c, "most played: {agent}", { agent: v.topAgent })}` : ""}`,
      v.bestGame && t(c, "⭐ Best game: **{player}** on {agent}, {map} · {kda} · ACS {acs}", { player: v.bestGame.riotName ?? "?", agent: v.bestGame.agent, map: v.bestGame.map, kda: v.bestGame.kda, acs: v.bestGame.acs }),
      v.players.slice(0, 5).map((p) => t(c, "{player}: {n} games, {w} wins", { player: p.riotName, n: p.games, w: p.wins })).join(" · "),
    ].filter(Boolean);
    embed.addFields({ name: t(c, "🎯 The week in Valorant"), value: lines.join("\n").slice(0, 1024) });
  }
  if (week.badges.length) embed.addFields({ name: t(c, "🏅 New badges"), value: week.badges.slice(0, 15).map((b) => `${u(b.userId)} ${b.name}`).join("\n").slice(0, 1024) });
  return embed;
}

/** A few lines from the barista about the week, with names instead of IDs; null if the AI isn't available. */
async function commentOn(ctx: Ctx, week: Week): Promise<string | null> {
  if (!aiReady(ctx)) return null;
  const guild = ctx.guild();
  const name = (id: string) => guild.members.cache.get(id)?.displayName ?? ctx.store.totals(id, "0000-00-00").name ?? "someone";
  const facts = {
    customers: week.members,
    voiceHours: Math.round(week.voiceSeconds / 360) / 10,
    messages: week.messages,
    mostVoice: week.topVoice.map((t) => ({ name: name(t.userId), hours: Math.round(t.seconds / 360) / 10 })),
    bestDuo: week.duo && { names: [name(week.duo.a), name(week.duo.b)], hoursTogether: Math.round(week.duo.seconds / 360) / 10 },
    nightOwl: week.nightOwl && { name: name(week.nightOwl.userId), hoursAfterMidnight: Math.round(week.nightOwl.seconds / 360) / 10 },
    longestSession: week.longest && { name: name(week.longest.userId), hours: Math.round(week.longest.ms / 360_000) / 10 },
    chattiest: week.chattiest && { name: name(week.chattiest.userId), messages: week.chattiest.messages },
    valorant: week.valorant,
    newBadges: week.badges.map((b) => ({ name: name(b.userId), badge: b.name })),
  };
  try {
    return await writeText(
      ctx,
      "wrapped",
      "Write the opening of this week's Café Wrapped, the server's weekly recap: 2 or 3 short, playful sentences that tease the people in the facts by name (friendly roasting, never mean). Use only the facts given; don't make up numbers. No headings, no lists, at most 2 emoji.",
      JSON.stringify(facts),
    );
  } catch (err) {
    ctx.log(`wrapped: no comment: ${(err as Error).message}`);
    return null;
  }
}

export const wrapped: Feature = {
  name: "wrapped",

  commands(config) {
    if (!config.wrapped.enabled) return [];
    return [new SlashCommandBuilder().setName("wrapped").setDescription(t(config, "Café Wrapped: the week so far")).toJSON()];
  },

  command: {
    async wrapped(ctx, i) {
      await i.reply({ embeds: [embedOf(ctx.config(), weekOf(ctx), null, true)], allowedMentions: { parse: [] } });
    },
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    if (!c.wrapped.enabled) return;
    const now = ctx.now();
    const weekday = new Date(`${dayKey(now, c.timeZone)}T12:00:00Z`).getUTCDay();
    if (weekday !== c.wrapped.weekday || hourIn(now, c.timeZone) < c.wrapped.hour) return;
    const today = dayKey(now, c.timeZone);
    if (ctx.store.get("wrapped.day") === today) return;
    ctx.store.set("wrapped.day", today);
    const channel = ctx.guild().channels.cache.get(c.wrapped.channelId);
    if (!channel?.isTextBased()) {
      ctx.log(`wrapped: channel ${c.wrapped.channelId} not found`);
      return;
    }
    const week = weekOf(ctx);
    if (week.members === 0) return; // a silent week gets no recap
    const comment = await commentOn(ctx, week);
    const embed = embedOf(c, week, comment, false);
    // The picture: the week's table, or the scarf where there's no table. Without one, the words go out as they are.
    const table = c.table.enabled ? await weekTable(ctx, { finished: true }).catch((err) => void ctx.log(`wrapped: no table: ${(err as Error).message}`)) : null;
    if (table) embed.setImage("attachment://table.png").addFields({ name: t(c, "☕ This week's table"), value: table.text.slice(0, 1024) });
    const scarf = !c.table.enabled && c.scarf.enabled ? weekScarf(ctx) : null;
    if (scarf) embed.setImage("attachment://scarf.png").addFields({ name: t(c, "🧶 This week's scarf"), value: scarf.text.slice(0, 1024) });
    await channel.send({ embeds: [embed], files: table ? [tableFile(table)] : scarf ? [scarfFile(ctx, scarf)] : [], allowedMentions: { parse: [] } });
    ctx.log("wrapped: posted");
  },
};
