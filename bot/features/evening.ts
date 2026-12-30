// The evening topic: each evening, a question or a poll in the chat to get people talking. With the
// AI on, the barista writes a fresh one (never one of the last few); without it, one from the
// settings' list. /topic serves one right away (once every 30 minutes).

import { MessageFlags, SlashCommandBuilder, type TextBasedChannel } from "discord.js";
import { z } from "zod";
import { aiReady, writeJson } from "../ai.ts";
import type { Ctx, Feature } from "../context.ts";
import { cut, dayKey, hourIn, occasionOn, pick, POLL_OPTION_LENGTH } from "../logic.ts";
import { t as say } from "../words.ts";
import { canAddOptions, sendPoll } from "./polls.ts";

const Topic = z.object({
  kind: z.enum(["poll", "question"]),
  question: z.string(),
  options: z.array(z.string()),
});
type Topic = z.infer<typeof Topic>;

let lastServed = 0;

async function makeTopic(ctx: Ctx): Promise<Topic> {
  const c = ctx.config();
  const recent = ctx.store.recentTopics(20);
  if (aiReady(ctx)) {
    try {
      const weekday = new Intl.DateTimeFormat("en", { timeZone: c.timeZone, weekday: "long" }).format(ctx.now());
      const today = dayKey(ctx.now(), c.timeZone);
      const occasion = occasionOn(today, c.occasions);
      const t = await writeJson(
        ctx,
        "topic",
        Topic,
        [
          `Write tonight's conversation starter for the server: ${c.evening.about}.`,
          "Either a fun poll (kind \"poll\", 2 to 5 short options of at most 50 characters each) or an open question (kind \"question\", no options).",
          "Light and fun: would-you-rather, hot takes, food, games, student life, memories, silly hypotheticals. Nothing about politics, religion, or anyone's private life. At most 250 characters.",
          "If tonight is an occasion, make it about that, and don't assume people had class or work.",
          "Don't repeat or closely echo any of the recent topics.",
        ].join("\n"),
        `It's ${weekday} evening, ${today}.${occasion ? ` Tonight is ${occasion}.` : ""}\nRecent topics:\n${recent.map((r) => `- ${r}`).join("\n") || "(none yet)"}`,
      );
      const options = t.options.map((o) => o.trim()).filter(Boolean).slice(0, 5).map((o) => cut(o, POLL_OPTION_LENGTH));
      if (t.question.trim()) return { kind: t.kind === "poll" && options.length >= 2 ? "poll" : "question", question: cut(t.question.trim(), 300), options };
    } catch (err) {
      ctx.log(`evening: AI topic failed, using the list: ${(err as Error).message}`);
    }
  }
  const fresh = c.evening.prompts.filter((p) => !recent.includes(p));
  return { kind: "question", question: pick(fresh.length ? fresh : c.evening.prompts) ?? say(c, "What's everyone up to tonight?"), options: [] };
}

async function serve(ctx: Ctx, channel: TextBasedChannel & { send: Function }) {
  const t = await makeTopic(ctx);
  ctx.store.addTopic(t.question, ctx.now().getTime());
  if (t.kind === "poll" && canAddOptions(ctx)) {
    await sendPoll(ctx, channel, say(ctx.config(), "🗣️ **Tonight at the café:**"), t.question, t.options, ctx.config().evening.pollHours);
  } else if (t.kind === "poll") {
    await channel.send({
      content: say(ctx.config(), "🗣️ **Tonight at the café:**"),
      poll: { question: { text: t.question }, answers: t.options.map((text) => ({ text })), duration: ctx.config().evening.pollHours, allowMultiselect: false },
    });
  } else {
    await channel.send(`${say(ctx.config(), "🗣️ **Tonight at the café:**")} ${t.question}`);
  }
  ctx.log(`evening: ${t.kind}: ${t.question}`);
}

export const evening: Feature = {
  name: "evening",

  commands(config) {
    if (!config.evening.enabled) return [];
    return [new SlashCommandBuilder().setName("topic").setDescription(say(config, "Get a conversation started")).toJSON()];
  },

  command: {
    async topic(ctx, i) {
      if (ctx.now().getTime() - lastServed < 30 * 60_000) {
        await i.reply({ content: say(ctx.config(), "☕ A topic was served less than 30 minutes ago. Talk about that one first!"), flags: MessageFlags.Ephemeral });
        return;
      }
      lastServed = ctx.now().getTime();
      await i.reply({ content: say(ctx.config(), "☕ Coming right up…"), flags: MessageFlags.Ephemeral });
      if (i.channel && "send" in i.channel) await serve(ctx, i.channel);
    },
  },

  async everyMinute(ctx) {
    const c = ctx.config();
    if (!c.evening.enabled || hourIn(ctx.now(), c.timeZone) < c.evening.hour) return;
    const today = dayKey(ctx.now(), c.timeZone);
    if (ctx.store.get("evening.day") === today) return;
    ctx.store.set("evening.day", today);
    const channel = ctx.guild().channels.cache.get(c.evening.channelId);
    if (!channel?.isTextBased() || !("send" in channel)) {
      ctx.log(`evening: channel ${c.evening.channelId} not found`);
      return;
    }
    lastServed = ctx.now().getTime();
    await serve(ctx, channel);
  },
};
