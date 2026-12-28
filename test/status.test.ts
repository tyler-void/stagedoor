import { expect, test } from "bun:test";
import { Collection } from "discord.js";
import { parseConfig } from "../bot/config.ts";
import { status, statusLine } from "../bot/features/status.ts";

const base = { guildId: "100000000000000000" };

test("the status says how many people are in voice, without bots or the AFK channel, and is sent only when it changes", async () => {
  const config = parseConfig({ ...base, status: { enabled: true, busy: ["{n} bikes"], empty: ["asleep"] } });
  const voice = new Collection<string, any>();
  const sit = (id: string, channelId: string | null, bot = false) => voice.set(id, { channelId, member: { user: { bot } } });
  const sent: any[] = [];
  let now = Date.UTC(2026, 11, 28, 10);
  const ctx: any = { config: () => config, now: () => new Date(now), guild: () => ({ afkChannelId: "afk", voiceStates: { cache: voice } }), client: { user: { setPresence: (p: any) => void sent.push(p.activities[0] ?? null) } } };
  await status.sync!(ctx);
  expect(sent.at(-1)).toMatchObject({ type: 4, state: "asleep" });
  sit("a", "room"); sit("b", "room"); sit("music", "room", true); sit("c", "afk"); sit("d", null);
  await status.everyMinute!(ctx);
  expect(sent.at(-1).state).toBe("2 bikes");
  await status.everyMinute!(ctx);
  expect(sent).toHaveLength(2);
  now += 15 * 60_000;
  await status.everyMinute!(ctx);
  expect(sent).toHaveLength(3); // told again, in case the connection started over
  config.status.enabled = false;
  await status.everyMinute!(ctx);
  await status.everyMinute!(ctx);
  expect(sent.slice(3)).toEqual([null]);
});

test("one line an hour, never longer than Discord allows; lines are checked", () => {
  const lines = ["a {n}", "b {n}", "c {n}"];
  expect(statusLine(lines, 3, "x")).toBe(statusLine(lines, 3, "x"));
  expect(new Set(Array.from({ length: 40 }, (_, h) => statusLine(lines, 3, String(h)))).size).toBe(3);
  expect(statusLine(["x".repeat(300)], 1, "x")).toHaveLength(128);
  expect(parseConfig(base).status.enabled).toBe(false);
  expect(() => parseConfig({ ...base, status: { enabled: true, busy: [], empty: ["x"] } })).toThrow("status.busy");
});
