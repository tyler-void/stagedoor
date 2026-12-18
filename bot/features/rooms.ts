// "Grab a table": joining the lobby voice channel makes a voice room of your own next to it and
// moves you in; you can rename it, limit it and move people. It's deleted once everyone leaves.

import { ChannelType, Events, type GuildMember, OverwriteType, PermissionFlagsBits, type VoiceBasedChannel } from "discord.js";
import type { Ctx, Feature } from "../context.ts";
import { fill } from "../logic.ts";

async function deleteIfEmpty(ctx: Ctx, channelId: string) {
  const channel = ctx.guild().channels.cache.get(channelId);
  if (!channel) {
    ctx.store.removeVoiceRoom(channelId);
    return;
  }
  if (!channel.isVoiceBased() || channel.members.size > 0) return;
  try {
    await channel.delete("voice room empty");
    ctx.log(`rooms: deleted empty ${channel.name}`);
  } catch (err) {
    ctx.log(`rooms: couldn't delete ${channel.name}: ${(err as Error).message}`);
    return;
  }
  ctx.store.removeVoiceRoom(channelId);
}

async function openRoom(ctx: Ctx, member: GuildMember, lobby: VoiceBasedChannel) {
  const c = ctx.config().voiceRooms;
  const parentId = c.categoryId ?? lobby.parentId;
  const parent = parentId ? ctx.guild().channels.cache.get(parentId) : null;
  // The room starts with its category's permissions, plus room management for its owner.
  const inherited = parent && "permissionOverwrites" in parent ? [...parent.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) : [];
  const room = await ctx.guild().channels.create({
    name: fill(c.name, { name: member.displayName }).slice(0, 100),
    type: ChannelType.GuildVoice,
    parent: parentId ?? undefined,
    userLimit: c.userLimit || undefined,
    permissionOverwrites: [
      ...inherited.filter((o) => o.id !== member.id),
      { id: member.id, type: OverwriteType.Member, allow: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers, PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel] },
    ],
    reason: `voice room for ${member.user.username}`,
  });
  ctx.store.addVoiceRoom(room.id, member.id);
  ctx.log(`rooms: opened ${room.name}`);
  try {
    await member.voice.setChannel(room, "moved into their voice room");
  } catch {
    await deleteIfEmpty(ctx, room.id); // they left before the move
  }
}

export const rooms: Feature = {
  name: "voiceRooms",

  attach(ctx) {
    ctx.client.on(Events.VoiceStateUpdate, async (before, after) => {
      const c = ctx.config();
      if (!c.voiceRooms.enabled || after.guild.id !== c.guildId) return;
      const owned = new Set(ctx.store.voiceRooms().map((r) => r.channelId));
      if (before.channelId && before.channelId !== after.channelId && owned.has(before.channelId)) await deleteIfEmpty(ctx, before.channelId);
      if (after.channelId === c.voiceRooms.lobbyChannelId && after.member && !after.member.user.bot && after.channel) {
        try {
          await openRoom(ctx, after.member, after.channel);
        } catch (err) {
          ctx.log(`rooms: couldn't open a room for ${after.member.user.username}: ${(err as Error).message}`);
        }
      }
    });
  },

  async sync(ctx) {
    // Rooms left empty while the bot was away.
    for (const r of ctx.store.voiceRooms()) await deleteIfEmpty(ctx, r.channelId);
  },
};
