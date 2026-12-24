import { expect, test } from "bun:test";
import { ChannelType, Collection, PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { findChannels, Refs, runAskTool } from "../bot/askTools.ts";
import { parseConfig } from "../bot/config.ts";
import { Store } from "../bot/store.ts";
import { loadVisible, visibleFrom } from "../bot/visibility.ts";

const READ = [P.ViewChannel, P.ReadMessageHistory, P.Connect];
type Who = "everyone" | "ann" | "ben" | "bot";

/** Ann is staff, Ben isn't, and a bot sees everything. Each channel lists who can read it. */
function server(options: { cached?: Who[]; memberCount?: number; fetchMembers?: () => Promise<unknown>; archived?: string[] } = {}) {
  const everyone = { id: "everyone" };
  const person = (id: Who) => ({ id, displayName: id, nickname: null, user: { id, username: id, globalName: null, bot: id === "bot" } });
  const channels = new Collection<string, any>();
  const make = (id: string, name: string, readers: Who[], more: { type?: ChannelType; parentId?: string; perms?: (who: Who) => bigint[] } = {}) => ({
    id,
    name,
    type: more.type ?? ChannelType.GuildText,
    parentId: more.parentId ?? null,
    isThread: () => more.type === ChannelType.PrivateThread || more.type === ChannelType.PublicThread,
    isVoiceBased: () => more.type === ChannelType.GuildVoice,
    permissionsFor: (who: { id: Who }) => new PermissionsBitField(more.perms ? more.perms(who.id) : readers.includes(who.id) ? READ : []),
  });
  const all: Who[] = ["everyone", "ann", "ben", "bot"];
  const staff: Who[] = ["ann", "bot"];
  for (const c of [
    make("1", "chat", all),
    make("2", "memes", all),
    make("3", "staff room", staff),
    make("4", "staff thread", staff, { type: ChannelType.PublicThread, parentId: "3" }),
    make("5", "surprise party", all, { type: ChannelType.PrivateThread, parentId: "1" }),
    make("6", "members only", ["ann", "ben", "bot"]), // everyone here today, but not whoever joins next
    make("7", "locked table", [], { type: ChannelType.GuildVoice, perms: (w) => (w === "ann" ? READ : [P.ViewChannel, P.ReadMessageHistory]) }),
    make("8", "no history", [], { perms: () => [P.ViewChannel] }),
  ]) channels.set(c.id, c);
  const cached = options.cached ?? ["ann", "ben", "bot"];
  const fetched: string[] = [];
  const members = new Collection<string, any>(cached.map((id) => [id, person(id)]));
  const guild: any = {
    id: "g",
    memberCount: options.memberCount ?? cached.length,
    roles: { everyone, cache: new Collection() },
    members: { cache: members, fetch: options.fetchMembers ?? (async () => void members.set("ben", person("ben"))) },
    channels: {
      cache: channels,
      fetch: async (id: string) => {
        fetched.push(id);
        if (!options.archived?.includes(id)) throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
        channels.set(id, make(id, "old event", all, { type: ChannelType.PublicThread, parentId: "1" }));
      },
    },
  };
  const store = new Store(":memory:");
  const log: string[] = [];
  const ctx: any = { guild: () => guild, store, config: () => parseConfig({ guildId: "100000000000000000" }), now: () => new Date(), log: (m: string) => log.push(m) };
  return { ctx, guild, store, log, fetched };
}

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

test("a private thread's messages stay inside it, and it sees no more than its parent's readers do", () => {
  const { guild } = server();
  expect([...visibleFrom(guild, "5")].sort()).toEqual(["1", "2", "5"]);
  expect(visibleFrom(guild, "1").has("5")).toBe(false);
  expect(visibleFrom(guild, "404").size).toBe(0);
});

test("the member list is completed first; if it can't be, only the channel itself is used", async () => {
  // Only Ann is cached: without loading Ben, members only and the locked table would look fine to a room of both.
  const partly = server({ cached: ["ann", "bot"], memberCount: 3 });
  expect((await loadVisible(partly.ctx, "6")).has("7")).toBe(false);
  const broken = server({ cached: ["ann", "bot"], memberCount: 3, fetchMembers: () => Promise.reject(new Error("timed out")) });
  expect([...(await loadVisible(broken.ctx, "6"))]).toEqual(["6"]);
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
