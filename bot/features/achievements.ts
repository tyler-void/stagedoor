// Achievements: badges for voice and chat habits (Night Owl, Marathon, Ride or Die...). Checked when
// someone earns beans, announced once when earned, listed by /achievements.

import { EmbedBuilder, SlashCommandBuilder } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { ACHIEVEMENTS, type AchievementStats, dayKey, daysBetween, fill } from "../logic.ts";
import { t } from "../words.ts";

function statsOf(ctx: Ctx, userId: string): AchievementStats {
  const c = ctx.config();
  const today = dayKey(ctx.now(), c.timeZone);
  const all = ctx.store.totals(userId, "0000-00-00");
  const last = ctx.store.lastDayBefore(userId, today);
  return {
    nightSecondsToday: ctx.store.nightSeconds(userId, today),
    sessionMs: ctx.store.currentSessionMs(userId, ctx.now().getTime() - 120_000),
    companions: ctx.store.companions(userId),
    voiceSecondsAllTime: all.voiceSeconds,
    messagesAllTime: all.messages,
    streak: ctx.store.checkin(userId).streak,
    // Only a member who was really active today, after a gap, has come back.
    daysAway: last && all.lastDay === today ? daysBetween(last, today) : null,
  };
}

export async function checkAchievements(ctx: Ctx, userIds: Iterable<string>) {
  const c = ctx.config();
  if (!c.achievements.enabled) return;
  const guild = ctx.guild();
  for (const userId of userIds) {
    const member = guild.members.cache.get(userId);
    if (!member || member.user.bot) continue;
    const s = statsOf(ctx, userId);
    for (const a of ACHIEVEMENTS) {
      if (!a.earned(s) || !ctx.store.award(userId, a.key, ctx.now().getTime())) continue;
      ctx.log(`achievement: ${member.user.username} · ${a.key}`);
      const channelId = c.achievements.channelId ?? c.beans.announceChannelId;
      const channel = channelId ? guild.channels.cache.get(channelId) : null;
      if (!channel?.isTextBased()) continue;
      const partner = s.companions[0] ? `<@${s.companions[0].userId}>` : t(c, "someone");
      const line = fill(t(c, a.line), { user: `${member}`, partner, days: String(s.daysAway ?? "") });
      await channel
        .send({ content: t(c, "🏅 **{badge}** unlocked! {line}", { badge: a.name, line }), allowedMentions: { users: [member.id] } })
        .catch((err) => ctx.log(`achievement: ${(err as Error).message}`));
    }
  }
}

export const achievements: Feature = {
  name: "achievements",

  commands(config) {
    if (!config.achievements.enabled) return [];
    return [
      new SlashCommandBuilder()
        .setName("achievements")
        .setDescription(t(config, "Café badges: earned and still to get"))
        .addUserOption((o) => o.setName("member").setDescription(t(config, "Someone else's instead")))
        .toJSON(),
    ];
  },

  command: {
    async achievements(ctx, i) {
      const user = i.options.getUser("member") ?? i.user;
      const earned = new Map(ctx.store.achievements(user.id).map((a) => [a.key, a.at]));
      const lines = ACHIEVEMENTS.map((a) => {
        const at = earned.get(a.key);
        return at ? `**${a.name}** · <t:${Math.floor(at / 1000)}:d>` : `🔒 ~~${a.name.replace(/^\S+\s/, "")}~~ · ${t(ctx.config(), a.hint)}`;
      });
      await i.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0xc27c4e)
            .setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL() })
            .setTitle(t(ctx.config(), "🏅 {n} of {all} badges", { n: earned.size, all: ACHIEVEMENTS.length }))
            .setDescription(lines.join("\n")),
        ],
      });
    },
  },
};
