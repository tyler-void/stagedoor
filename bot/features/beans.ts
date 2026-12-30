// Coffee beans: members earn them by talking (once a minute at most), by spending time in voice
// with other people, and by checking in each day. Beans in the last `windowDays` decide a member's
// café rank, a role the bot gives and takes away itself.

import { EmbedBuilder, Events, MessageFlags, SlashCommandBuilder } from "discord.js";
import { inScope } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { checkinBeans, countedVoice, dayKey, daysBefore, duration, fill, hourIn, isNight, nextRank, nextStreak, rankChanges, rankFor } from "../logic.ts";
import { t } from "../words.ts";
import { checkAchievements } from "./achievements.ts";
import { ladderLine } from "./nicknames.ts";

const lastEarned = new Map<string, number>();

/** Days the bot has been counting, from its first start (kept in the store). */
function watchedDays(ctx: Ctx): number {
  const since = ctx.store.get("beans.startedAt");
  return since ? (ctx.now().getTime() - Number(since)) / 86_400_000 : 0;
}

/** Brings members' rank roles in line with their beans in the window. */
export async function updateRanks(ctx: Ctx, userIds: Iterable<string>) {
  const c = ctx.config().beans;
  if (!c.enabled || c.ranks.length === 0) return;
  const guild = ctx.guild();
  const since = daysBefore(ctx.now(), ctx.config().timeZone, c.windowDays - 1);
  const demote = c.demote && watchedDays(ctx) >= c.windowDays;
  for (const userId of userIds) {
    const member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
    if (!member || member.user.bot) continue;
    const beans = ctx.store.totals(userId, since).beans;
    const target = rankFor(beans, c.ranks);
    const { add, remove } = rankChanges([...member.roles.cache.keys()], target, c.ranks, demote);
    if (add.length === 0 && remove.length === 0) continue;
    try {
      if (remove.length) await member.roles.remove(remove, "café rank");
      if (add.length) await member.roles.add(add, "café rank");
      ctx.log(`rank: ${member.user.username} → ${target?.name ?? "(none)"} (${beans} beans)`);
      if (add.length && target && c.announceChannelId) {
        const channel = guild.channels.cache.get(c.announceChannelId);
        if (channel?.isTextBased()) await channel.send({ content: t(ctx.config(), "🎉 {user} is now **{rank}**! ({beans} beans this month)", { user: `${member}`, rank: target.name, beans }), allowedMentions: { users: [member.id] } });
      }
    } catch (err) {
      ctx.log(`rank: couldn't update ${member.user.username}: ${(err as Error).message}`);
    }
  }
}

/**
 * Clocks someone in for today, by /checkin, a greeting to the bot or a drink they order: once a day,
 * whichever comes first. The words for it, or null when beans are off or they already are.
 */
export function clockIn(ctx: Ctx, userId: string): string | null {
  const c = ctx.config();
  if (!c.beans.enabled) return null;
  const today = dayKey(ctx.now(), c.timeZone);
  const before = ctx.store.checkin(userId);
  const streak = nextStreak(before.lastDay, before.streak, today);
  if (streak === null) return null;
  const earned = checkinBeans(streak, c.beans.checkinBase, c.beans.checkinStreakBonus);
  ctx.store.setCheckin(userId, today, streak);
  ctx.store.add(userId, today, { beans: earned }, ctx.guild().members.cache.get(userId)?.user.username);
  // The rank and badges follow; nobody has to wait for them.
  void updateRanks(ctx, [userId])
    .then(() => checkAchievements(ctx, [userId]))
    .catch((err) => ctx.log(`check-in: ${(err as Error).message}`));
  const say = c.beans.checkinTexts;
  return [say.done, streak > 1 && streak % 7 === 0 ? say.week : ""].filter(Boolean).map((l) => fill(l, { user: `<@${userId}>`, beans: String(earned), streak: String(streak) })).join(" ");
}

/**
 * Someone coming in and saying so: "con vô nha chú", "chào chú", "điểm danh". Read with its accents, since
 * "tối qua" (last night) isn't "tôi qua". A false hit only clocks in a person who's here anyway.
 */
