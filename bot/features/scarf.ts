// /scarf: the last seven days in voice as one knitted scarf (how it's drawn and why: ../scarf.ts).
// Café Wrapped wears it too. Members keep their motif for good, so they can find their own lane.

import { AttachmentBuilder, SlashCommandBuilder } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { dayKey, hourIn, occasionOn } from "../logic.ts";
import { t } from "../words.ts";
import { assignMotifs, drawScarf, knit, MOTIFS } from "../scarf.ts";

const DAYS = 7;
const MOTIF_KEY = "scarf.motifs";

/** Drawing takes a moment of the bot's one thread, so a scarf is reused for a few minutes. */
let made: { at: number; scarf: Scarf } | null = null;

interface Scarf {
  image: Uint8Array;
  text: string;
}

export function weekScarf(ctx: Ctx): Scarf | null {
  const now = ctx.now().getTime();
  if (made && now - made.at < 5 * 60_000) return made.scarf;
  const c = ctx.config();
  const tz = c.timeZone;
  const from = now - DAYS * 86_400_000;
  // A night runs from noon to noon, so the small hours belong to the evening before them.
  const nightOf = (at: number) => dayKey(new Date(at - 12 * 3_600_000), tz);
  const pattern = knit(ctx.store.sessionsSince(from), from, now, (at) => ({ hour: hourIn(new Date(at), tz), night: nightOf(at) }), {
    festive: (night) => occasionOn(night, c.occasions) !== null,
  });
  if (pattern.lanes.length === 0) return null;

  const motifs = assignMotifs(
    pattern.lanes.map((l) => l.userId),
    JSON.parse(ctx.store.get(MOTIF_KEY) ?? "{}"),
  );
  ctx.store.set(MOTIF_KEY, JSON.stringify(motifs));
  const lanes = pattern.lanes.map((l) => `<@${l.userId}> ${t(c, MOTIFS[motifs[l.userId] ?? 0]?.name ?? "")}`).join(" · ");
  const text = [
    `${t(c, "**Left to right:**")} ${lanes}${pattern.others ? ` · ${t(c, "and {n} more in the ground yarn", { n: pattern.others })}` : ""}`,
    `-# ${t(c, "One row is 15 minutes, oldest on top. A whole motif takes 2 hours: leave early and it stays unfinished. The ground warms up as the café fills; gold is after midnight.")}`,
  ].join("\n");
  const scarf = { image: drawScarf(pattern, motifs), text };
  made = { at: now, scarf };
  return scarf;
}

export const scarfFile = (ctx: Ctx, s: Scarf) => new AttachmentBuilder(Buffer.from(s.image), { name: "scarf.png", description: t(ctx.config(), "The week in voice at the café, knitted: a lane and a motif for each member") });

export const scarf: Feature = {
  name: "scarf",

  commands(config) {
    if (!config.scarf.enabled || !config.voice.enabled) return [];
    return [new SlashCommandBuilder().setName("scarf").setDescription(t(config, "The café's week in voice, knitted into a scarf")).toJSON()];
  },

  command: {
    async scarf(ctx, i) {
      await i.deferReply();
      const s = weekScarf(ctx);
      if (!s) {
        await i.editReply(t(ctx.config(), "🧶 No yarn yet: nobody has sat together in voice this week."));
        return;
      }
      await i.editReply({ content: `${t(ctx.config(), "🧶 **The café's scarf, the last {n} days**", { n: DAYS })}\n${s.text}`, files: [scarfFile(ctx, s)], allowedMentions: { parse: [] } });
    },
  },
};
