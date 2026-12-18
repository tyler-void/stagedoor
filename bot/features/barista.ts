// The barista remembers: the server's messages are kept in a local full-text index (on this server
// only, never sent anywhere by themselves), and /ask finds the snippets that best match a question
// and has a small Claude model answer from them, citing its sources. Only the question and those
// snippets are sent to the model. /forget-me deletes a member's messages from the index and stops
// keeping them; /remember-me undoes that.

import { ChannelType, EmbedBuilder, Events, type Message, MessageFlags, type PartialMessage, SlashCommandBuilder } from "discord.js";
import { AiUnavailable, aiReady, writeText } from "../ai.ts";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, searchQuery } from "../logic.ts";

const asked = new Map<string, number[]>();
let backfilling = false;

/** The words of a message, its embeds included (daily-drip's posts are mostly embeds). */
function textOf(m: Message): string {
  const parts = [m.content];
  for (const e of m.embeds) {
    parts.push(e.title ?? "", e.description ?? "", ...e.fields.map((f) => `${f.name}: ${f.value}`), e.footer?.text ?? "");
  }
  return parts.filter(Boolean).join("\n").trim().slice(0, 2000);
}

function keepable(ctx: Ctx, m: Message): boolean {
  const c = ctx.config();
  if (!c.ai.enabled || !c.ai.index.enabled || m.guildId !== c.guildId || m.system) return false;
  if (m.author.bot && !c.ai.index.includeBots.includes(m.author.id)) return false;
  if (c.ai.index.excludeChannels.includes(m.channelId)) return false;
  const channel = m.channel;
  const parentId = "parentId" in channel ? channel.parentId : null;
  if (parentId && c.ai.index.excludeChannels.includes(parentId)) return false;
  if ("nsfw" in channel && channel.nsfw) return false;
  return !ctx.store.isOptedOut(m.author.id);
}

function keep(ctx: Ctx, m: Message) {
  if (!keepable(ctx, m)) return;
  const content = textOf(m);
  if (content.length < 3) return;
  ctx.store.indexMessage({ messageId: m.id, channelId: m.channelId, authorId: m.author.id, author: m.member?.displayName ?? m.author.username, at: m.createdTimestamp, content });
}

/** Once: the last messages of every channel the bot can read, so /ask knows some history from day one. */
async function backfill(ctx: Ctx) {
  const c = ctx.config();
  if (!c.ai.enabled || !c.ai.index.enabled || backfilling || ctx.store.get("index.backfilled")) return;
  backfilling = true;
  let total = 0;
  const since = ctx.now().getTime() - c.ai.index.keepDays * 86_400_000;
  for (const channel of ctx.guild().channels.cache.values()) {
    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) continue;
    if (c.ai.index.excludeChannels.includes(channel.id) || (channel.parentId && c.ai.index.excludeChannels.includes(channel.parentId)) || channel.nsfw) continue;
    let before: string | undefined;
    let count = 0;
    try {
      while (count < c.ai.index.backfillPerChannel) {
        const page = await channel.messages.fetch({ limit: 100, before });
        if (page.size === 0) break;
        for (const m of page.values()) if (m.createdTimestamp >= since) keep(ctx, m);
        count += page.size;
        before = page.last()?.id;
        if ((page.last()?.createdTimestamp ?? 0) < since) break;
      }
    } catch (err) {
      ctx.log(`index: skipped #${channel.name}: ${(err as Error).message}`);
    }
    total += count;
  }
  ctx.store.set("index.backfilled", new Date().toISOString());
  ctx.log(`index: backfilled ${total} messages; ${ctx.store.indexedCount()} kept`);
}

function underLimit(ctx: Ctx, userId: string): boolean {
  const hourAgo = ctx.now().getTime() - 3_600_000;
  const times = (asked.get(userId) ?? []).filter((t) => t > hourAgo);
  if (times.length >= ctx.config().ai.ask.perUserPerHour) return false;
  times.push(ctx.now().getTime());
  asked.set(userId, times);
  return true;
}