export function greets(text: string): boolean {
  const said = text.normalize("NFC").toLowerCase();
  const has = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "u").test(said);
  const come = "vô|vo|vào|vao|dô|dzô|dzo|zô|zo|tới|toi|đến|den|ghé|ghe";
  return (
    has("hi+|hell?[oô]+|hey+|al[oô]+|a lô|hế lô|chào|chao|good morning|morning|good evening|gm|điểm danh|diem danh|check ?-?in|có mặt|co mat") ||
    has(`(?:con|em|cháu|chau|tao|tôi|toi|mình|minh|tui|t|anh|chị|chi) (?:mới |moi |vừa |vua |lại |lai |đã |da )?(?:${come})`) ||
    /^(con|em|cháu|tao|tui|t) (đây|nè|day|ne)(?!\p{L})/u.test(said) ||
    /^(con|em|cháu|tao|tui|t) qua (nha|nhe|nhé|rồi|roi|nè|ne|đây|day)(?!\p{L})/u.test(said) ||
    new RegExp(`^(?:${come}) (?:nha|nhe|nhé|rồi|roi|nè|ne|đây|day)(?!\\p{L})`, "u").test(said)
  );
}

export const beans: Feature = {
  name: "beans",

  commands(config) {
    if (!config.beans.enabled) return [];
    return [
      new SlashCommandBuilder()
        .setName("beans")
        .setDescription(t(config, "Your coffee beans, café rank and time at the café"))
        .addUserOption((o) => o.setName("member").setDescription(t(config, "Someone else's instead"))),
      new SlashCommandBuilder()
        .setName("leaderboard")
        .setDescription(t(config, "The café's most loyal customers"))
        .addStringOption((o) => o.setName("period").setDescription(t(config, "Which period (default: this week)")).addChoices({ name: t(config, "this week"), value: "7" }, { name: t(config, "this month"), value: "30" }, { name: t(config, "all time"), value: "all" })),
      new SlashCommandBuilder().setName("checkin").setDescription(t(config, "Clock in at the café: beans every day, more for a streak")),
    ].map((b) => b.toJSON());
  },

  command: {
    async beans(ctx, i) {
      const c = ctx.config();
      const user = i.options.getUser("member") ?? i.user;
      const window = ctx.store.totals(user.id, daysBefore(ctx.now(), c.timeZone, c.beans.windowDays - 1));
      const week = ctx.store.totals(user.id, daysBefore(ctx.now(), c.timeZone, 6));
      const all = ctx.store.totals(user.id, "0000-00-00");
      const rank = rankFor(window.beans, c.beans.ranks);
      const next = nextRank(window.beans, c.beans.ranks);
      const streak = ctx.store.checkin(user.id);
      const embed = new EmbedBuilder()
        .setColor(0x8b5a2b)
        .setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL() })
        .setTitle(`☕ ${rank?.name ?? t(c, "Walk-in customer")}`)
        .setDescription(next ? t(c, "**{beans}** beans in the last {days} days · {more} more for **{rank}**", { beans: window.beans, days: c.beans.windowDays, more: next.beans - window.beans, rank: next.name }) : t(c, "**{beans}** beans in the last {days} days · top rank!", { beans: window.beans, days: c.beans.windowDays }))
        .addFields(
          { name: t(c, "This week"), value: `${week.beans} beans · 🎙️ ${duration(week.voiceSeconds)} · 💬 ${week.messages}`, inline: false },
          { name: t(c, "All time"), value: `${all.beans} beans · 🎙️ ${duration(all.voiceSeconds)} · 💬 ${all.messages}`, inline: false },
          { name: t(c, "Check-in streak"), value: streak.lastDay ? t(c, streak.streak === 1 ? "🔥 {n} day (last: {day})" : "🔥 {n} days (last: {day})", { n: streak.streak, day: streak.lastDay }) : t(c, "never checked in: try /checkin"), inline: false },
        );
      const ladder = ladderLine(ctx, user.id);
      if (ladder) embed.addFields({ name: t(c, "🪜 Nickname ladder"), value: ladder, inline: false });
      await i.reply({ embeds: [embed] });
    },

    async leaderboard(ctx, i) {
      const c = ctx.config();
      const period = i.options.getString("period") ?? "7";
      const since = period === "all" ? "0000-00-00" : daysBefore(ctx.now(), c.timeZone, Number(period) - 1);
      const rows = ctx.store.leaderboard(since, 10);
      const medal = ["🥇", "🥈", "🥉"];
      const lines = rows.map((r, n) => `${medal[n] ?? `\`${n + 1}.\``} <@${r.userId}> · **${r.beans}** beans · 🎙️ ${duration(r.voiceSeconds)} · 💬 ${r.messages}`);
      const title = t(c, period === "all" ? "all time" : period === "7" ? "this week" : "this month");
      await i.reply({
        embeds: [new EmbedBuilder().setColor(0x8b5a2b).setTitle(t(c, "☕ Most loyal customers, {period}", { period: title })).setDescription(lines.join("\n") || t(c, "Nobody yet. The café just opened!"))],
        allowedMentions: { users: [] },
      });
    },

    async checkin(ctx, i) {
      const done = clockIn(ctx, i.user.id);
      const already = fill(ctx.config().beans.checkinTexts.already, { user: `${i.user}`, streak: String(ctx.store.checkin(i.user.id).streak) });
      await i.reply(done ? { content: done, allowedMentions: { parse: [] } } : { content: already, flags: MessageFlags.Ephemeral });
    },
  },

  attach(ctx) {
    ctx.client.on(Events.MessageCreate, async (message) => {
      const c = ctx.config();
      if (!c.beans.enabled || message.guildId !== c.guildId || message.author.bot || message.system) return;
      if (!inScope(c, message.channelId, "parentId" in message.channel ? message.channel.parentId : null)) return;
      const now = ctx.now();
      const cooledDown = now.getTime() - (lastEarned.get(message.author.id) ?? 0) >= c.beans.messageCooldownSeconds * 1000;
      if (cooledDown) lastEarned.set(message.author.id, now.getTime());
      ctx.store.add(message.author.id, dayKey(now, c.timeZone), { messages: 1, beans: cooledDown ? c.beans.perMessage : 0 }, message.author.username);
      if (cooledDown) {
        await updateRanks(ctx, [message.author.id]);
        await checkAchievements(ctx, [message.author.id]);
      }
    });
  },

  async sync(ctx) {
    if (ctx.config().beans.enabled && !ctx.store.get("beans.startedAt")) ctx.store.set("beans.startedAt", String(ctx.now().getTime()));
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    const guild = ctx.guild();
    if (c.voice.enabled) {
      const ignore = new Set([...c.voice.ignoreChannels, ...(guild.afkChannelId ? [guild.afkChannelId] : [])]);
      const seats = guild.voiceStates.cache
        .filter((s) => s.channelId !== null)
        .map((s) => ({ userId: s.id, channelId: s.channelId as string, bot: Boolean(s.member?.user.bot), deaf: Boolean(s.selfDeaf || s.serverDeaf) }));
      const counted = countedVoice(seats, c.voice.minHumans, ignore);
      const now = ctx.now();
      const day = dayKey(now, c.timeZone);
      const night = isNight(hourIn(now, c.timeZone));
      const channelOf = new Map(seats.map((s) => [s.userId, s.channelId]));
      for (const userId of counted) {
        const member = guild.members.cache.get(userId);
        ctx.store.add(userId, day, { voiceSeconds: 60, beans: c.beans.enabled ? c.beans.perVoiceMinute : 0 }, member?.user.username); // usernames, like messages: nicknames can change daily
        if (night) ctx.store.addNight(userId, day, 60);
        ctx.store.extendSession(userId, now.getTime());
      }
      // Who sat with whom: every pair counted in the same channel this minute.
      for (let i = 0; i < counted.length; i++) {
        for (let j = i + 1; j < counted.length; j++) {
          const [a, b] = [counted[i] as string, counted[j] as string];
          if (channelOf.get(a) === channelOf.get(b)) ctx.store.addPair(a, b, day, 60);
        }
      }
      await updateRanks(ctx, counted);
      await checkAchievements(ctx, counted);
    }
    // Once an hour, everyone who holds a rank or has beans in the window, so ranks fall as days pass.
    if (ctx.now().getMinutes() === 0 && c.beans.enabled) {
      const since = daysBefore(ctx.now(), c.timeZone, c.beans.windowDays - 1);
      const rankRoles = new Set(c.beans.ranks.map((r) => r.roleId));
      const holders = guild.members.cache.filter((m) => m.roles.cache.some((r) => rankRoles.has(r.id))).map((m) => m.id);
      await updateRanks(ctx, new Set([...holders, ...ctx.store.leaderboard(since).map((r) => r.userId)]));
    }
  },
};
