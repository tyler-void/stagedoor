// The café's front of house: a greeting for each new member, /order for a drink, and a customer
// of the day picked each morning from the people who were around that week.

import { Events, SlashCommandBuilder } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, daysBefore, fill, hourIn, pick } from "../logic.ts";

async function pickCustomerOfTheDay(ctx: Ctx) {
  const c = ctx.config().customerOfTheDay;
  const guild = ctx.guild();
  const today = dayKey(ctx.now(), ctx.config().timeZone);
  const previous = ctx.store.get("cotd.userId");
  const active = ctx.store
    .leaderboard(daysBefore(ctx.now(), ctx.config().timeZone, c.activeDays - 1))
    .map((r) => r.userId)
    .filter((id) => id !== previous && guild.members.cache.has(id) && !guild.members.cache.get(id)?.user.bot);
  ctx.store.set("cotd.day", today); // once a day, even if nobody qualifies
  const winnerId = pick(active);
  const role = guild.roles.cache.get(c.roleId);
  if (!role) {
    ctx.log(`cotd: role ${c.roleId} not found`);
    return;
  }
  for (const m of role.members.values()) await m.roles.remove(role, "customer of the day: a new day").catch(() => {});
  if (!winnerId) return;
  const winner = guild.members.cache.get(winnerId);
  if (!winner) return;
  await winner.roles.add(role, "customer of the day");
  ctx.store.set("cotd.userId", winnerId);
  const channel = guild.channels.cache.get(c.channelId);
  if (channel?.isTextBased()) await channel.send({ content: fill(pick(c.lines) ?? "", { user: `${winner}`, role: role.name }), allowedMentions: { users: [winnerId] } });
  ctx.log(`cotd: ${winner.user.username}`);
}

export const cafe: Feature = {
  name: "cafe",

  commands(config) {
    if (!config.order.enabled) return [];
    const drinks = Object.keys(config.order.menu);
    return [
      new SlashCommandBuilder()
        .setName("order")
        .setDescription("Order a drink at the café")
        .addStringOption((o) =>
          o
            .setName("drink")
            .setDescription("What you'd like")
            .setRequired(true)
            .addChoices(...drinks.map((d) => ({ name: d, value: d }))),
        )
        .addUserOption((o) => o.setName("for").setDescription("Buy it for someone"))
        .toJSON(),
    ];
  },

  command: {
    async order(ctx, i) {
      const menu = ctx.config().order.menu;
      const drink = i.options.getString("drink", true);
      const forUser = i.options.getUser("for");
      const line = pick(menu[drink] ?? []) ?? "☕ Here you go: one {drink}.";
      const text = fill(line, { drink, user: `${i.user}`, for: forUser ? `${forUser}` : `${i.user}` });
      await i.reply({ content: forUser ? `${text}\n-# 🎁 a treat from ${i.user}` : text, allowedMentions: { users: forUser ? [forUser.id] : [] } });
    },
  },

  attach(ctx) {
    ctx.client.on(Events.GuildMemberAdd, async (member) => {
      const c = ctx.config();
      if (!c.greeter.enabled || member.guild.id !== c.guildId || member.user.bot) return;
      const channel = member.guild.channels.cache.get(c.greeter.channelId);
      if (!channel?.isTextBased()) return;
      const line = fill(pick(c.greeter.lines) ?? "", { user: `${member}`, name: member.displayName, server: member.guild.name, count: String(member.guild.memberCount) });
      await channel.send({ content: line, allowedMentions: { users: [member.id] } }).catch((err) => ctx.log(`greeter: ${(err as Error).message}`));
    });
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    if (!c.customerOfTheDay.enabled) return;
    if (hourIn(ctx.now(), c.timeZone) < c.customerOfTheDay.hour) return;
    if (ctx.store.get("cotd.day") === dayKey(ctx.now(), c.timeZone)) return;
    await pickCustomerOfTheDay(ctx);
  },
};
