// The barista remembers: the server's messages are kept in a local full-text index (on this server
// only, never sent anywhere by themselves), and /ask finds the snippets that best match a question
// and has a small Claude model answer from them, citing its sources. Only the question and those
// snippets are sent to the model. /forget-me deletes a member's messages from the index and stops
// keeping them; /remember-me undoes that.

import { ChannelType, EmbedBuilder, Events, type Message, MessageFlags, type PartialMessage, SlashCommandBuilder } from "discord.js";
import { AiUnavailable, aiReady, writeText } from "../ai.ts";
import type { Ctx, Feature } from "../context.ts";
import { ACHIEVEMENTS, dayKey, daysBefore, duration, peopleIn, rankFor, searchQuery, untag } from "../logic.ts";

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

/** What the barista knows about itself: name, model, and what it can do here. */
function selfKnowledge(ctx: Ctx): string {
  const c = ctx.config();
  const since = ctx.store.get("beans.startedAt");
  const commands = [
    c.ai.ask.enabled && "/ask (that's you, answering now)",
    c.beans.enabled && "/beans, /leaderboard and /checkin (coffee beans and café ranks from chat and voice time)",
    c.achievements.enabled && "/achievements (badges like Night Owl and Ride or Die)",
    c.order.enabled && "/order (a drink from the menu)",
    c.wrapped.enabled && "/wrapped (Café Wrapped, the weekly recap, also posted on Sunday nights)",
    c.evening.enabled && "/topic (a conversation starter, also posted each evening)",
    c.voiceRooms.enabled && "the ➕ voice lobby that opens a voice room of your own",
    c.gameRoles.enabled && "game ping roles to pick in a channel",
    c.bestBrews.enabled && `the best-brews board (${c.bestBrews.threshold} ${c.bestBrews.emoji} reactions)`,
    c.ai.index.enabled && "/forget-me and /remember-me (whether you keep someone's messages)",
  ].filter(Boolean);
  return [
    `About you: you are ${ctx.client.user?.username ?? "the bot"}, this server's bot, playing the barista.`,
    `Your answers are written by Claude, model ${c.ai.model}, made by Anthropic, called through the API on the server owner's credits. Say so plainly if asked what you are or which model you run.`,
    `What you can do here: ${commands.join("; ")}.`,
    since ? `You started counting chat and voice activity on ${dayKey(new Date(Number(since)), c.timeZone)}; activity numbers only go back that far. Message search covers older chat history too.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** One member, as the bot knows them: names, roles, tenure, activity, badges, voice company. */
function profileOf(ctx: Ctx, userId: string, isAsker: boolean): string {
  const c = ctx.config();
  const guild = ctx.guild();
  const m = guild.members.cache.get(userId);
  if (!m) return `- <@${userId}>: not in the server any more.`;
  const names = [...new Set([m.nickname, m.user.globalName, m.user.username].filter(Boolean))];
  const roles = m.roles.cache.filter((r) => r.id !== guild.id && !r.managed).sort((a, b) => b.position - a.position).map((r) => r.name);
  const week = ctx.store.totals(userId, daysBefore(ctx.now(), c.timeZone, 6));
  const all = ctx.store.totals(userId, "0000-00-00");
  const rank = rankFor(ctx.store.totals(userId, daysBefore(ctx.now(), c.timeZone, c.beans.windowDays - 1)).beans, c.beans.ranks);
  const badgeNames = new Map(ACHIEVEMENTS.map((a) => [a.key, a.name]));
  const badges = ctx.store.achievements(userId).map((a) => badgeNames.get(a.key) ?? a.key);
  const company = ctx.store
    .companions(userId)
    .slice(0, 3)
    .map((p) => `${guild.members.cache.get(p.userId)?.displayName ?? "someone"} (${duration(p.seconds)})`);
  const streak = ctx.store.checkin(userId).streak;
  return [
    `- <@${userId}> "${m.displayName}"${isAsker ? " (the person asking)" : ""}: also known as ${names.join(", ")}.`,
    `  Roles: ${roles.join(", ") || "none"}. In the server since ${m.joinedAt ? dayKey(m.joinedAt, c.timeZone) : "?"}.${rank ? ` Café rank: ${rank.name}.` : ""}`,
    `  This week: ${duration(week.voiceSeconds)} in voice, ${week.messages} messages. Since counting began: ${duration(all.voiceSeconds)} in voice, ${all.messages} messages${all.lastDay ? `, last active ${all.lastDay}` : ""}. Messages on record for search: ${ctx.store.messageCountBy(userId)}.`,
    `  Badges: ${badges.join(", ") || "none yet"}.${streak > 1 ? ` Check-in streak: ${streak}.` : ""}${company.length ? ` Most voice time with: ${company.join(", ")}.` : ""}`,
  ].join("\n");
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
      const guild = ctx.guild();
      const names = {
        user: (id: string) => guild.members.cache.get(id)?.displayName ?? ctx.store.totals(id, "0000-00-00").name ?? "someone",
        role: (id: string) => guild.roles.cache.get(id)?.name ?? "a role",
        channel: (id: string) => (id === "valorant" ? "valorant-matches" : (guild.channels.cache.get(id)?.name ?? "a channel")),
      };
      const plainQuestion = untag(question, names);

      // Who the question is about, and what the bot knows about them.
      const people = guild.members.cache.filter((m) => !m.user.bot).map((m) => ({ id: m.id, names: [m.displayName, m.user.globalName, m.user.username, m.nickname] }));
      const about = peopleIn(question, people);
      const asker = guild.members.cache.get(i.user.id);

      // Snippets: the best matches overall, plus each person's best matches and latest messages.
      const query = searchQuery(plainQuestion);
      const seen = new Set<string>();
      const hits = [
        ...(query ? ctx.store.searchMessages(query, c.ai.ask.snippets) : []),
        ...about.flatMap((id) => [...(query ? ctx.store.messagesBy(id, query, 5) : []), ...ctx.store.messagesBy(id, null, 8)]),
      ].filter((h) => !seen.has(h.messageId) && seen.add(h.messageId)).slice(0, c.ai.ask.snippets + 12);
      const snippets = hits.map((h, n) => `[${n + 1}] (#${names.channel(h.channelId)}, ${h.author}, ${dayKey(new Date(h.at), c.timeZone)}) ${untag(h.content, names).replace(/\s+/g, " ").slice(0, 300)}`);
      const profiles = [...about, ...(asker && !about.includes(asker.id) ? [asker.id] : [])].map((id) => profileOf(ctx, id, id === i.user.id));
      try {
        const answer = await writeText(
          ctx,
          "ask",
          [
            selfKnowledge(ctx),
            "",
            "A member is asking you something. You get: profiles of the people the question is about (from the bot's own records: reliable), and snippets from the server's chat history and Valorant match log, found by a keyword search (they may or may not be relevant).",
            "To say who someone is, use their profile: their names, roles, how long they've been here, how active they are, who they hang out with, and what their messages show about them. Be playful, never mean, and don't speculate about private matters.",
            "When snippets help, cite them like [2]. Never invent who said or did what. When nothing answers it, say so; if it's a general question, answer it briefly anyway.",
            "Refer to members by their tag, like <@123>, as given in the profiles. Under 120 words. Plain Discord markdown, no headings.",
          ].join("\n"),
          [
            `Question from ${asker?.displayName ?? i.user.username} (<@${i.user.id}>): ${plainQuestion}`,
            `People:\n${profiles.join("\n") || "(nobody in particular)"}`,
            `Snippets:\n${snippets.join("\n") || "(none found)"}`,
          ].join("\n\n"),
        );
        const cited = [...new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])))].filter((n) => hits[n - 1]).slice(0, 8);
        const sources = cited.map((n) => {
          const h = hits[n - 1]!;
          return h.channelId === "valorant" ? `[${n}] match log` : `[[${n}]](https://discord.com/channels/${c.guildId}/${h.channelId}/${h.messageId})`;
        });
        await i.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(0x8b5a2b)
              .setAuthor({ name: `☕ ${plainQuestion.slice(0, 200)}` })
              .setDescription(`${answer.slice(0, 3700)}${sources.length ? `\n\n-# Sources: ${sources.join(" · ")}` : ""}`)
              .setFooter({ text: `${c.ai.model} · searched ${ctx.store.indexedCount()} messages` }),
          ],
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
