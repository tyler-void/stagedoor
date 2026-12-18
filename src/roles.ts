// `stagedoor server roles ...` and `server activity`: a server's roles, what they allow, who has
// them, and who has been talking. The bot can only edit roles below its own highest role, and
// only grant permissions it has itself.

import { DiscordApiError } from "./api.ts";
import type { Command, Context } from "./commands.ts";
import { UsageError } from "./errors.ts";
import { changePermissions, parsePermissions, permissionNames } from "./permissions.ts";
import { findChannel, findMember, getChannels, getGuild, getMembers, getRoles, GUILD, type Member, type Opts, resolveGuild, type Role, str } from "./server.ts";

/** A role by ID, name or @name (case ignored). @everyone is the role whose ID is the server's. */
export function findRole(roles: Role[], key: string): Role {
  const byId = roles.find((r) => r.id === key);
  if (byId) return byId;
  const k = key.replace(/^@(?!everyone$)/, "").toLowerCase();
  const found = roles.filter((r) => r.name.toLowerCase() === k);
  if (found.length === 1) return found[0] as Role;
  if (found.length > 1) throw new UsageError(`"${key}" matches ${found.length} roles; use an ID:\n${found.map((r) => `  ${r.id}  ${r.name}`).join("\n")}`);
  throw new UsageError(`No role "${key}". Run \`stagedoor server roles\`.`);
}

function parseColor(v: string): number {
  if (v === "none") return 0;
  const m = v.match(/^#?([0-9a-f]{6})$/i);
  if (!m) throw new UsageError(`Colors look like #5865F2, or 'none'; not "${v}"`);
  return Number.parseInt(m[1] as string, 16);
}

function parseYesNo(name: string, v: string): boolean {
  if (/^(yes|true|on)$/i.test(v)) return true;
  if (/^(no|false|off)$/i.test(v)) return false;
  throw new UsageError(`--${name} takes yes or no, not "${v}"`);
}

/** @name, without doubling the @ of @everyone. */
const roleTag = (r: Role) => (r.name.startsWith("@") ? r.name : `@${r.name}`);

const hex = (c: number) => (c ? `#${c.toString(16).padStart(6, "0")}` : "no color");

/** The permissions that matter most when reading a role list; the rest show as a count. */
const NOTABLE = ["Administrator", "ManageGuild", "ManageRoles", "ManageChannels", "KickMembers", "BanMembers", "ModerateMembers", "ManageMessages", "MentionEveryone", "ManageNicknames", "ViewAuditLog", "MoveMembers", "MuteMembers"];

function permsSummary(bits: bigint): string {
  const names = permissionNames(bits);
  if (names.includes("Administrator")) return "Administrator (everything)";
  const notable = names.filter((n) => NOTABLE.includes(n));
  const rest = names.length - notable.length;
  return [...notable, ...(rest ? [`+${rest} everyday`] : [])].join(", ") || "none";
}

/** Role edits share these options with role create. */
const ROLE_OPTIONS = {
  color: { type: "string" as const, description: "A hex color like #5865F2, or 'none'" },
  permissions: { type: "string" as const, description: "Names to set exactly (ViewChannel,SendMessages), a number, or changes (+KickMembers,-MentionEveryone)" },
  hoist: { type: "string" as const, description: "yes: list its members separately in the sidebar" },
  mentionable: { type: "string" as const, description: "yes: anyone can @mention it" },
};

function roleBody(o: Opts, current: Role | null): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (str(o.name) !== undefined) body.name = str(o.name);
  if (str(o.color) !== undefined) body.color = parseColor(str(o.color) as string);
  if (str(o.permissions) !== undefined) body.permissions = changePermissions(BigInt(current?.permissions ?? "0"), str(o.permissions) as string).toString();
  if (str(o.hoist) !== undefined) body.hoist = parseYesNo("hoist", str(o.hoist) as string);
  if (str(o.mentionable) !== undefined) body.mentionable = parseYesNo("mentionable", str(o.mentionable) as string);
  return body;
}