export const barista: Feature = {
  name: "barista",

  commands(config) {
    if (!config.ai.enabled) return [];
    const out = [];
    if (config.ai.ask.enabled) {
      out.push(
        new SlashCommandBuilder()
          .setName("ask")
          .setDescription("Ask the barista: answers from the server's chat history and Valorant matches")
          .addStringOption((o) => o.setName("question").setDescription("What do you want to know?").setRequired(true).setMaxLength(300))
          .toJSON(),
      );
    }
    if (config.ai.index.enabled) {
      out.push(
        new SlashCommandBuilder().setName("forget-me").setDescription("The barista forgets your messages and stops keeping new ones").toJSON(),
        new SlashCommandBuilder().setName("remember-me").setDescription("Let the barista keep your messages again (for /ask)").toJSON(),
      );
    }
    return out;
  },

  command: {
    async ask(ctx, i) {
      const c = ctx.config();
      const question = i.options.getString("question", true);
      if (!aiReady(ctx)) {
        await i.reply({ content: "☕ The barista is on break (the AI is off or today's budget is spent). Try again tomorrow!", flags: MessageFlags.Ephemeral });
        return;
      }
      if (!underLimit(ctx, i.user.id)) {
        await i.reply({ content: `☕ That's ${c.ai.ask.perUserPerHour} questions this hour. Let the barista catch their breath!`, flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply();
      const query = searchQuery(question);
      const hits = query ? ctx.store.searchMessages(query, c.ai.ask.snippets) : [];
      const channelName = (id: string) => (id === "valorant" ? "valorant-matches" : (ctx.guild().channels.cache.get(id)?.name ?? "a channel"));
      const snippets = hits.map((h, n) => `[${n + 1}] (#${channelName(h.channelId)}, ${h.author}, ${dayKey(new Date(h.at), c.timeZone)}) ${h.content.replace(/\s+/g, " ").slice(0, 300)}`);
      try {
        const answer = await writeText(
          ctx,
          "ask",
          [
            "A member is asking you something in the server. Below their question are snippets from the server's own chat history and Valorant match log, found by a keyword search: they may or may not be relevant.",
            "When snippets answer the question, answer from them and cite them like [2]. Don't invent who said or did what.",
            "When they don't, say you don't remember that from the café, and if it's a general question, answer it briefly anyway.",
            "Keep it under 120 words. Plain Discord markdown, no headings.",
          ].join("\n"),
          `Question from ${i.member && "displayName" in i.member ? i.member.displayName : i.user.username}: ${question}\n\nSnippets:\n${snippets.join("\n") || "(none found)"}`,
        );
        const cited = [...new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])))].filter((n) => hits[n - 1]);
        const links = cited
          .map((n) => {
            const h = hits[n - 1]!;
            return h.channelId === "valorant" ? `[${n}] match log` : `[${n}] https://discord.com/channels/${c.guildId}/${h.channelId}/${h.messageId}`;
          })
          .slice(0, 6);
        await i.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(0x8b5a2b)
              .setAuthor({ name: `☕ ${question.slice(0, 200)}` })
              .setDescription(answer.slice(0, 3800))
              .setFooter({ text: links.length ? "Sources below" : `Searched ${ctx.store.indexedCount()} messages` }),
          ],
          content: links.length ? links.join("\n") : undefined,
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        ctx.log(`ask: ${(err as Error).message}`);
        await i.editReply(err instanceof AiUnavailable ? `☕ The barista couldn't answer: ${err.message}.` : "☕ Something spilled behind the counter. Try again in a moment.");
      }
    },

    async "forget-me"(ctx, i) {
      ctx.store.setOptOut(i.user.id, true);
      await i.reply({ content: "🧽 Done: the barista forgot your messages and won't keep new ones. /remember-me undoes this.", flags: MessageFlags.Ephemeral });
    },

    async "remember-me"(ctx, i) {
      ctx.store.setOptOut(i.user.id, false);
      await i.reply({ content: "☕ The barista will keep your new messages again, so /ask can find them.", flags: MessageFlags.Ephemeral });
    },
  },

  attach(ctx) {
    ctx.client.on(Events.MessageCreate, (m) => keep(ctx, m));
    ctx.client.on(Events.MessageUpdate, (_old, m) => {
      if (!m.partial) keep(ctx, m);
    });
    ctx.client.on(Events.MessageDelete, (m: Message | PartialMessage) => ctx.store.unindexMessage(m.id));
  },

  async sync(ctx) {
    void backfill(ctx).catch((err) => ctx.log(`index: ${(err as Error).message}`));
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    // Once a day, drop what's older than keepDays.
    if (c.ai.index.enabled && ctx.now().getHours() === 4 && ctx.now().getMinutes() === 0) {
      ctx.store.forgetMessagesBefore(ctx.now().getTime() - c.ai.index.keepDays * 86_400_000);
    }
  },
};
