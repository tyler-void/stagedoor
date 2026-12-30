import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { parseConfig } from "../bot/config.ts";
import { ACHIEVEMENTS } from "../bot/logic.ts";
import { beans } from "../bot/features/beans.ts";
import { AiUnavailable } from "../bot/ai.ts";
import { MOTIFS } from "../bot/scarf.ts";
import { t, VI } from "../bot/words.ts";

const sources = [...readdirSync("bot/features").map((f) => `bot/features/${f}`), "bot/main.ts"].map((f) => [f, readFileSync(f, "utf8")] as const);
const places = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

/** The second argument of every t() or say() in some code, strings and brackets read as such. */
function calls(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\b(?:t|say)\((?:c|config|ctx\.config\(\)), /g)) {
    let at = m.index! + m[0].length;
    const from = at;
    for (let depth = 0; ; at++) {
      const ch = code[at]!;
      if (ch === '"') for (at++; code[at] !== '"'; at++) if (code[at] === "\\") at++;
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch) && depth-- === 0) break;
      else if (ch === "," && depth === 0) break;
    }
    out.push(code.slice(from, at));
  }
  return out;
}

test("every fixed text has its Vietnamese, with the same places to fill, and none is left over", () => {
  const strings = (code: string) => [...code.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((m) => JSON.parse(m[0]) as string);
  const used = new Set<string>();
  for (const [, code] of sources) for (const arg of calls(code)) for (const s of strings(arg)) if (s.includes(" ") || s in VI) used.add(s);
  const missing = [...used].filter((s) => !(s in VI));
  expect(missing).toEqual([]);
  // Those that reach t() as a value: read where they're written.
  const polls = readFileSync("bot/features/polls.ts", "utf8");
  const values = [
    ...ACHIEVEMENTS.flatMap((a) => [a.hint, a.line]),
    ...MOTIFS.map((m) => m.name),
    ...strings(polls.slice(polls.indexOf("const REFUSALS"), polls.indexOf("} as const"))),
    ...strings(polls.match(/const ALREADY = [^\n]*/)![0]),
    ...[...readFileSync("bot/logic.ts", "utf8").matchAll(/why: ("[^"]*")/g)].map((m) => JSON.parse(m[1]!)),
    ...[...readFileSync("bot/ai.ts", "utf8").matchAll(/new AiUnavailable\(("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!)),
  ];
  expect(values.length).toBeGreaterThan(50);
  expect(values.filter((s) => !(s in VI))).toEqual([]);
  for (const s of values) used.add(s);
  expect(Object.keys(VI).filter((s) => !used.has(s))).toEqual([]); // so no text can stop being checked unnoticed
  for (const [en, vi] of Object.entries(VI)) expect([en, places(vi)]).toEqual([en, places(en)]);
});

test("nothing is said in plain English past the table", () => {
  const raw = sources.flatMap(([file, code]) => [...code.matchAll(/(?:content: |description: |\.set(?:Description|Title|Label|Placeholder)\(|editReply\(|whisper\(i, |addFields\(\{ name: )(?:"[^"\n]*"|`(?:[^`$]|\$\{[^}]*\})*`)/g)]
    .map((m) => m[0]).filter((s) => /[A-Za-z]{3,} [a-z]{2,}/.test(s.replace(/\$\{[^}]*\}/g, ""))).map((s) => `${file}: ${s}`));
  expect(raw).toEqual([]);
});

test("the button that moved somebody, a best brew and a scarf speak Vietnamese too; a failure says why", () => {
  expect(t({ words: "vi" }, "{user}: moved to {room}", { user: "<@1>", room: "<#2>" })).toBe("<@1>: qua <#2> rồi");
  const spent = new AiUnavailable("today's budget (${usd}) is spent", { usd: "0.50" });
  expect([spent.message, t({ words: "vi" }, spent.text, spent.values)]).toEqual(["today's budget ($0.50) is spent", "hết tiền hôm nay rồi ($0.50)"]);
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
