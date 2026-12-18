// `stagedoor server ...`: working inside a server the bot is in, with the bot's own permissions.
// Nicknames need Manage Nicknames, channels need Manage Channels, and listing members needs the
// Server Members intent. A bot can never change the server owner's nickname, nor that of anyone
// whose highest role is above the bot's.

import { DiscordApiError } from "./api.ts";
import type { Command, Context, OptionSpec, Result } from "./commands.ts";
import { UsageError } from "./errors.ts";

export type Opts = Record<string, string | boolean | undefined>;
export type Channel = { id: string; name: string; type: number; parent_id?: string | null; position: number; permission_overwrites?: { id: string; type: number; allow: string; deny: string }[] };
export type Guild = { id: string; name: string; owner_id: string; approximate_member_count?: number; approximate_presence_count?: number };

export type Member = { user: { id: string; username: string; global_name?: string | null; bot?: boolean }; nick?: string | null; roles?: string[]; joined_at?: string | null };
export type Role = { id: string; name: string; color: number; permissions: string; position: number; hoist: boolean; mentionable: boolean; managed: boolean };

export const str = (v: string | boolean | undefined) => (typeof v === "string" ? v : undefined);

export const GUILD: OptionSpec = { type: "string", description: "The server's ID or name (optional when the bot is in only one server)" };

export const CHANNEL_TYPES: Record<string, number> = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15, media: 16 };
const typeName = (t: number) => Object.entries(CHANNEL_TYPES).find(([, v]) => v === t)?.[0] ?? `type ${t}`;

/** --guild by ID or name; else the guild a file names; else the bot's only server. */
export async function resolveGuild(ctx: Context, o: Opts, fallback?: string): Promise<string> {
  const wanted = str(o.guild) ?? fallback;
  if (wanted && /^\d{15,25}$/.test(wanted)) return wanted;
  const guilds = await ctx.api.request<{ id: string; name: string }[]>("GET", "/users/@me/guilds?limit=200");
  if (wanted) {
    const found = guilds.filter((g) => g.name.toLowerCase() === wanted.toLowerCase());
    if (found.length === 1) return (found[0] as { id: string }).id;
    throw new UsageError(found.length ? `More than one server is named "${wanted}"; pass its ID` : `The bot isn't in a server named "${wanted}". Run \`stagedoor guilds\`.`);
  }
  if (guilds.length === 1) return (guilds[0] as { id: string }).id;
  if (guilds.length === 0) throw new UsageError("The bot isn't in any server yet. Run `stagedoor invite` to add it.");
  throw new UsageError(`The bot is in ${guilds.length} servers; pick one with --guild:\n${guilds.map((g) => `  ${g.id}  ${g.name}`).join("\n")}`);
}

export const getGuild = (ctx: Context, id: string) => ctx.api.request<Guild>("GET", `/guilds/${id}?with_counts=true`);
export const getChannels = (ctx: Context, id: string) => ctx.api.request<Channel[]>("GET", `/guilds/${id}/channels`);

export async function getMembers(ctx: Context, guildId: string): Promise<Member[]> {
  const all: Member[] = [];
  let after = "0";
  try {
    for (;;) {
      const page = await ctx.api.request<Member[]>("GET", `/guilds/${guildId}/members?limit=1000&after=${after}`);
      all.push(...page);
      if (page.length < 1000) return all;
      after = (page.at(-1) as Member).user.id;
    }
  } catch (err) {
    if (err instanceof DiscordApiError && err.status === 403) {
      throw new DiscordApiError(err.status, err.code, `${err.message}. Listing members needs the Server Members intent: run \`stagedoor intents on members\`.`, err.details);
    }
    throw err;
  }
}

export const memberLabel = (m: Member) => m.user.username + (m.nick ? ` ("${m.nick}")` : "");

/** A member by ID, username, display name or nickname (case ignored). */
export function findMember(members: Member[], key: string): Member {
  const k = key.replace(/^@/, "").toLowerCase();
  const byId = members.find((m) => m.user.id === key);
  if (byId) return byId;
  const found = members.filter((m) => [m.user.username, m.user.global_name, m.nick].some((n) => n?.toLowerCase() === k));
  if (found.length === 1) return found[0] as Member;
  if (found.length > 1) throw new UsageError(`"${key}" matches ${found.length} members; use an ID:\n${found.map((m) => `  ${m.user.id}  ${memberLabel(m)}`).join("\n")}`);
  throw new UsageError(`No member "${key}". Run \`stagedoor server members\`.`);
}

