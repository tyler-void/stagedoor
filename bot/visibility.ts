// Who may hear what: /ask answers in the open, so a message may only be used in an answer if
// everyone who can read the answer could also have read the message where it was written. Anything
// that can't be worked out (a deleted channel, a member list that won't load) counts as not visible.

import { type AnyThreadChannel, ChannelType, type Guild, type GuildBasedChannel, type GuildMember, PermissionFlagsBits, type Role, type VoiceBasedChannel } from "discord.js";
import type { Ctx } from "./context.ts";

type Place = GuildBasedChannel | AnyThreadChannel;

/** Channels that are gone or closed to the bot, so they aren't asked about again until a restart. */
const gone = new Set<string>();

function canRead(place: Place, who: GuildMember | Role): boolean {
  const p = place.permissionsFor(who);
  if (!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return false;
  // The text chat of a voice channel is only for those who may join it.
  return !place.isVoiceBased() || p.has(PermissionFlagsBits.Connect);
}

/** Servers whose full member list is here. Without it, who can read a channel is a guess, and nothing is named on a guess. */
const whole = new WeakSet<Guild>();

/** Sees to it that the full member list is here (after a start, only some are); false when it can't be had. */
export async function loadMembers(ctx: Ctx): Promise<boolean> {
  const guild = ctx.guild();
  if (guild.members.cache.size < guild.memberCount) {
    whole.delete(guild);
    try {
      await guild.members.fetch();
    } catch (err) {
      ctx.log(`the member list didn't load, so no messages or rooms are used: ${(err as Error).message}`);
      return false;
    }
  }
  whole.add(guild);
  return true;
}

/** Everyone who can read an answer posted in `here`, and @everyone where that's open. */
function readersOf(guild: Guild, here: Place): (GuildMember | Role)[] {
  const sees = (who: GuildMember | Role) => here.permissionsFor(who)?.has(PermissionFlagsBits.ViewChannel) ?? false;
  const readers: (GuildMember | Role)[] = [...guild.members.cache.filter((m) => !m.user.bot && sees(m)).values()];
  // The answer stays up: in an open channel, whoever joins later reads it too.
  const everyone = guild.roles.everyone;
  if (sees(everyone)) readers.push(everyone);
  return readers;
}

/**
 * The voice rooms whose company may be named in an answer posted in `hereId`: those all its readers
 * see in their own channel list. A locked room counts, since Discord shows who sits in it. None until
 * loadMembers has worked.
 */
export function roomsFrom(guild: Guild, hereId: string): VoiceBasedChannel[] {
  if (!whole.has(guild) || guild.members.cache.size < guild.memberCount) return [];
  const here = guild.channels.cache.get(hereId);
  const readers = here ? readersOf(guild, here) : [];
  if (readers.length === 0) return [];
  return [...guild.channels.cache.values()].filter((c): c is VoiceBasedChannel => c.isVoiceBased() && readers.every((r) => c.permissionsFor(r)?.has(PermissionFlagsBits.ViewChannel) ?? false));
}

/** Every channel and thread whose messages may be used in an answer posted in `hereId`, that one included. */
export function visibleFrom(guild: Guild, hereId: string): Set<string> {
  const here = guild.channels.cache.get(hereId);
  const out = new Set<string>();
  if (!here) return out;
  const readers = readersOf(guild, here);
  if (readers.length === 0) return out;
  // The place itself too: where history can't be scrolled back, an answer doesn't quote it either.
  if (readers.every((r) => canRead(here, r))) out.add(hereId);
  for (const place of guild.channels.cache.values()) {
    if (place.type === ChannelType.PrivateThread) continue; // for the people in it: only `here` itself may be one
    if (readers.every((r) => canRead(place, r))) out.add(place.id);
  }
  return out;
}

/**
 * visibleFrom, with what it needs loaded first: the full member list (after a start, only some are
 * in the cache) and the archived threads the index knows about (not in the cache at all).
 */
export async function loadVisible(ctx: Ctx, hereId: string): Promise<Set<string>> {
  const guild = ctx.guild();
  if (!(await loadMembers(ctx))) return new Set();
  const missing = ctx.store.indexedChannels().filter((id) => !guild.channels.cache.has(id) && !gone.has(id) && /^\d+$/.test(id));
  await Promise.all(
    missing.map((id) =>
      guild.channels.fetch(id).catch((err) => {
        if ([10003, 50001].includes((err as { code?: number }).code ?? 0)) gone.add(id); // Unknown Channel, Missing Access
      }),
    ),
  );
  return visibleFrom(guild, hereId);
}
