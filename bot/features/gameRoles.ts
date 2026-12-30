// "Pick your games": one message with a button per game role. Pressing one gives you the role (so
// you get pinged for that game); pressing it again takes it away. The bot keeps the message up to
// date with the settings, editing it rather than posting a new one.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { t } from "../words.ts";

function messageBody(ctx: Ctx) {
  const c = ctx.config().gameRoles;
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  c.roles.forEach((r, n) => {
    if (n % 5 === 0) rows.push(new ActionRowBuilder<ButtonBuilder>());
    const button = new ButtonBuilder().setCustomId(`game:${r.roleId}`).setLabel(r.label).setStyle(ButtonStyle.Secondary);
    if (r.emoji) button.setEmoji(r.emoji);
    (rows.at(-1) as ActionRowBuilder<ButtonBuilder>).addComponents(button);
  });
  const embed = new EmbedBuilder()
    .setColor(0x8b5a2b)
    .setTitle(c.title)
    .setDescription([c.description, "", ...c.roles.map((r) => `${r.emoji ?? "•"} **${r.label}**: <@&${r.roleId}>`)].join("\n"));
  return { embeds: [embed], components: rows };
}

export const gameRoles: Feature = {
  name: "gameRoles",

  async sync(ctx) {
    const c = ctx.config().gameRoles;
    if (!c.enabled) return;
    const channel = ctx.guild().channels.cache.get(c.channelId);
    if (!channel?.isTextBased()) {
      ctx.log(`gameRoles: channel ${c.channelId} isn't a text channel the bot can see`);
      return;
    }
    const body = messageBody(ctx);
    const savedId = ctx.store.get(`gameRoles.message.${c.channelId}`);
    let existing = savedId ? await channel.messages.fetch(savedId).catch(() => null) : null;
    if (!existing) {
      // Its own picker from before (a new database, or another copy of the bot): reuse it, don't post twice.
      const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
      existing =
        recent?.find((m) => m.author.id === ctx.client.user.id && m.components.some((row) => "components" in row && row.components.some((b) => "customId" in b && b.customId?.startsWith("game:")))) ?? null;
      if (existing) ctx.store.set(`gameRoles.message.${c.channelId}`, existing.id);
    }
    if (existing) {
      await existing.edit(body);
    } else {
      const sent = await channel.send(body);
      ctx.store.set(`gameRoles.message.${c.channelId}`, sent.id);
      ctx.log(`gameRoles: posted the picker in #${"name" in channel ? channel.name : c.channelId}`);
    }
  },

  button: {
    prefix: "game",
    async run(ctx, i, roleId) {
      const c = ctx.config().gameRoles;
      const entry = c.roles.find((r) => r.roleId === roleId);
      const member = await ctx.guild().members.fetch(i.user.id);
      if (!c.enabled || !entry) {
        await i.reply({ content: t(ctx.config(), "That game isn't on the list any more."), flags: MessageFlags.Ephemeral });
        return;
      }
      const had = member.roles.cache.has(roleId);
      try {
        if (had) await member.roles.remove(roleId, "game role picker");
        else await member.roles.add(roleId, "game role picker");
        await i.reply({ content: t(ctx.config(), had ? "Removed {game}: no more pings for it." : "Added {game}: you'll be pinged with {role}.", { game: `${entry.emoji ?? ""} **${entry.label}**`, role: `<@&${roleId}>` }), flags: MessageFlags.Ephemeral });
      } catch (err) {
        ctx.log(`gameRoles: couldn't change ${entry.label} for ${i.user.username}: ${(err as Error).message}`);
        await i.reply({ content: t(ctx.config(), "The bot couldn't change that role (it may be above the bot's own). Ask a Café Owner."), flags: MessageFlags.Ephemeral });
      }
    },
  },
};
