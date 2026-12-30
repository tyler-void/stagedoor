import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { parseConfig } from "../bot/config.ts";
import { ACHIEVEMENTS } from "../bot/logic.ts";
import { beans } from "../bot/features/beans.ts";
import { t, VI } from "../bot/words.ts";

const sources = [...readdirSync("bot/features").map((f) => `bot/features/${f}`), "bot/main.ts"].map((f) => [f, readFileSync(f, "utf8")] as const);
const places = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

test("every fixed text has its Vietnamese, with the same places to fill", () => {
  const used = new Set<string>(ACHIEVEMENTS.flatMap((a) => [a.hint, a.line]));
  for (const [, code] of sources) {
    for (const call of code.matchAll(/\b(?:t|say)\((?:c|config|ctx\.config\(\)), ([^\n]*)/g)) {
      for (const text of (call[1] as string).split(/, \{|\)/)[0]!.matchAll(/"(?:[^"\\]|\\.)*"/g)) if (/[a-z]{2}/.test(text[0]) && !['"all"'].includes(text[0])) used.add(JSON.parse(text[0]));
    }
  }
  expect(used.size).toBeGreaterThan(100);
  expect([...used].filter((text) => !(text in VI))).toEqual([]);
  for (const [en, vi] of Object.entries(VI)) expect([en, places(vi)]).toEqual([en, places(en)]);
});

test("nothing is said in plain English past the table", () => {
  const raw = sources.flatMap(([file, code]) => [...code.matchAll(/(?:content: |\.set(?:Description|Title|Label|Placeholder)\(|editReply\(|whisper\(i, |addFields\(\{ name: )["`][^"`$]*[A-Za-z]{3,} [a-z]{2,}[^"`]*["`]/g)].map((m) => `${file}: ${m[0]}`));
  expect(raw).toEqual([]);
});

test("the setting decides; unknown languages are refused", () => {
  expect(t({ words: "vi" }, "{n} votes", { n: 3 })).toBe("3 vote");
  expect(t({ words: "en" }, "{n} votes", { n: 3 })).toBe("3 votes");
  expect(t({ words: "vi" }, "no such text")).toBe("no such text");
  const read = (words: string) => parseConfig({ guildId: "100000000000000000", words, beans: { enabled: true } });
  expect(JSON.stringify(beans.commands!(read("vi")))).toContain("Điểm danh");
  expect(() => read("fr")).toThrow("words must be");
  for (const command of beans.commands!(read("vi"))) expect((command as any).description.length).toBeLessThanOrEqual(100);
});