function permissionDiff(before: string, after: string): string {
  const b = new Set(permissionNames(BigInt(before)));
  const a = new Set(permissionNames(BigInt(after)));
  const added = [...a].filter((n) => !b.has(n)).map((n) => `+${n}`);
  const removed = [...b].filter((n) => !a.has(n)).map((n) => `-${n}`);
  return [...added, ...removed].join(" ") || "unchanged";
}

/** Members named as arguments, each one or a comma-separated list. */
function membersFrom(members: Member[], args: string[]): Member[] {
  const keys = args.flatMap((a) => a.split(",")).map((s) => s.trim()).filter(Boolean);
  if (keys.length === 0) throw new UsageError("Name at least one member");
  return keys.map((k) => findMember(members, k));
}

async function roleMembership(ctx: Context, args: string[], o: Opts, add: boolean) {
  const [roleKey, ...who] = args;
  if (!roleKey) throw new UsageError(`Usage: stagedoor server role ${add ? "add" : "remove"} <role> <member...>`);
  const guildId = await resolveGuild(ctx, o);
  const [roles, members] = await Promise.all([getRoles(ctx, guildId), getMembers(ctx, guildId)]);
  const role = findRole(roles, roleKey);
  if (role.id === guildId) throw new UsageError("Everyone has @everyone; it can't be given or taken away");
  if (role.managed) throw new UsageError(`@${role.name} belongs to an integration (a bot or boosts); Discord gives and takes it itself`);
  const changed: string[] = [];
  const unchanged: string[] = [];
  const failed: { member: string; reason: string }[] = [];
  for (const m of membersFrom(members, who)) {
    if ((m.roles ?? []).includes(role.id) === add) {
      unchanged.push(m.user.username);
      continue;
    }
    try {
      await ctx.send(add ? "PUT" : "DELETE", `/guilds/${guildId}/members/${m.user.id}/roles/${role.id}`);
      changed.push(m.user.username);
    } catch (err) {
      failed.push({ member: m.user.username, reason: err instanceof DiscordApiError && err.status === 403 ? `Discord refused: @${role.name} is above the bot's own role` : (err as Error).message });
    }
  }
  const verb = add ? (ctx.dryRun ? "Would give" : "Gave") : ctx.dryRun ? "Would take" : "Took";
  return {
    text: [
      `${verb} @${role.name} ${add ? "to" : "from"} ${changed.length} member${changed.length === 1 ? "" : "s"}${changed.length ? `: ${changed.join(", ")}` : ""}`,
      ...(unchanged.length ? [`  already ${add ? "had it" : "without it"}: ${unchanged.join(", ")}`] : []),
      ...failed.map((f) => `  skipped ${f.member}: ${f.reason}`),
    ].join("\n"),
    data: { role: { id: role.id, name: role.name }, changed, unchanged, failed },
  };
}

type Search = { total_results?: number; messages?: { timestamp: string }[][]; code?: number; retry_after?: number };

/** One member's latest message and message count, from Discord's search (which may still be indexing). */
async function lastMessage(ctx: Context, guildId: string, userId: string): Promise<{ last: string | null; count: number }> {
  const path = `/guilds/${guildId}/messages/search?author_id=${userId}&sort_by=timestamp&sort_order=desc&limit=1&include_nsfw=true`;
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await ctx.api.request<Search>("GET", path);
    if (r?.code === 110000) {
      await new Promise((done) => setTimeout(done, Math.min(30, r.retry_after ?? 5) * 1000));
      continue;
    }
    return { last: r?.messages?.[0]?.[0]?.timestamp ?? null, count: r?.total_results ?? 0 };
  }
  throw new Error("Discord is still indexing this server for search; try `server activity` again in a few minutes");
}

const DAY = 86_400_000;

