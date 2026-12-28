// A small Discord server for tests: staff channels, private threads, voice tables, archived threads.

import { ChannelType, Collection, PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { parseConfig } from "../bot/config.ts";
import { Store } from "../bot/store.ts";

const READ = [P.ViewChannel, P.ReadMessageHistory, P.Connect];
export type Who = "everyone" | "ann" | "ben" | "bot";

/** Ann is staff, Ben isn't, and a bot sees everything. Each channel lists who can read it. */
export function server(options: { cached?: Who[]; memberCount?: number; fetchMembers?: () => Promise<unknown>; archived?: string[]; rooms?: boolean } = {}) {
  const everyone = { id: "everyone", permissions: new PermissionsBitField(P.SendMessages) };
  const person = (id: Who) => ({ id, displayName: id, nickname: null, permissions: new PermissionsBitField(), roles: { cache: new Collection() }, user: { id, username: id, globalName: null, bot: id === "bot" } });
  const channels = new Collection<string, any>();
  const make = (id: string, name: string, readers: Who[], more: { type?: ChannelType; parentId?: string; perms?: (who: Who) => bigint[] } = {}) => ({
    id,
    name,
    rawPosition: Number(id),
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
    ...(options.rooms ? [make("9", "Balcony", all, { type: ChannelType.GuildVoice }), make("10", "Secret table", staff, { type: ChannelType.GuildVoice })] : []),
    make("8", "no history", [], { perms: () => [P.ViewChannel] }),
  ]) channels.set(c.id, c);
  const cached = options.cached ?? ["ann", "ben", "bot"];
  const fetched: string[] = [];
  const members = new Collection<string, any>(cached.map((id) => [id, person(id)]));
  const guild: any = {
    id: "g",
    memberCount: options.memberCount ?? cached.length,
    roles: { everyone, cache: new Collection() },
    voiceStates: { cache: new Collection() },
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

