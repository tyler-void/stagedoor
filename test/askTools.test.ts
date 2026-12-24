import { expect, test } from "bun:test";
import { Collection } from "discord.js";
import { findChannels, findMember, Refs, runAskTool } from "../bot/askTools.ts";
import { parseConfig } from "../bot/config.ts";
import { Store } from "../bot/store.ts";

const ALL = new Set(["c1", "f1", "t1"]);

/** A server with three members, a channel, and a forum with one post. */
function fakeCtx() {
  const member = (id: string, displayName: string, username: string) => ({ id, displayName, nickname: displayName, user: { id, username, globalName: null, bot: false } });
  const channel = (id: string, name: string, parentId: string | null = null, thread = false) => ({ id, name, parentId, isThread: () => thread });
  const guild = {
    id: "g",
    members: { cache: new Collection([["1", member("1", "cường tỏi 🧄", "bennicky1")], ["2", member("2", "hàn xẻng", "khengyun")], ["3", member("3", "hàn quốc", "hq")]] as [string, any][]) },
    channels: { cache: new Collection([["c1", channel("c1", "Rớt rank tập thể")], ["f1", channel("f1", "⛏・minecraft")], ["t1", channel("t1", "Auto Chicken Farm", "f1", true)]] as [string, any][]) },
    roles: { cache: new Collection() },
  };
  const store = new Store(":memory:");
  const ctx: any = { guild: () => guild, store, config: () => parseConfig({ guildId: "100000000000000000", timeZone: "Asia/Ho_Chi_Minh" }), now: () => new Date(), log() {} };
  return { ctx, store };
}

test("members by tag or any name, accents ignored; unclear and unknown names are reported to the model", () => {
  const { ctx } = fakeCtx();
  expect(findMember(ctx, "cuong toi").id).toBe("1");
  expect(findMember(ctx, "<@2>").id).toBe("2");
  expect(findMember(ctx, "khengyun").id).toBe("2");
  expect(() => findMember(ctx, "hàn")).toThrow("could be hàn xẻng, hàn quốc");
  expect(() => findMember(ctx, "nobody")).toThrow('No member called "nobody"');
});

test("channels by part of their name; a forum brings its posts", () => {
  const { ctx } = fakeCtx();
  expect(findChannels(ctx, "rot rank", ALL)).toEqual(["c1"]);
  expect(findChannels(ctx, "#minecraft", ALL).sort()).toEqual(["f1", "t1"]);
  expect(() => findChannels(ctx, "kitchen", ALL)).toThrow("No channel");
});

test("read and search: filters, counts, and citation numbers that stay the same within one answer", () => {
  const { ctx, store } = fakeCtx();
  const e = (id: string, authorId: string, channelId: string, at: string, content: string) => ({ messageId: id, channelId, authorId, author: authorId, at: Date.parse(at), content });
  store.indexMany([
    e("m1", "1", "c1", "2025-01-31T10:00:00Z", "Em rớt mạng rồi"),
    e("m2", "1", "c1", "2025-02-01T10:00:00Z", "tối nay rank không ae"),
    e("m3", "1", "t1", "2025-03-01T10:00:00Z", "farm gà xong rồi"),
    e("m4", "2", "c1", "2025-02-02T10:00:00Z", "rank thôi"),
  ]);
  const refs = new Refs();
  const run = (name: string, input: object) => runAskTool(ctx, refs, ALL, (id) => `profile ${id}`, name, input);
  const read = run("read_messages", { author: "cuong toi", channel: "rot rank", after: null, before: null, order: "oldest", limit: 10 });
  expect(read).toContain("2 shown, 2 in all");
  expect(read.split("\n")[1]).toBe("[1] 2025-01-31 #Rớt rank tập thể · cường tỏi 🧄: Em rớt mạng rồi");
  // the same message keeps its number in a later search
  const search = run("search_messages", { keywords: "rank", author: null, channel: "rot rank", after: "2025-02-02", before: null, limit: 5 });
  expect(search).toBe("[3] 2025-02-02 #Rớt rank tập thể · hàn xẻng: rank thôi");
  expect(run("search_messages", { keywords: "rank", author: "cuong toi", channel: null, after: null, before: null, limit: 5 })).toContain("[2] ");
  expect(run("search_messages", { keywords: "valorant", author: "cuong toi", channel: null, after: null, before: null, limit: 5 })).toContain("3 messages match the author/channel filters");
  expect(run("read_messages", { author: null, channel: "minecraft", after: null, before: null, order: "newest", limit: 5 })).toContain("farm gà");
  expect(refs.list.map((r) => r.messageId)).toEqual(["m1", "m2", "m4", "m3"]);
  expect(() => run("search_messages", { keywords: "?!", author: null, channel: null, after: null, before: null, limit: 5 })).toThrow("No searchable words");
  expect(() => run("read_messages", { author: null, channel: null, after: "31/01/2025", before: null, order: "newest", limit: 5 })).toThrow("after must be a day like 2025-01-31");
  expect(run("member_profile", { who: "hàn xẻng" })).toBe("profile 2");
});

test("Valorant matches: newest first, by part of a Riot name", () => {
  const { ctx, store } = fakeCtx();
  const m = (id: string, at: string, riotName: string, map: string, result: "win" | "loss") => ({ matchId: id, puuid: riotName, at: Date.parse(at), queue: "competitive", map, riotName, agent: "Jett", result, kills: 10, deaths: 5, assists: 2, acs: 250, rounds: 20 });
  store.addMatch(m("a", "2026-12-18T10:00:00Z", "NIRAN#VN1", "Sunset", "loss"));
  store.addMatch(m("b", "2026-12-18T18:51:00Z", "NIRAN#VN1", "Haven", "win"));
  store.addMatch(m("c", "2026-12-18T19:00:00Z", "other#1", "Lotus", "win"));
  const out = runAskTool(ctx, new Refs(), ALL, () => "", "valorant_matches", { player: "niran", after: null, limit: 5 }).split("\n");
  expect(out[0]).toContain("Haven");
  expect(out[0]).toStartWith("2026-12-19 01:51");
  expect(out[1]).toContain("Sunset");
  expect(out).toHaveLength(2);
});