/** A channel by ID, name or #name (case ignored); `kinds` limits it to some types. */
export function findChannel(channels: Channel[], key: string, kinds?: number[]): Channel {
  const pool = kinds ? channels.filter((c) => kinds.includes(c.type)) : channels;
  const byId = pool.find((c) => c.id === key);
  if (byId) return byId;
  const k = key.replace(/^#/, "").toLowerCase();
  const found = pool.filter((c) => c.name.toLowerCase() === k);
  if (found.length === 1) return found[0] as Channel;
  const what = kinds?.length === 1 && kinds[0] === CHANNEL_TYPES.category ? "category" : "channel";
  if (found.length > 1) throw new UsageError(`"${key}" matches ${found.length} ${what}s; use an ID:\n${found.map((c) => `  ${c.id}  ${c.name}`).join("\n")}`);
  throw new UsageError(`No ${what} "${key}". Run \`stagedoor server channels\`.`);
}

const byPosition = (a: Channel, b: Channel) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

/** Channels as the sidebar shows them: loose ones first, then each category and what's in it. */
function channelTree(channels: Channel[]): string {
  const line = (c: Channel, indent: string) => `${indent}${c.type === CHANNEL_TYPES.category ? c.name.toUpperCase() : `${c.type === CHANNEL_TYPES.voice ? "🔊" : "#"} ${c.name}`}  (${c.id}, ${typeName(c.type)}, position ${c.position})`;
  const kids = (parent: string | null) => channels.filter((c) => (c.parent_id ?? null) === parent && c.type !== CHANNEL_TYPES.category).sort(byPosition);
  const lines = kids(null).map((c) => line(c, ""));
  for (const cat of channels.filter((c) => c.type === CHANNEL_TYPES.category).sort(byPosition)) {
    lines.push(line(cat, ""), ...kids(cat.id).map((c) => line(c, "  ")));
  }
  return lines.join("\n") || "(no channels)";
}

function checkNick(nick: string): string | null {
  if (nick === "none") return null;
  if (nick.length < 1 || nick.length > 32) throw new UsageError("Nicknames are 1-32 characters ('none' removes one)");
  return nick;
}

function reason(err: unknown, guild: Guild, m: Member): string {
  if (m.user.id === guild.owner_id) return "the server owner: Discord never lets a bot change it";
  if (err instanceof DiscordApiError && err.status === 403) return "Discord refused: their role is above the bot's, or the bot lacks Manage Nicknames";
  return err instanceof Error ? err.message : String(err);
}

/** Change one member's nickname; the bot's own goes through /members/@me. */
async function setNick(ctx: Context, guildId: string, botId: string, m: Member, nick: string | null) {
  const path = m.user.id === botId ? `/guilds/${guildId}/members/@me` : `/guilds/${guildId}/members/${m.user.id}`;
  await ctx.send("PATCH", path, { nick });
}

interface Layout {
  guild?: { id?: string; name?: string };
  channels?: { id?: string; name: string; type?: string; parent_id?: string | null; parent?: string | null; position?: number }[];
  roles?: { id?: string; name: string; color?: number; permissions?: string; hoist?: boolean; mentionable?: boolean }[];
  members?: { id: string; username?: string; nick?: string | null; roles?: string[] }[];
}

/** The layout file. Members' roles go in only with the roles themselves, so a nickname backup never resets roles. */
export function layoutOf(guild: Guild, channels: Channel[] | null, members: Member[] | null, roles: Role[] | null = null): Layout {
  return {
    guild: { id: guild.id, name: guild.name },
    ...(channels ? { channels: [...channels].sort(byPosition).map((c) => ({ id: c.id, name: c.name, type: typeName(c.type), parent_id: c.parent_id ?? null, position: c.position })) } : {}),
    ...(roles
      ? { roles: [...roles].sort((a, b) => b.position - a.position).map((r) => ({ id: r.id, name: r.name, color: r.color, permissions: r.permissions, hoist: r.hoist, mentionable: r.mentionable })) }
      : {}),
    ...(members
      ? { members: members.map((m) => ({ id: m.user.id, username: m.user.username, nick: m.nick ?? null, ...(roles ? { roles: [...(m.roles ?? [])].sort() } : {}) })) }
      : {}),
  };
}

export const getRoles = (ctx: Context, id: string) => ctx.api.request<Role[]>("GET", `/guilds/${id}/roles`);

type Skip = { target: string; reason: string };

export const SERVER_COMMANDS: Command[] = [
  {
    path: ["server"],
    summary: "Show a server the bot is in: name, owner, member count",
    options: { guild: GUILD },
    async run(ctx, _a, o) {
      const g = await getGuild(ctx, await resolveGuild(ctx, o));
      return { text: `${g.name} (${g.id})\n  owner: ${g.owner_id}\n  members: ~${g.approximate_member_count ?? "?"} (~${g.approximate_presence_count ?? "?"} online)`, data: g };
    },
  },
  {
    path: ["server", "members"],
    summary: "List the server's members and their nicknames (needs the Server Members intent)",
    options: { guild: GUILD },
    async run(ctx, _a, o) {
      const members = await getMembers(ctx, await resolveGuild(ctx, o));
      return {
        text: members.map((m) => `${m.user.id}  ${m.user.username}${m.user.bot ? " [bot]" : ""}  ${m.nick ? `nick: ${m.nick}` : "(no nick)"}`).join("\n") || "(none)",
        data: members.map((m) => ({ id: m.user.id, username: m.user.username, global_name: m.user.global_name ?? null, bot: Boolean(m.user.bot), nick: m.nick ?? null })),
      };
    },
  },
  {
    path: ["server", "nick"],
    summary: "Set one member's nickname in the server ('none' removes it)",
    args: [
      { name: "member", description: "ID, username, display name or current nickname" },
      { name: "nickname", description: "1-32 characters, or 'none'" },
    ],
    options: { guild: GUILD },
    mutating: true,
    async run(ctx, args, o) {
      const [who, nickArg] = args;
      if (!who || nickArg === undefined) throw new UsageError("Usage: stagedoor server nick <member> <nickname|none>");
      const nick = checkNick(args.slice(1).join(" "));
      const guildId = await resolveGuild(ctx, o);
      const [guild, members, bot] = await Promise.all([getGuild(ctx, guildId), getMembers(ctx, guildId), ctx.api.request<{ id: string }>("GET", "/users/@me")]);
      const m = findMember(members, who);
      if (m.user.id === guild.owner_id) throw new UsageError(`${m.user.username} owns the server, and Discord never lets a bot change the owner's nickname`);
      await setNick(ctx, guildId, bot.id, m, nick);
      const verb = ctx.dryRun ? "Would set" : "Set";
      return { text: `${verb} ${m.user.username}'s nickname: ${m.nick ?? "(none)"} → ${nick ?? "(none)"}`, data: { id: m.user.id, before: m.nick ?? null, after: nick } };
    },
  },
  {
    path: ["server", "nick-all"],
    summary: "Give every member the same nickname ('none' removes them), saving everyone's current one first so `server import` can undo it",
    args: [{ name: "nickname", description: "1-32 characters, or 'none'" }],
    options: {
      guild: GUILD,
      except: { type: "string", description: "Comma-separated members to leave alone (IDs or names)" },
      "include-bots": { type: "boolean", description: "Rename bots too (skipped by default)" },
      backup: { type: "string", description: "Where to save the current nicknames (default: stagedoor-backup-<server>-<time>.json)" },
    },
    mutating: true,
    destructive: true,
    async run(ctx, args, o) {
      if (args.length === 0) throw new UsageError("Usage: stagedoor server nick-all <nickname|none>");
      const nick = checkNick(args.join(" "));
      const guildId = await resolveGuild(ctx, o);
      const [guild, members, bot] = await Promise.all([getGuild(ctx, guildId), getMembers(ctx, guildId), ctx.api.request<{ id: string }>("GET", "/users/@me")]);
      const except = new Set((str(o.except) ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((k) => findMember(members, k).user.id));

      let backup: string | null = null;
      if (!ctx.dryRun) {
        backup = str(o.backup) ?? `stagedoor-backup-${guildId}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
        await Bun.write(backup, `${JSON.stringify(layoutOf(guild, null, members), null, 2)}\n`);
      }

      const changed: string[] = [];
      const skipped: Skip[] = [];
      for (const m of members) {
        if (except.has(m.user.id)) continue;
        if (m.user.bot && o["include-bots"] !== true) continue;
        if ((m.nick ?? null) === nick) continue;
        if (m.user.id === guild.owner_id) {
          skipped.push({ target: m.user.username, reason: reason(null, guild, m) });
          continue;
        }
        try {
          await setNick(ctx, guildId, bot.id, m, nick);
          changed.push(m.user.username);
        } catch (err) {
          skipped.push({ target: m.user.username, reason: reason(err, guild, m) });
        }
      }
      const verb = ctx.dryRun ? "Would rename" : "Renamed";
      const text = [
        `${verb} ${changed.length} member${changed.length === 1 ? "" : "s"} to ${nick === null ? "no nickname" : `"${nick}"`}${changed.length ? `: ${changed.join(", ")}` : ""}`,
        ...skipped.map((s) => `  skipped ${s.target}: ${s.reason}`),
        ...(backup ? [`Saved everyone's previous nickname to ${backup}. Undo with: stagedoor server import ${backup} --yes`] : []),
      ].join("\n");
      return { text, data: { nick, changed, skipped, backup } };
    },
  },
  {
    path: ["server", "channels"],
    summary: "List the server's channels as the sidebar shows them, with categories, types and positions",
    options: { guild: GUILD },
    async run(ctx, _a, o) {
      const channels = await getChannels(ctx, await resolveGuild(ctx, o));
      return { text: channelTree(channels), data: [...channels].sort(byPosition) };
    },
  },
  {
    path: ["server", "channel", "create"],
    summary: "Create a channel or category",
    args: [{ name: "name", description: "The channel's name" }],
    options: {
      guild: GUILD,
      type: { type: "string", description: `${Object.keys(CHANNEL_TYPES).join(", ")} (default text)` },
      category: { type: "string", description: "The category to put it in (name or ID)" },
      position: { type: "string", description: "Its sorting position" },
    },
    mutating: true,
    async run(ctx, args, o) {
      const name = args.join(" ");
      if (!name) throw new UsageError("Usage: stagedoor server channel create <name> [--type text|voice|category...] [--category <name>]");
      const type = CHANNEL_TYPES[str(o.type) ?? "text"];
      if (type === undefined) throw new UsageError(`Unknown channel type "${str(o.type)}"; use ${Object.keys(CHANNEL_TYPES).join(", ")}`);
      const guildId = await resolveGuild(ctx, o);
      const body: Record<string, unknown> = { name, type };
      if (str(o.category)) {
        if (type === CHANNEL_TYPES.category) throw new UsageError("A category can't go inside another category");
        body.parent_id = findChannel(await getChannels(ctx, guildId), str(o.category) as string, [CHANNEL_TYPES.category as number]).id;
      }
      if (str(o.position) !== undefined) body.position = toPosition(str(o.position) as string);
      const c = await ctx.send<Channel>("POST", `/guilds/${guildId}/channels`, body);
      return c ? { text: `Created ${typeName(c.type)} ${c.name} (${c.id})`, data: c } : { text: `Would create ${typeName(type)} ${name}`, data: body };
    },
  },
  {
    path: ["server", "channel", "rename"],
    summary: "Rename a channel or category (Discord allows 2 renames per channel every 10 minutes)",
    args: [
      { name: "channel", description: "ID, name or #name" },
      { name: "new-name", description: "The new name" },
    ],
    options: { guild: GUILD },
    mutating: true,
    async run(ctx, args, o) {
      const [key, ...rest] = args;
      const name = rest.join(" ");
      if (!key || !name) throw new UsageError("Usage: stagedoor server channel rename <channel> <new-name>");
      const c = findChannel(await getChannels(ctx, await resolveGuild(ctx, o)), key);
      const done = await ctx.send<Channel>("PATCH", `/channels/${c.id}`, { name });
      return { text: `${done ? "Renamed" : "Would rename"} ${c.name} → ${done?.name ?? name}`, data: done ?? { id: c.id, name } };
    },
  },
  {
    path: ["server", "channel", "move"],
    summary: "Move a channel into another category (or out of one) and/or to another position",
    args: [{ name: "channel", description: "ID, name or #name" }],
    options: {
      guild: GUILD,
      category: { type: "string", description: "The category to move it into (name or ID), or 'none' for no category" },
      position: { type: "string", description: "Its new sorting position" },
      sync: { type: "boolean", description: "Sync its permissions with the new category" },
    },
    mutating: true,
    async run(ctx, args, o) {
      const key = args.join(" ");
      if (!key || (str(o.category) === undefined && str(o.position) === undefined)) throw new UsageError("Usage: stagedoor server channel move <channel> [--category <name|none>] [--position <n>]");
      const guildId = await resolveGuild(ctx, o);
      const channels = await getChannels(ctx, guildId);
      const c = findChannel(channels, key);
      const entry: Record<string, unknown> = { id: c.id };
      let where = "";
      if (str(o.category) !== undefined) {
        if (c.type === CHANNEL_TYPES.category) throw new UsageError("A category can't go inside another category");
        const cat = str(o.category) === "none" ? null : findChannel(channels, str(o.category) as string, [CHANNEL_TYPES.category as number]);
        entry.parent_id = cat?.id ?? null;
        where = cat ? ` into ${cat.name}` : " out of its category";
        if (o.sync === true) entry.lock_permissions = true;
      }
      if (str(o.position) !== undefined) {
        entry.position = toPosition(str(o.position) as string);
        where += ` to position ${entry.position}`;
      }
      await ctx.send("PATCH", `/guilds/${guildId}/channels`, [entry]);
      return { text: `${ctx.dryRun ? "Would move" : "Moved"} ${c.name}${where}`, data: entry };
    },
  },
  {
    path: ["server", "export"],
    summary: "Print the server's channels, roles, and everyone's nicknames and roles as JSON that `server import` accepts",
    options: {
      guild: GUILD,
      file: { type: "string", description: "Write it to this file instead of printing it" },
      "no-members": { type: "boolean", description: "Leave members out (no Server Members intent needed)" },
    },
    async run(ctx, _a, o) {
      const guildId = await resolveGuild(ctx, o);
      const [guild, channels, roles, members] = await Promise.all([
        getGuild(ctx, guildId),
        getChannels(ctx, guildId),
        getRoles(ctx, guildId),
        o["no-members"] === true ? null : getMembers(ctx, guildId),
      ]);
      const layout = layoutOf(guild, channels, members, roles);
      const json = JSON.stringify(layout, null, 2);
      if (str(o.file)) {
        await Bun.write(str(o.file) as string, `${json}\n`);
        return { text: `Saved ${guild.name}'s layout (${channels.length} channels, ${roles.length} roles${members ? `, ${members.length} members` : ""}) to ${str(o.file)}`, data: layout };
      }
      return { text: json, data: layout };
    },
  },
  {
    path: ["server", "import"],
    summary: "Make the server match a layout file: channels, roles, nicknames and who has which role. Anything the file leaves out is left alone",
    args: [{ name: "file", description: "JSON as `server export` or `server nick-all` writes it; edit it to reorganize" }],
    options: { guild: GUILD },
    mutating: true,
    destructive: true,
    async run(ctx, args, o) {
      const file = args[0];
      if (!file) throw new UsageError("Name the layout file");
      let layout: Layout;
      try {
        layout = JSON.parse(await Bun.file(file).text());
      } catch (err) {
        throw new UsageError(`Can't read ${file}: ${(err as Error).message}`);
      }
      if (typeof layout !== "object" || layout === null || (!Array.isArray(layout.channels) && !Array.isArray(layout.members) && !Array.isArray(layout.roles))) {
        throw new UsageError(`${file} needs a "channels", "roles" or "members" array, as \`stagedoor server export\` writes`);
      }
      const guildId = await resolveGuild(ctx, o, layout.guild?.id);
      return importLayout(ctx, guildId, layout);
    },
  },
];

/** Discord lowercases text-like channel names and turns spaces into dashes; compare the way it stores them. */
function sameName(c: Channel, name: string): boolean {
  const textLike = [CHANNEL_TYPES.text, CHANNEL_TYPES.announcement, CHANNEL_TYPES.forum, CHANNEL_TYPES.media].includes(c.type);
  const norm = (s: string) => (textLike ? s.trim().toLowerCase().replace(/\s+/g, "-") : s);
  return norm(c.name) === norm(name);
}

function toPosition(v: string): number {
  if (!/^\d+$/.test(v)) throw new UsageError(`--position must be a whole number, not "${v}"`);
  return Number(v);
}

async function importLayout(ctx: Context, guildId: string, layout: Layout): Promise<Result> {
  const guild = await getGuild(ctx, guildId);
  const done: string[] = [];
  const skipped: Skip[] = [];
  const attempt = async (what: string, target: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      done.push(what);
    } catch (err) {
      if (err instanceof UsageError) throw err;
      skipped.push({ target, reason: err instanceof Error ? err.message : String(err) });
    }
  };

  if (layout.channels) {
    const current = await getChannels(ctx, guildId);
    // Each entry's channel: by ID, or for an entry without one, the one channel of that name and
    // type, so running the same file twice doesn't create everything twice.
    const match = new Map<object, Channel>();
    for (const w of layout.channels) {
      if (w.id) {
        const c = current.find((x) => x.id === w.id);
        if (c) match.set(w, c);
        else skipped.push({ target: w.name, reason: `channel ${w.id} no longer exists` });
        continue;
      }
      const same = current.filter((c) => c.type === CHANNEL_TYPES[w.type ?? "text"] && sameName(c, w.name));
      if (same.length === 1) match.set(w, same[0] as Channel);
    }
    // New channels first, categories before the rest, so later entries can name them as `parent`.
    const toCreate = layout.channels.filter((w) => !w.id && !match.has(w)).sort((a, b) => Number(b.type === "category") - Number(a.type === "category"));
    const categories = () => [...current.filter((c) => c.type === CHANNEL_TYPES.category)];
    const parentOf = (w: NonNullable<Layout["channels"]>[number]): string | null | undefined => {
      if (w.parent_id !== undefined) return w.parent_id;
      if (w.parent === undefined) return undefined;
      if (w.parent === null || w.parent === "") return null;
      return findChannel(categories(), w.parent, [CHANNEL_TYPES.category as number]).id;
    };
    for (const w of toCreate) {
      const type = CHANNEL_TYPES[w.type ?? "text"];
      if (type === undefined) throw new UsageError(`Channel "${w.name}": unknown type "${w.type}"; use ${Object.keys(CHANNEL_TYPES).join(", ")}`);
      const body: Record<string, unknown> = { name: w.name, type };
      const parent = parentOf(w);
      if (parent) body.parent_id = parent;
      if (w.position !== undefined) body.position = w.position;
      await attempt(`created ${typeName(type)} ${w.name}`, w.name, async () => {
        const c = await ctx.send<Channel>("POST", `/guilds/${guildId}/channels`, body);
        // In a dry run nothing is created; a stand-in lets channels that name it as their parent still resolve.
        const made = c ?? { id: `new:${w.name}`, name: w.name, type, parent_id: (parent as string) ?? null, position: w.position ?? 0 };
        current.push(made);
      });
    }

    const reparent: Record<string, unknown>[] = [];
    const reorder: Record<string, unknown>[] = [];
    const renames: [Channel, string][] = [];
    for (const w of layout.channels) {
      const c = match.get(w);
      if (!c) continue;
      if (w.name && !sameName(c, w.name)) renames.push([c, w.name]);
      const parent = parentOf(w);
      const parentChanged = parent !== undefined && parent !== (c.parent_id ?? null) && c.type !== CHANNEL_TYPES.category;
      const positionChanged = w.position !== undefined && w.position !== c.position;
      if (parentChanged) reparent.push({ id: c.id, parent_id: parent, ...(w.position !== undefined ? { position: w.position } : {}) });
      else if (positionChanged) reorder.push({ id: c.id, position: w.position });
    }
    // Discord moves one channel between categories per request; plain reordering can go in one.
    for (const entry of reparent) {
      const c = current.find((x) => x.id === entry.id) as Channel;
      const to = entry.parent_id ? (current.find((x) => x.id === entry.parent_id)?.name ?? entry.parent_id) : "no category";
      await attempt(`moved ${c.name} into ${to}`, c.name, () => ctx.send("PATCH", `/guilds/${guildId}/channels`, [entry]));
    }
    if (reorder.length) await attempt(`reordered ${reorder.length} channel${reorder.length === 1 ? "" : "s"}`, "channel order", () => ctx.send("PATCH", `/guilds/${guildId}/channels`, reorder));
    for (const [c, name] of renames) await attempt(`renamed ${c.name} → ${name}`, c.name, () => ctx.send("PATCH", `/channels/${c.id}`, { name }));
  }

  let roleNames = new Map<string, string>();
  if (layout.roles || layout.members?.some((w) => Array.isArray(w.roles))) {
    const current = await getRoles(ctx, guildId);
    roleNames = new Map(current.map((r) => [r.id, r.name]));
    for (const w of layout.roles ?? []) {
      const r = w.id ? current.find((x) => x.id === w.id) : current.filter((x) => x.name === w.name).length === 1 ? current.find((x) => x.name === w.name) : undefined;
      if (w.id && !r) {
        skipped.push({ target: `@${w.name}`, reason: `role ${w.id} no longer exists` });
        continue;
      }
      const wanted: Record<string, unknown> = {};
      if (w.name !== undefined && w.name !== r?.name) wanted.name = w.name;
      if (w.color !== undefined && w.color !== r?.color) wanted.color = w.color;
      if (w.permissions !== undefined && w.permissions !== r?.permissions) wanted.permissions = w.permissions;
      if (w.hoist !== undefined && w.hoist !== r?.hoist) wanted.hoist = w.hoist;
      if (w.mentionable !== undefined && w.mentionable !== r?.mentionable) wanted.mentionable = w.mentionable;
      if (Object.keys(wanted).length === 0) continue;
      if (!r) {
        await attempt(`created role @${w.name}`, `@${w.name}`, () => ctx.send("POST", `/guilds/${guildId}/roles`, wanted));
        continue;
      }
      const what = Object.keys(wanted).map((k) => (k === "name" ? `name → ${w.name}` : k === "permissions" ? "permissions" : `${k} → ${String(wanted[k])}`)).join(", ");
      await attempt(`role @${r.name}: ${what}`, `@${r.name}`, () => ctx.send("PATCH", `/guilds/${guildId}/roles/${r.id}`, wanted));
    }
  }

  if (layout.members) {
    const [members, bot] = await Promise.all([getMembers(ctx, guildId), ctx.api.request<{ id: string }>("GET", "/users/@me")]);
    const byId = new Map(members.map((m) => [m.user.id, m]));
    for (const w of layout.members) {
      const m = byId.get(w.id);
      if (!m) {
        if ("nick" in w || w.roles) skipped.push({ target: w.username ?? w.id, reason: "no longer in the server" });
        continue;
      }
      if (Array.isArray(w.roles)) {
        const have = new Set(m.roles ?? []);
        const want = new Set(w.roles);
        const added = [...want].filter((r) => !have.has(r));
        const removed = [...have].filter((r) => !want.has(r));
        if (added.length || removed.length) {
          const names = (ids: string[], sign: string) => ids.map((r) => `${sign}@${roleNames.get(r) ?? r}`);
          await attempt(`${m.user.username}: ${[...names(added, "+"), ...names(removed, "-")].join(" ")}`, m.user.username, () =>
            ctx.send("PATCH", `/guilds/${guildId}/members/${m.user.id}`, { roles: [...want] }),
          );
        }
      }
      if (!("nick" in w)) continue;
      const nick = w.nick === "" ? null : (w.nick ?? null);
      if ((m.nick ?? null) === nick) continue;
      if (m.user.id === guild.owner_id) {
        skipped.push({ target: m.user.username, reason: reason(null, guild, m) });
        continue;
      }
      try {
        await setNick(ctx, guildId, bot.id, m, nick);
        done.push(`${m.user.username}: ${m.nick ?? "(no nick)"} → ${nick ?? "(no nick)"}`);
      } catch (err) {
        skipped.push({ target: m.user.username, reason: reason(err, guild, m) });
      }
    }
  }

  const head = done.length ? `${ctx.dryRun ? "Would change" : "Changed"} ${guild.name}:` : `${guild.name} already matches the file`;
  return {
    text: [head, ...done.map((d) => `  ${d}`), ...skipped.map((s) => `  skipped ${s.target}: ${s.reason}`)].join("\n"),
    data: { guild: { id: guild.id, name: guild.name }, changes: done, skipped },
  };
}
