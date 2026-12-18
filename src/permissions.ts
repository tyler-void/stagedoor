// Discord's permission bits (https://docs.discord.com/developers/topics/permissions), by the
// names the portal and the server settings show, without spaces.

import { UsageError } from "./errors.ts";

const BITS: [string, number][] = [
  ["CreateInstantInvite", 0], ["KickMembers", 1], ["BanMembers", 2], ["Administrator", 3], ["ManageChannels", 4],
  ["ManageGuild", 5], ["AddReactions", 6], ["ViewAuditLog", 7], ["PrioritySpeaker", 8], ["Stream", 9],
  ["ViewChannel", 10], ["SendMessages", 11], ["SendTTSMessages", 12], ["ManageMessages", 13], ["EmbedLinks", 14],
  ["AttachFiles", 15], ["ReadMessageHistory", 16], ["MentionEveryone", 17], ["UseExternalEmojis", 18], ["ViewGuildInsights", 19],
  ["Connect", 20], ["Speak", 21], ["MuteMembers", 22], ["DeafenMembers", 23], ["MoveMembers", 24],
  ["UseVAD", 25], ["ChangeNickname", 26], ["ManageNicknames", 27], ["ManageRoles", 28], ["ManageWebhooks", 29],
  ["ManageGuildExpressions", 30], ["UseApplicationCommands", 31], ["RequestToSpeak", 32], ["ManageEvents", 33], ["ManageThreads", 34],
  ["CreatePublicThreads", 35], ["CreatePrivateThreads", 36], ["UseExternalStickers", 37], ["SendMessagesInThreads", 38], ["UseEmbeddedActivities", 39],
  ["ModerateMembers", 40], ["ViewCreatorMonetizationAnalytics", 41], ["UseSoundboard", 42], ["CreateGuildExpressions", 43], ["CreateEvents", 44],
  ["UseExternalSounds", 45], ["SendVoiceMessages", 46], ["SetVoiceChannelStatus", 48], ["SendPolls", 49], ["UseExternalApps", 50],
  ["PinMessages", 51], ["BypassSlowmode", 52],
];

export const PERMISSIONS: Record<string, bigint> = Object.fromEntries(BITS.map(([name, bit]) => [name, 1n << BigInt(bit)]));

function bitOf(name: string): bigint {
  const key = Object.keys(PERMISSIONS).find((k) => k.toLowerCase() === name.toLowerCase());
  if (!key) throw new UsageError(`Unknown permission "${name}"; use a number or ${Object.keys(PERMISSIONS).join(", ")}`);
  return PERMISSIONS[key] as bigint;
}

/** A number, or names: "ViewChannel,SendMessages". */
export function parsePermissions(value: string): bigint {
  if (/^\d+$/.test(value)) return BigInt(value);
  let total = 0n;
  for (const name of value.split(",").map((s) => s.trim()).filter(Boolean)) total |= bitOf(name);
  return total;
}

/** "+A,-B" changes `current`; anything else replaces it, as parsePermissions reads it. */
export function changePermissions(current: bigint, value: string): bigint {
  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.some((p) => p.startsWith("+") || p.startsWith("-"))) return parsePermissions(value);
  let next = current;
  for (const p of parts) {
    if (p.startsWith("+")) next |= bitOf(p.slice(1));
    else if (p.startsWith("-")) next &= ~bitOf(p.slice(1));
    else throw new UsageError(`Mix of set and change in "${value}": prefix every permission with + or -, or none of them`);
  }
  return next;
}

export function permissionNames(bits: bigint): string[] {
  return Object.entries(PERMISSIONS).filter(([, b]) => (bits & b) !== 0n).map(([n]) => n);
}
