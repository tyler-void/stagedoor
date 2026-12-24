// "Best brews": a message that collects enough ☕ reactions is copied to a hall-of-fame channel.
// The copy keeps its reaction count up to date; it isn't removed if reactions are taken back.

import { EmbedBuilder, Events, type Message, type MessageReaction, type PartialMessageReaction } from "discord.js";
import { inScope } from "../config.ts";
import type { Ctx, Feature } from "../context.ts";
import { loadVisible } from "../visibility.ts";

function post(message: Message, count: number, emoji: string) {
  const image = message.attachments.find((a) => a.contentType?.startsWith("image/"));
  const embed = new EmbedBuilder()
    .setColor(0xc27c4e)
    .setAuthor({ name: message.member?.displayName ?? message.author.username, iconURL: message.author.displayAvatarURL() })
    .setDescription(`${message.content.slice(0, 3900) || "*(no text)*"}\n\n[Jump to the message](${message.url})`)
    .setTimestamp(message.createdAt);
  if (image) embed.setImage(image.url);
  return { content: `${emoji} **${count}** · <#${message.channelId}>`, embeds: [embed], allowedMentions: { parse: [] } };
}

async function onReaction(ctx: Ctx, reaction: MessageReaction | PartialMessageReaction) {
  const c = ctx.config().bestBrews;
  if (!c.enabled || reaction.message.guildId !== ctx.config().guildId || reaction.message.channelId === c.channelId) return;
  if (!inScope(ctx.config(), reaction.message.channelId, "parentId" in reaction.message.channel ? reaction.message.channel.parentId : null)) return;
  if (reaction.emoji.name !== c.emoji) return;
  try {
    if (reaction.partial) await reaction.fetch();
    if (reaction.message.partial) await reaction.message.fetch();
  } catch {
    return; // the message is gone
  }
  const message = reaction.message as Message;
  if (message.author.bot) return;
  const count = reaction.count ?? 0;
  const board = ctx.guild().channels.cache.get(c.channelId);
  if (!board?.isTextBased()) return;
  const postId = ctx.store.brewPost(message.id);
  if (postId) {
    const existing = await board.messages.fetch(postId).catch(() => null);
    if (existing) await existing.edit(post(message, count, c.emoji));
    return;
  }
  if (count < c.threshold) return;
  // The board is no way out of a private channel: its readers must be able to read the original.
  if (!(await loadVisible(ctx, board.id)).has(message.channelId)) return;
  if (ctx.store.brewPost(message.id)) return; // another reaction got here meanwhile
  const sent = await board.send(post(message, count, c.emoji));
  ctx.store.setBrewPost(message.id, sent.id);
  ctx.log(`bestBrews: ${message.author.username}'s message made the board with ${count}`);
}

export const bestBrews: Feature = {
  name: "bestBrews",
  attach(ctx) {
    const handle = (reaction: MessageReaction | PartialMessageReaction) =>
      onReaction(ctx, reaction).catch((err) => ctx.log(`bestBrews: ${(err as Error).message}`));
    ctx.client.on(Events.MessageReactionAdd, handle);
    ctx.client.on(Events.MessageReactionRemove, handle);
  },
};
