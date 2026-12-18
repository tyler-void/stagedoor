// mini-monster's settings: one JSON file (BOT_CONFIG, default /app/config/bot.json) that says which
// features are on and which roles and channels they use. The bot rereads it when it changes, so an
// agent (or a person) can turn a feature on or move it to another channel without a redeploy.
// config/bot.example.json shows every field.

import type { Rank } from "./logic.ts";

export interface BotConfig {
  guildId: string;
  timeZone: string;
  voice: { enabled: boolean; minHumans: number; ignoreChannels: string[] };
  beans: {
    enabled: boolean;
    perMessage: number;
    messageCooldownSeconds: number;
    perVoiceMinute: number;
    checkinBase: number;
    checkinStreakBonus: number;
    windowDays: number;
    /** Members lose a rank only once the bot has watched for a whole window, and only if this is on. */
    demote: boolean;
    ranks: Rank[];
    announceChannelId: string | null;
  };
  voiceRooms: { enabled: boolean; lobbyChannelId: string; categoryId: string | null; name: string; userLimit: number };
  gameRoles: { enabled: boolean; channelId: string; title: string; description: string; roles: { roleId: string; label: string; emoji?: string }[] };
  bestBrews: { enabled: boolean; channelId: string; emoji: string; threshold: number };
  greeter: { enabled: boolean; channelId: string; lines: string[] };
  order: { enabled: boolean; menu: Record<string, string[]> };
  customerOfTheDay: { enabled: boolean; roleId: string; channelId: string; hour: number; activeDays: number; lines: string[] };
}

const DEFAULTS: BotConfig = {
  guildId: "",
  timeZone: "UTC",
  voice: { enabled: false, minHumans: 2, ignoreChannels: [] },
  beans: {
    enabled: false,
    perMessage: 1,
    messageCooldownSeconds: 60,
    perVoiceMinute: 1,
    checkinBase: 10,
    checkinStreakBonus: 2,
    windowDays: 30,
    demote: false,
    ranks: [],
    announceChannelId: null,
  },
  voiceRooms: { enabled: false, lobbyChannelId: "", categoryId: null, name: "🪑 {name}'s table", userLimit: 0 },
  gameRoles: { enabled: false, channelId: "", title: "Pick your games", description: "Press a button to get pinged for that game; press it again to stop.", roles: [] },
  bestBrews: { enabled: false, channelId: "", emoji: "☕", threshold: 5 },
  greeter: { enabled: false, channelId: "", lines: ["Welcome to {server}, {user}! ☕"] },
  order: { enabled: false, menu: {} },
  customerOfTheDay: { enabled: false, roleId: "", channelId: "", hour: 9, activeDays: 7, lines: ["🌟 Today's customer of the day is {user}!"] },
};

const SNOWFLAKE = /^\d{15,25}$/;

/** Fills defaults in and checks what each enabled feature needs; throws with every problem at once. */
export function parseConfig(input: unknown): BotConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("the config must be a JSON object");
  const raw = input as Record<string, any>;
  const merged = { ...DEFAULTS } as Record<string, any>;
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith("$")) continue; // "$comment" and the like
    if (!(key in DEFAULTS)) throw new Error(`unknown setting "${key}"`);
    const base = (DEFAULTS as unknown as Record<string, unknown>)[key];
    merged[key] = typeof base === "object" && base !== null && !Array.isArray(base) ? { ...base, ...value } : value;
  }
  const c = merged as BotConfig;
  const problems: string[] = [];
  const id = (path: string, v: unknown) => {
    if (typeof v !== "string" || !SNOWFLAKE.test(v)) problems.push(`${path} must be a Discord ID (digits), not ${JSON.stringify(v)}`);
  };
  id("guildId", c.guildId);
  try {
    new Intl.DateTimeFormat("en", { timeZone: c.timeZone });
  } catch {
    problems.push(`timeZone "${c.timeZone}" isn't a time zone (try Asia/Ho_Chi_Minh)`);
  }
  if (c.beans.enabled) {
    if (!Array.isArray(c.beans.ranks)) problems.push("beans.ranks must be a list");
    else c.beans.ranks.forEach((r, i) => {
      id(`beans.ranks[${i}].roleId`, r.roleId);
      if (typeof r.beans !== "number" || r.beans < 0) problems.push(`beans.ranks[${i}].beans must be 0 or more`);
      if (typeof r.name !== "string" || !r.name) problems.push(`beans.ranks[${i}].name is missing`);
    });
    if (c.beans.announceChannelId !== null) id("beans.announceChannelId", c.beans.announceChannelId);
    if (!(c.beans.windowDays >= 1)) problems.push("beans.windowDays must be 1 or more");
  }
  if (c.voiceRooms.enabled) {
    id("voiceRooms.lobbyChannelId", c.voiceRooms.lobbyChannelId);
    if (c.voiceRooms.categoryId !== null) id("voiceRooms.categoryId", c.voiceRooms.categoryId);
  }
  if (c.gameRoles.enabled) {
    id("gameRoles.channelId", c.gameRoles.channelId);
    if (!Array.isArray(c.gameRoles.roles) || c.gameRoles.roles.length === 0 || c.gameRoles.roles.length > 25) problems.push("gameRoles.roles needs 1-25 roles");
    else c.gameRoles.roles.forEach((r, i) => {
      id(`gameRoles.roles[${i}].roleId`, r.roleId);
      if (!r.label || r.label.length > 80) problems.push(`gameRoles.roles[${i}].label needs 1-80 characters`);
    });
  }
  if (c.bestBrews.enabled) {
    id("bestBrews.channelId", c.bestBrews.channelId);
    if (!(c.bestBrews.threshold >= 1)) problems.push("bestBrews.threshold must be 1 or more");
  }
  if (c.greeter.enabled) {
    id("greeter.channelId", c.greeter.channelId);
    if (!c.greeter.lines.length) problems.push("greeter.lines needs at least one line");
  }
  if (c.order.enabled) {
    const drinks = Object.keys(c.order.menu);
    if (drinks.length === 0 || drinks.length > 25) problems.push("order.menu needs 1-25 drinks");
    for (const d of drinks) if (!Array.isArray(c.order.menu[d]) || !c.order.menu[d]?.length) problems.push(`order.menu["${d}"] needs at least one line`);
  }
  if (c.customerOfTheDay.enabled) {
    id("customerOfTheDay.roleId", c.customerOfTheDay.roleId);
    id("customerOfTheDay.channelId", c.customerOfTheDay.channelId);
    if (!(c.customerOfTheDay.hour >= 0 && c.customerOfTheDay.hour <= 23)) problems.push("customerOfTheDay.hour must be 0-23");
  }
  if (problems.length) throw new Error(problems.join("; "));
  return c;
}
