// The barista's brain: short calls to a small Claude model, paid from an API key of its own
// (MINI_MONSTER_ANTHROPIC_API_KEY, never the general ANTHROPIC_API_KEY, so nothing else's
// credentials are used by accident). Every call's cost is recorded, and calls stop for the day once
// `ai.dailyBudgetUsd` is spent. Give the key its own Console workspace with a monthly limit too.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import type { Ctx } from "./context.ts";
import { dayKey, fill } from "./logic.ts";

let client: Anthropic | null = null;

function anthropic(): Anthropic | null {
  const apiKey = process.env.MINI_MONSTER_ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  client ??= new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
  return client;
}

/** Why there's no answer. `text` with its `values` is what members may be told, in their language. */
export class AiUnavailable extends Error {
  name = "AiUnavailable";
  readonly text: string;
  readonly values: Record<string, string>;
  constructor(text: string, values: Record<string, string> = {}) {
    super(fill(text, values));
    this.text = text;
    this.values = values;
  }
}

/** Whether a call can be made now: switched on, a key, and budget left today. */
export function aiReady(ctx: Ctx): boolean {
  const c = ctx.config().ai;
  return c.enabled && anthropic() !== null && spentToday(ctx) < c.dailyBudgetUsd;
}

export function spentToday(ctx: Ctx): number {
  return ctx.store.usage(dayKey(ctx.now(), ctx.config().timeZone)).cost;
}

function record(ctx: Ctx, usage: Anthropic.Usage) {
  const p = ctx.config().ai.pricesPerMillion;
  const cost =
    (usage.input_tokens * p.input + usage.output_tokens * p.output + (usage.cache_read_input_tokens ?? 0) * p.cacheRead + (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1_000_000;
  ctx.store.addUsage(dayKey(ctx.now(), ctx.config().timeZone), usage.input_tokens + (usage.cache_read_input_tokens ?? 0), usage.output_tokens, cost);
  return cost;
}

function request(ctx: Ctx, system: string, user: string) {
  const c = ctx.config().ai;
  if (!c.enabled) throw new AiUnavailable("the AI features are switched off");
  const api = anthropic();
  if (!api) throw new AiUnavailable("no API key (MINI_MONSTER_ANTHROPIC_API_KEY)");
  if (spentToday(ctx) >= c.dailyBudgetUsd) throw new AiUnavailable("today's budget (${usd}) is spent", { usd: c.dailyBudgetUsd.toFixed(2) });
  return {
    api,
    params: {
      model: c.model,
      // Thinking stays on for these models; it counts as output, so effort is the cost lever.
      max_tokens: 4000,
      output_config: { effort: c.effort },
      system: `${c.persona}\n\nWrite in this language and register: ${c.language}.\n\n${system}`,
      messages: [{ role: "user" as const, content: user }],
    },
  };
}

function check(ctx: Ctx, response: Anthropic.Message, what: string) {
  const cost = record(ctx, response.usage);
  ctx.log(`ai: ${what} · in ${response.usage.input_tokens} + cache read ${response.usage.cache_read_input_tokens ?? 0} + cache write ${response.usage.cache_creation_input_tokens ?? 0} / out ${response.usage.output_tokens} · $${cost.toFixed(5)}`);
  if (response.stop_reason === "refusal") throw new AiUnavailable("the model declined");
  if (response.stop_reason === "max_tokens") throw new AiUnavailable("the answer ran too long");
}

/**
 * A conversation: earlier turns, then the new message. The stable start (the system prompt, then the
 * earlier turns) is marked for prompt caching, so a follow-up a few minutes later reads it from
 * cache at a tenth of the price; only the new message (with its fresh snippets) is paid in full.
 */
export async function writeChat(ctx: Ctx, what: string, system: string, turns: { role: "user" | "assistant"; text: string }[], message: string): Promise<string> {
  const { api, params } = request(ctx, system, message);
  const cached = { type: "ephemeral" as const };
  const history: Anthropic.MessageParam[] = turns.map((t, n) => ({
    role: t.role,
    content: [{ type: "text" as const, text: t.text, ...(n === turns.length - 1 ? { cache_control: cached } : {}) }],
  }));
  const response = await api.messages.create({
    ...params,
    system: [{ type: "text", text: params.system, cache_control: cached }],
    messages: [...history, { role: "user", content: message }],
  });
  check(ctx, response, what);
  return response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/**
 * A conversation in which the model may call tools (here: searches over the bot's own database)
 * before it answers. The loop runs the calls with `run` and sends the results back, up to `rounds`
 * times; the last round allows no more tools, so it always ends in an answer. Every round is
 * priced and recorded like any call, and the day's budget is checked before each one.
 */
export async function writeWithTools(
  ctx: Ctx,
  what: string,
  system: string,
  turns: { role: "user" | "assistant"; text: string }[],
  message: string,
  tools: Anthropic.Tool[],
  run: (name: string, input: unknown) => Promise<string>,
  rounds = 5,
): Promise<{ text: string; calls: number }> {
  const { api, params } = request(ctx, system, message);
  const cached = { type: "ephemeral" as const };
  const messages: Anthropic.MessageParam[] = [
    ...turns.map((t, n) => ({ role: t.role, content: [{ type: "text" as const, text: t.text, ...(n === turns.length - 1 ? { cache_control: cached } : {}) }] })),
    { role: "user", content: message },
  ];
  let calls = 0;
  for (let round = 0; ; round++) {
    const last = round >= rounds;
    if (round > 0 && spentToday(ctx) >= ctx.config().ai.dailyBudgetUsd) throw new AiUnavailable("today's budget (${usd}) is spent", { usd: ctx.config().ai.dailyBudgetUsd.toFixed(2) });
    const response = await api.messages.create({
      ...params,
      // Tools come before the system prompt, so this one breakpoint caches both.
      system: [{ type: "text", text: params.system, cache_control: cached }],
      tools,
      tool_choice: last ? { type: "none" } : { type: "auto" },
      messages,
    });
    check(ctx, response, `${what} (round ${round + 1})`);
    const uses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || uses.length === 0) {
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      return { text, calls };
    }
    // The whole response goes back, thinking included, then every result in one message.
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of uses) {
      calls++;
      try {
        results.push({ type: "tool_result", tool_use_id: use.id, content: await run(use.name, use.input) });
      } catch (err) {
        results.push({ type: "tool_result", tool_use_id: use.id, content: `Error: ${(err as Error).message}`, is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }
}

/** One short text answer. */
export async function writeText(ctx: Ctx, what: string, system: string, user: string): Promise<string> {
  const { api, params } = request(ctx, system, user);
  const response = await api.messages.create(params);
  check(ctx, response, what);
  return response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** One answer shaped by a schema. */
export async function writeJson<T extends z.ZodType>(ctx: Ctx, what: string, schema: T, system: string, user: string): Promise<z.infer<T>> {
  const { api, params } = request(ctx, system, user);
  const response = await api.messages.parse({ ...params, output_config: { ...params.output_config, format: zodOutputFormat(schema) } });
  check(ctx, response, what);
  if (response.parsed_output == null) throw new AiUnavailable("the answer wasn't in the expected shape");
  return response.parsed_output as z.infer<T>;
}