export const ROLE_COMMANDS: Command[] = [
  {
    path: ["server", "roles"],
    summary: "List the server's roles, highest first: color, members, and the permissions that matter",
    options: { guild: GUILD },
    async run(ctx, _a, o) {
      const guildId = await resolveGuild(ctx, o);
      const roles = (await getRoles(ctx, guildId)).sort((a, b) => b.position - a.position);
      let counts: Map<string, number> | null = null;
      try {
        const members = await getMembers(ctx, guildId);
        counts = new Map();
        for (const m of members) for (const r of m.roles ?? []) counts.set(r, (counts.get(r) ?? 0) + 1);
        counts.set(guildId, members.length);
      } catch {
        counts = null; // no Server Members intent: list the roles without counts
      }
      const rows = roles.map((r) => {
        const n = counts ? `${counts.get(r.id) ?? 0} members` : "? members";
        const flags = [r.managed ? "managed" : "", r.hoist ? "shown separately" : "", r.mentionable ? "mentionable" : ""].filter(Boolean).join(", ");
        return `${r.name}  (${r.id})  ${hex(r.color)} · ${n}${flags ? ` · ${flags}` : ""}\n    ${permsSummary(BigInt(r.permissions))}`;
      });
      return {
        text: rows.join("\n"),
        data: roles.map((r) => ({ ...r, members: counts?.get(r.id) ?? null, permission_names: permissionNames(BigInt(r.permissions)) })),
      };
    },
  },
  {
    path: ["server", "role", "create"],
    summary: "Create a role",
    args: [{ name: "name", description: "The role's name" }],
    options: { guild: GUILD, ...ROLE_OPTIONS },
    mutating: true,
    async run(ctx, args, o) {
      const name = args.join(" ");
      if (!name) throw new UsageError("Usage: stagedoor server role create <name> [--color #hex] [--permissions ...]");
      const body: Record<string, unknown> = { ...roleBody(o, null), name };
      if (body.permissions === undefined) body.permissions = "0"; // otherwise Discord copies @everyone's
      const guildId = await resolveGuild(ctx, o);
      const r = await ctx.send<Role>("POST", `/guilds/${guildId}/roles`, body);
      return r ? { text: `Created @${r.name} (${r.id})`, data: r } : { text: `Would create @${name}`, data: body };
    },
  },
  {
    path: ["server", "role", "edit"],
    summary: "Rename a role or change its color, permissions, or how it shows",
    args: [{ name: "role", description: "ID, name or @name (@everyone works too)" }],
    options: { guild: GUILD, name: { type: "string", description: "The new name" }, ...ROLE_OPTIONS },
    mutating: true,
    async run(ctx, args, o) {
      const key = args.join(" ");
      if (!key) throw new UsageError("Usage: stagedoor server role edit <role> [--name ...] [--color ...] [--permissions ...]");
      const guildId = await resolveGuild(ctx, o);
      const role = findRole(await getRoles(ctx, guildId), key);
      const body = roleBody(o, role);
      if (Object.keys(body).length === 0) throw new UsageError("Nothing to change; see `stagedoor help server role edit`");
      const r = await ctx.send<Role>("PATCH", `/guilds/${guildId}/roles/${role.id}`, body);
      const lines = [
        `${r ? "Changed" : "Would change"} @${role.name}`,
        ...(body.name !== undefined ? [`  name: ${role.name} → ${body.name}`] : []),
        ...(body.color !== undefined ? [`  color: ${hex(role.color)} → ${hex(body.color as number)}`] : []),
        ...(body.permissions !== undefined ? [`  permissions: ${permissionDiff(role.permissions, body.permissions as string)}`] : []),
        ...(body.hoist !== undefined ? [`  shown separately: ${body.hoist ? "yes" : "no"}`] : []),
        ...(body.mentionable !== undefined ? [`  mentionable: ${body.mentionable ? "yes" : "no"}`] : []),
      ];
      return { text: lines.join("\n"), data: r ?? { id: role.id, ...body } };
    },
  },
  {
    path: ["server", "role", "move"],
    summary: "Move a role up or down the list (higher roles win, and outrank lower ones)",
    args: [{ name: "role", description: "ID, name or @name" }],
    options: {
      guild: GUILD,
      above: { type: "string", description: "Put it just above this role" },
      below: { type: "string", description: "Put it just below this role" },
    },
    mutating: true,
    async run(ctx, args, o) {
      const key = args.join(" ");
      const target = str(o.above) ?? str(o.below);
      if (!key || !target || (str(o.above) && str(o.below))) throw new UsageError("Usage: stagedoor server role move <role> --above <role> | --below <role>");
      const guildId = await resolveGuild(ctx, o);
      const roles = (await getRoles(ctx, guildId)).sort((a, b) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      const role = findRole(roles, key);
      const anchor = findRole(roles, target);
      if (role.id === guildId) throw new UsageError("@everyone always stays at the bottom");
      // Lay the list out again from the bottom with the role in its new place, and send the positions that change.
      const order = roles.filter((r) => r.id !== role.id);
      const at = order.findIndex((r) => r.id === anchor.id) + (str(o.above) ? 1 : 0);
      if (at === 0) throw new UsageError("Nothing goes below @everyone");
      order.splice(at, 0, role);
      const changes = order.map((r, i) => ({ id: r.id, position: i })).filter((c, i) => (order[i] as Role).position !== c.position && c.id !== guildId);
      if (changes.length) await ctx.send("PATCH", `/guilds/${guildId}/roles`, changes);
      return { text: `${ctx.dryRun ? "Would move" : "Moved"} @${role.name} ${str(o.above) ? "above" : "below"} @${anchor.name}`, data: changes };
    },
  },
  {
    path: ["server", "role", "delete"],
    summary: "Delete a role (everyone who has it loses it)",
    args: [{ name: "role", description: "ID, name or @name" }],
    options: { guild: GUILD },
    mutating: true,
    destructive: true,
    async run(ctx, args, o) {
      const guildId = await resolveGuild(ctx, o);
      const role = findRole(await getRoles(ctx, guildId), args.join(" "));
      if (role.id === guildId) throw new UsageError("@everyone can't be deleted");
      if (role.managed) throw new UsageError(`@${role.name} belongs to an integration; remove the bot or integration instead`);
      await ctx.send("DELETE", `/guilds/${guildId}/roles/${role.id}`);
      return { text: `${ctx.dryRun ? "Would delete" : "Deleted"} @${role.name}`, data: { deleted: role } };
    },
  },
  {
    path: ["server", "role", "add"],
    summary: "Give a role to members",
    args: [
      { name: "role", description: "ID, name or @name" },
      { name: "member...", description: "Members by ID, username, display name or nickname (or comma-separated)" },
    ],
    options: { guild: GUILD },
    mutating: true,
    run: (ctx, args, o) => roleMembership(ctx, args, o, true),
  },
  {
    path: ["server", "role", "remove"],
    summary: "Take a role away from members",
    args: [
      { name: "role", description: "ID, name or @name" },
      { name: "member...", description: "Members by ID, username, display name or nickname (or comma-separated)" },
    ],
    options: { guild: GUILD },
    mutating: true,
    destructive: true,
    run: (ctx, args, o) => roleMembership(ctx, args, o, false),
  },
  {
    path: ["server", "channel", "permissions"],
    summary: "Allow or deny permissions for a role in one channel (e.g. make it read-only: --role @everyone --deny SendMessages)",
    args: [{ name: "channel", description: "ID, name or #name" }],
    options: {
      guild: GUILD,
      role: { type: "string", description: "The role (ID, name, or @everyone)" },
      allow: { type: "string", description: "Permissions to allow here, e.g. ViewChannel,SendMessages" },
      deny: { type: "string", description: "Permissions to deny here" },
      reset: { type: "boolean", description: "Remove this role's rule from the channel instead (back to the category's or server's)" },
    },
    mutating: true,
    async run(ctx, args, o) {
      const key = args.join(" ");
      if (!key || !str(o.role) || (o.reset !== true && str(o.allow) === undefined && str(o.deny) === undefined)) {
        throw new UsageError("Usage: stagedoor server channel permissions <channel> --role <role> [--allow ...] [--deny ...] | --reset");
      }
      const guildId = await resolveGuild(ctx, o);
      const [channels, roles] = await Promise.all([getChannels(ctx, guildId), getRoles(ctx, guildId)]);
      const channel = findChannel(channels, key);
      const role = findRole(roles, str(o.role) as string);
      if (o.reset === true) {
        await ctx.send("DELETE", `/channels/${channel.id}/permissions/${role.id}`);
        return { text: `${ctx.dryRun ? "Would remove" : "Removed"} ${roleTag(role)}'s rule from ${channel.name}`, data: { channel: channel.id, role: role.id, reset: true } };
      }
      const allow = parsePermissions(str(o.allow) ?? "0");
      const deny = parsePermissions(str(o.deny) ?? "0");
      if ((allow & deny) !== 0n) throw new UsageError(`Both allowed and denied: ${permissionNames(allow & deny).join(", ")}`);
      await ctx.send("PUT", `/channels/${channel.id}/permissions/${role.id}`, { type: 0, allow: allow.toString(), deny: deny.toString() });
      const parts = [...permissionNames(allow).map((n) => `+${n}`), ...permissionNames(deny).map((n) => `-${n}`)];
      return { text: `${ctx.dryRun ? "Would set" : "Set"} ${roleTag(role)} in ${channel.name}: ${parts.join(" ") || "(nothing either way)"}`, data: { channel: channel.id, role: role.id, allow: allow.toString(), deny: deny.toString() } };
    },
  },
  {
    path: ["server", "activity"],
    summary: "When each member last wrote a message, and how many they've written (Discord keeps no voice history)",
    options: {
      guild: GUILD,
      days: { type: "string", description: "Call members quiet if they haven't written in this many days (default 30)" },
      role: { type: "string", description: "Only members with this role" },
    },
    async run(ctx, _a, o) {
      const days = Number(str(o.days) ?? "30");
      if (!Number.isFinite(days) || days <= 0) throw new UsageError("--days must be a positive number");
      const guildId = await resolveGuild(ctx, o);
      const [guild, roles, members] = await Promise.all([getGuild(ctx, guildId), getRoles(ctx, guildId), getMembers(ctx, guildId)]);
      const only = str(o.role) ? findRole(roles, str(o.role) as string) : null;
      const names = new Map(roles.map((r) => [r.id, r.name]));
      const people = members.filter((m) => !m.user.bot && (!only || (m.roles ?? []).includes(only.id)));
      const rows: { id: string; username: string; nick: string | null; roles: string[]; joined: string | null; last: string | null; days: number | null; count: number; quiet: boolean }[] = [];
      try {
        for (const m of people) {
          const { last, count } = await lastMessage(ctx, guildId, m.user.id);
          const ago = last ? Math.floor((Date.now() - Date.parse(last)) / DAY) : null;
          rows.push({
            id: m.user.id,
            username: m.user.username,
            nick: m.nick ?? null,
            roles: (m.roles ?? []).map((r) => names.get(r) ?? r),
            joined: m.joined_at ?? null,
            last,
            days: ago,
            count,
            quiet: ago === null || ago > days,
          });
        }
      } catch (err) {
        if (err instanceof DiscordApiError && err.status === 403) {
          throw new DiscordApiError(err.status, err.code, `${err.message}. Searching messages needs the Message Content intent: run \`stagedoor intents on message-content\`.`, err.details);
        }
        throw err;
      }
      rows.sort((a, b) => (b.days ?? Number.POSITIVE_INFINITY) - (a.days ?? Number.POSITIVE_INFINITY) || a.count - b.count);
      const quiet = rows.filter((r) => r.quiet);
      const line = (r: (typeof rows)[number]) =>
        `${r.quiet ? "zz" : "  "} ${r.username}${r.nick ? ` ("${r.nick}")` : ""}  ${r.last ? `last wrote ${r.days} days ago` : "never wrote"} · ${r.count} messages · roles: ${r.roles.join(", ") || "(none)"}`;
      return {
        text: [`${guild.name}: ${quiet.length} of ${rows.length} members haven't written in ${days} days (zz). Voice activity isn't recorded by Discord.`, ...rows.map(line)].join("\n"),
        data: { days, members: rows },
      };
    },
  },
];
