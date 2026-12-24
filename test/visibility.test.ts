import { expect, test } from "bun:test";
import { findChannels, Refs, runAskTool } from "../bot/askTools.ts";
import type { Store } from "../bot/store.ts";
import { loadVisible, visibleFrom } from "../bot/visibility.ts";
import { server } from "./fakeServer.ts";

const say = (store: Store, id: string, channelId: string, content: string, at = 1000) => store.indexMessage({ messageId: id, channelId, authorId: "ann", author: "ann", at, content });

test("an answer in an open channel uses only what anyone, newcomers included, could read", () => {
  const { guild } = server();
  expect([...visibleFrom(guild, "1")].sort()).toEqual(["1", "2"]);
});

test("in the staff room, staff messages and open ones; the asker's own rights don't matter", () => {
  const { guild } = server();
  // Ann alone reads it, so what she can read is fine, the locked table included.
  expect([...visibleFrom(guild, "3")].sort()).toEqual(["1", "2", "3", "4", "6", "7"]);
});

test("a channel nobody can see opens nothing", () => {
  const { guild } = server();
  guild.channels.cache.get("3").permissionsFor = () => null;
  expect(visibleFrom(guild, "3").size).toBe(0);
});

test("a private thread's messages stay inside it, and it sees no more than its parent's readers do", () => {
  const { guild } = server();
  expect([...visibleFrom(guild, "5")].sort()).toEqual(["1", "2", "5"]);
  expect(visibleFrom(guild, "1").has("5")).toBe(false);
  expect(visibleFrom(guild, "404").size).toBe(0);
});

test("the member list is completed first; if it can't be, nothing is used", async () => {
  // Only Ann is cached: without loading Ben, members only and the locked table would look fine to a room of both.
  const partly = server({ cached: ["ann", "bot"], memberCount: 3 });
  expect((await loadVisible(partly.ctx, "6")).has("7")).toBe(false);
  const broken = server({ cached: ["ann", "bot"], memberCount: 3, fetchMembers: () => Promise.reject(new Error("timed out")) });
  expect((await loadVisible(broken.ctx, "6")).size).toBe(0);
  expect(broken.log[0]).toContain("timed out");
});

test("archived threads are looked up; deleted channels are hidden and asked about once", async () => {
  const { ctx, store, fetched } = server({ archived: ["20"] });
  say(store, "a", "20", "archived words");
  say(store, "b", "21", "deleted words");
  const visible = await loadVisible(ctx, "1");
  expect(visible.has("20")).toBe(true);
  expect(visible.has("21")).toBe(false);
  await loadVisible(ctx, "1");
  expect(fetched).toEqual(["20", "21"]);
});

test("searches, reads, counts and profiles: nothing from a hidden channel, not even that it exists", () => {
  const { ctx, guild, store } = server();
  for (let n = 0; n < 30; n++) say(store, `s${n}`, "3", "salary salary salary", 5000 + n);
  say(store, "p", "5", "salary party");
  say(store, "o", "1", "my salary is beans and it took a much longer sentence to say so", 10);
  const visible = visibleFrom(guild, "1");
  const run = (name: string, input: object) => runAskTool(ctx, new Refs(), visible, () => "", name, input);
  const none = { author: null, channel: null, after: null, before: null };
  // Filtered before the limit: thirty better matches elsewhere don't crowd out the one that's allowed.
  expect(run("search_messages", { ...none, keywords: "salary", limit: 1 })).toContain("beans");
  const read = run("read_messages", { ...none, author: "ann", order: "newest", limit: 40 });
  expect(read).toContain("1 shown, 1 in all");
  expect(run("search_messages", { ...none, author: "ann", keywords: "party", limit: 5 })).toContain("(1 messages match");
  expect(store.authorStats("ann", visible)).toEqual({ first: 10, last: 10, count: 1, channels: [{ channelId: "1", count: 1 }] });
  const said = (name: string) => {
    try {
      return findChannels(ctx, name, visible).join();
    } catch (err) {
      return (err as Error).message;
    }
  };
  expect(said("staff room")).toBe('No channel called "staff room".');
  expect(said("no such room")).toBe('No channel called "no such room".');
  expect(said("3")).toBe('No channel called "3".');
  expect(store.findMessages({ within: [], query: '"salary"', limit: 5 })).toEqual([]);
});
