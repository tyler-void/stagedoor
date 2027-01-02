// mini-monster's settings: one JSON file (BOT_CONFIG, default /app/config/bot.json) that says which
// features are on and which roles and channels they use. The bot rereads it when it changes, so an
// agent (or a person) can turn a feature on or move it to another channel without a redeploy.
// config/bot.example.json shows every field.

import type { Pin, Rank } from "./logic.ts";

export interface BotConfig {
  guildId: string;
  timeZone: string;
  /** The language of the bot's own fixed texts (words.ts): "en" or "vi". Texts that are settings are in whatever you write them in. */
  words: "en" | "vi";
  /** Put before every slash command's name, e.g. "dev-" for a test bot: /dev-ask next to the real /ask. */
  commandPrefix: string;
  /**
   * A test bot's fence: when set, the bot answers and listens only in these channels (and their
   * threads), and everything that acts on the rest of the server is switched off (see scopeToChannels).
   */
  onlyChannels: string[];
  voice: { enabled: boolean; minHumans: number; ignoreChannels: string[] };
  beans: {
    enabled: boolean;
    perMessage: number;
    messageCooldownSeconds: number;
    perVoiceMinute: number;
    checkinBase: number;
    /** What's said when someone clocks in: {user}, {beans}, {streak}. `week` is added on every seventh day in a row, `already` answers a second /checkin. */
    checkinTexts: { done: string; week: string; already: string };
    checkinStreakBonus: number;
    windowDays: number;
    /** Members lose a rank only once the bot has watched for a whole window, and only if this is on. */
    demote: boolean;
    ranks: Rank[];
    announceChannelId: string | null;
  };
  /** The line under a voice room's name: the drinks on its table. {drinks}, {since} ("21h30"); `more` is for those past the first two, {n}; `late` takes over between these hours, and `crowd` over both from so many people on (0: never), without {drinks} too. */
  roomLine: { enabled: boolean; text: string; more: string; late: { from: number; to: number; text: string }; crowd: { people: number; text: string } };
  voiceRooms: { enabled: boolean; lobbyChannelId: string; categoryId: string | null; name: string; userLimit: number };
  gameRoles: { enabled: boolean; channelId: string; title: string; description: string; roles: { roleId: string; label: string; emoji?: string }[] };
  bestBrews: { enabled: boolean; channelId: string; emoji: string; threshold: number };
  greeter: { enabled: boolean; channelId: string; lines: string[] };
  /**
   * /order. `nag`: whoever sits down in voice without a drink gets a word (`lines`: {user}, {room}) in
   * `channelId`, with the menu as buttons, at most once in `againHours`; `happy` is said when they order.
   * `quiet` is the button to be left alone, `quietOn` and `quietOff` its answers.
   */
  order: { enabled: boolean; menu: Record<string, string[]>; nag: { enabled: boolean; channelId: string; afterSeconds: number; againHours: number; lines: string[]; happy: string[]; /** The label on the button with someone's usual drink, {drink} in it; empty: no such button. */ usual: string; quiet: string; quietOn: string; quietOff: string }; /** Members ask the bot for new drinks; administrators and `roleIds` decide in `channelId`. Texts: {user}, {drink}, {drinks}; `lines` are said when one is ordered and the AI wrote none. */ suggest: { enabled: boolean; channelId: string; roleIds: string[]; card: string; yes: string; no: string; off: string; saidYes: string; saidNo: string; saidOff: string; notYours: string; done: string; onMenu: string; lines: string[] } };
  customerOfTheDay: { enabled: boolean; roleId: string; channelId: string; hour: number; activeDays: number; lines: string[] };
  /** Badges for voice and chat habits, announced when earned; /achievements lists them. */
  achievements: { enabled: boolean; channelId: string | null };
  /** The week in review, posted once a week (weekday 0 = Sunday), with a few lines from the AI if it's on. */
  wrapped: { enabled: boolean; channelId: string; weekday: number; hour: number };
  /**
   * Opening hours: a line of `opening` at `open`; at `close` one of `closing` if people sit in voice ({n}), and once they've
   * gone one of `closed` with the day's `book` ({date}, {customers}, {orders}, {time}) and a `row` for each customer
   * ({user}, {time}, {items}; `nothing` for who ordered nothing), `more` for the rest ({n}), or `nobody`.
   */
  hours: { enabled: boolean; channelId: string; open: number; close: number; opening: string[]; closing: string[]; closed: string[]; book: string; row: string; more: string; nothing: string; nobody: string };
  /** A question or poll each evening to get people talking: from the AI if it's on, else from `prompts`. */
  evening: { enabled: boolean; channelId: string; hour: number; pollHours: number; /** Members may add answers to a poll; the AI reads each one first, so it needs `ai`. */ ownOptions: boolean; about: string; prompts: string[] };
  /**
   * The nickname ladder: once a day (at `hour`), every member's nickname becomes `format` with their
   * place on the leaderboard over `windowDays` as {n}. Never the server owner, bots or `exclude`;
   * their own nicknames come back when it's switched off. `pinned` fixes a member's number (user ID
   * to a number, or "last") whatever their activity. Members join or leave with /`command` on|off, or
   * by renaming themselves.
   */
  nicknames: { enabled: boolean; format: string; windowDays: number; hour: number; exclude: string[]; pinned: Record<string, Pin>; command: string };
  /** /table: the week in voice as coffee rings on one table, and Café Wrapped's picture when it's on. {week} in `title` is the week's number. Needs voice tracking. */
  table: { enabled: boolean; maxPeople: number; title: string; /** The parking ticket of the week's last guest, on Café Wrapped's table only. {name} in `note` is theirs. */ lastOut: { enabled: boolean; title: string; note: string } };
  /** /scarf: the week in voice as a knitted scarf; Café Wrapped's picture when there's no table. Needs voice tracking. */
  scarf: { enabled: boolean };
  /** The bot's own status: a line from `busy` while people are in voice ({n} is how many), else one from `empty`. Another line each hour. */
  status: { enabled: boolean; busy: string[]; empty: string[] };
  /** Days worth knowing about: "12-24" or "lunar 1-1" to what the day is. Evening topics mention them; the scarf gets a band. */
  occasions: Record<string, string>;
  /** daily-drip's match log, copied next to this bot by the server: Valorant in Wrapped and /ask. */
  valorant: { enabled: boolean; matchesFile: string };
  /** A small Claude model for the barista: /ask over the server's own messages, Wrapped lines, evening topics. */
  ai: {
    enabled: boolean;
    model: string;
    effort: "low" | "medium" | "high";
    dailyBudgetUsd: number;
    pricesPerMillion: { input: number; output: number; cacheRead: number; cacheWrite: number };
    persona: string;
    language: string;
    ask: { enabled: boolean; /** Also answer in the chat when someone tags the bot or replies to such an answer; the same limits. */ mentions: boolean; perUserPerHour: number; snippets: number; /** When the bot isn't sure an administrator ordered people moved: {user}, {people}, {room}. */ confirmMove: { ask: string; yes: string; no: string; notYours: string; dropped: string; gone: string } };
    /** Messages kept, on this server only, so /ask can find them. Off-limits channels are never kept. keepDays and backfillPerChannel: 0 = no limit (the whole history). */
    /** The notebook: a few notes per member, written at `hour` from what they said themselves where every reader of `channelId` can read. Each goes after `days`, unless it came up again. */
    memory: { enabled: boolean; channelId: string; perPerson: number; days: number; hour: number };
    index: { enabled: boolean; excludeChannels: string[]; includeBots: string[]; keepDays: number; backfillPerChannel: number };
  };
}

const DEFAULTS: BotConfig = {
  guildId: "",
  timeZone: "UTC",
  words: "en",
  commandPrefix: "",
  onlyChannels: [],
  voice: { enabled: false, minHumans: 2, ignoreChannels: [] },
  beans: {
    enabled: false,
    perMessage: 1,
    messageCooldownSeconds: 60,
    perVoiceMinute: 1,
    checkinBase: 10,
    checkinTexts: { done: "☕ {user} clocked in! +{beans} beans · streak 🔥 {streak}", week: "· a whole week, the next coffee's on the house!", already: "You already clocked in today ☕ (streak: 🔥 {streak}). Come back tomorrow!" },
    checkinStreakBonus: 2,
    windowDays: 30,
    demote: false,
    ranks: [],
    announceChannelId: null,
  },
  roomLine: { enabled: false, text: "{drinks}, since {since}", more: "+{n} more", late: { from: 2, to: 6, text: "{drinks}, and nobody wants to go home" }, crowd: { people: 0, text: "so many people, one more stool, {drinks}" } },
  voiceRooms: { enabled: false, lobbyChannelId: "", categoryId: null, name: "🪑 {name}'s table", userLimit: 0 },
  gameRoles: { enabled: false, channelId: "", title: "Pick your games", description: "Press a button to get pinged for that game; press it again to stop.", roles: [] },
  bestBrews: { enabled: false, channelId: "", emoji: "☕", threshold: 5 },
  greeter: { enabled: false, channelId: "", lines: ["Welcome to {server}, {user}! ☕"] },
  order: {
    enabled: false,
    menu: {},
    nag: {
      enabled: false, channelId: "", afterSeconds: 60, againHours: 3,
      lines: ["{user}, you're sitting in {room} without a drink. What will it be?"],
      happy: ["That's more like it, {user}. Stay as long as you like."],
      usual: "",
      quiet: "🔕 Leave me alone", quietOn: "Fine. Press it again if you miss me.", quietOff: "I'm watching you again.",
    },
    suggest: {
      enabled: false, channelId: "", roleIds: [],
      card: "🧪 {user} would like **{drink}** on the menu.", yes: "✅ Put it on", no: "❌ No", off: "🗑️ Take it off",
      saidYes: "✅ {user} said yes: from tomorrow.", saidNo: "❌ {user} said no.", saidOff: "🗑️ {user} took it off the menu.",
      notYours: "That's not for you to decide.", done: "That's decided already.", onMenu: "🆕 New on the menu: {drinks}.", lines: ["{drink} for {for}."],
    },
  },
  customerOfTheDay: { enabled: false, roleId: "", channelId: "", hour: 9, activeDays: 7, lines: ["🌟 Today's customer of the day is {user}!"] },
  achievements: { enabled: false, channelId: null },
  nicknames: { enabled: false, format: "{n}", windowDays: 30, hour: 0, exclude: [], pinned: {}, command: "ladder" },
  table: { enabled: false, maxPeople: 12, title: "Table 1, week {week}", lastOut: { enabled: false, title: "PARKING TICKET", note: "{name} · last out" } },
  scarf: { enabled: false },
  status: { enabled: false, busy: ["☕ {n} in the café"], empty: ["🪑 The café is empty"] },
  occasions: {},
  valorant: { enabled: false, matchesFile: "/app/feeds/matches.jsonl" },
  hours: {
    enabled: false, channelId: "", open: 7, close: 22,
    opening: ["☀️ Good morning, we're open."], closing: ["🌙 It's late. I'll lock up once you've all gone home."], closed: ["🔒 That's everybody. Closed."],
    book: "📒 **{date}**: {customers} customers, {orders} orders, {time} in voice", row: "{user} · {time} · {items}", more: "and {n} more", nothing: "ordered nothing", nobody: "📒 Nobody came today.",
  },
  wrapped: { enabled: false, channelId: "", weekday: 0, hour: 21 },
  evening: { enabled: false, channelId: "", hour: 20, pollHours: 4, ownOptions: true, about: "a group of friends who chat, hang out in voice and play games", prompts: ["What's the best thing that happened to you this week?"] },
  ai: {
    enabled: false,
    model: "claude-haiku-5-5",
    effort: "low",
    dailyBudgetUsd: 0.5,
    pricesPerMillion: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    persona: "You are the barista of a cosy online café, a Discord server for a group of friends. You're warm, a little cheeky, and brief.",
    language: "English",
    ask: { enabled: true, mentions: false, perUserPerHour: 10, snippets: 20, confirmMove: { ask: "{user}, move {people} to {room}?", yes: "Move them", no: "No", notYours: "Not your call.", dropped: "Nobody moved.", gone: "Too late: ask me again." } },
    memory: { enabled: false, channelId: "", perPerson: 8, days: 60, hour: 5 },
    index: { enabled: true, excludeChannels: [], includeBots: [], keepDays: 0, backfillPerChannel: 0 },
  },
};

const SNOWFLAKE = /^\d{15,25}$/;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The defaults with the file's values laid over them, object by object; lists are replaced whole. "$" keys are notes. */
function merge(base: unknown, over: unknown): unknown {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) if (!k.startsWith("$")) out[k] = merge(base[k], v);
  return out;
}

/** Fills defaults in and checks what each enabled feature needs; throws with every problem at once. */
export function parseConfig(input: unknown, options: { scope?: boolean } = {}): BotConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("the config must be a JSON object");
  const raw = input as Record<string, any>;
  for (const key of Object.keys(raw)) if (!key.startsWith("$") && !(key in DEFAULTS)) throw new Error(`unknown setting "${key}"`);
  const c = merge(DEFAULTS, raw) as BotConfig;
  const problems: string[] = [];
  const id = (path: string, v: unknown) => {
    if (typeof v !== "string" || !SNOWFLAKE.test(v)) problems.push(`${path} must be a Discord ID (digits), not ${JSON.stringify(v)}`);
  };
  id("guildId", c.guildId);
  if (c.words !== "en" && c.words !== "vi") problems.push('words must be "en" or "vi"');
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
  if (!isPlain(c.roomLine) || !isPlain(c.roomLine.late) || !isPlain(c.roomLine.crowd)) problems.push("roomLine, roomLine.late and roomLine.crowd must be objects");
  else {
    const { text, more, late, crowd } = c.roomLine;
    if (crowd.people !== 0 && !(Number.isInteger(crowd.people) && crowd.people >= 2 && crowd.people <= 99)) problems.push("roomLine.crowd.people must be 2 to 99, or 0 for never");
    for (const [at, words, needs] of [["text", text, "{drinks}"], ["more", more, "{n}"], ["late.text", late.text, "{drinks}"], ["crowd.text", crowd.text, "{drinks}"]] as const) if (typeof words !== "string" || !words.includes(needs)) problems.push(`roomLine.${at} must be a text with ${needs}`);
    for (const key of ["from", "to"] as const) if (!Number.isInteger(late[key]) || late[key] < 0 || late[key] > 23) problems.push(`roomLine.late.${key} must be 0-23`);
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
  if (!isPlain(c.order.nag)) problems.push("order.nag must be an object");
  else if (c.order.enabled && c.order.nag.enabled) {
    const n = c.order.nag;
    if (!SNOWFLAKE.test(n.channelId)) problems.push("order.nag.channelId must be a channel ID");
    if (!(n.afterSeconds >= 0 && n.afterSeconds <= 3600)) problems.push("order.nag.afterSeconds must be 0 to 3600");
    if (!(n.againHours > 0)) problems.push("order.nag.againHours must be more than 0");
    for (const key of ["lines", "happy"] as const) if (!Array.isArray(n[key]) || (key === "lines" && n[key].length === 0) || n[key].some((l) => typeof l !== "string" || !l.trim())) problems.push(`order.nag.${key} must be a list of lines`);
    if (typeof n.usual !== "string" || (n.usual && !n.usual.includes("{drink}"))) problems.push("order.nag.usual must be empty or a text with {drink}");
    for (const key of ["quiet", "quietOn", "quietOff"] as const) if (typeof n[key] !== "string" || !n[key].trim()) problems.push(`order.nag.${key} must be a text`);
  }
  if (!isPlain(c.order.suggest)) problems.push("order.suggest must be an object");
  else if (c.order.enabled && c.order.suggest.enabled) {
    const { enabled, channelId, roleIds, lines, ...texts } = c.order.suggest;
    if (!SNOWFLAKE.test(channelId)) problems.push("order.suggest.channelId must be a channel ID");
    if (!Array.isArray(roleIds) || roleIds.some((r) => !SNOWFLAKE.test(r))) problems.push("order.suggest.roleIds must be role IDs");
    if (!Array.isArray(lines) || lines.length === 0 || lines.some((l) => typeof l !== "string" || !l.includes("{for}"))) problems.push("order.suggest.lines need {for}");
    for (const [key, text] of Object.entries(texts)) if (typeof text !== "string" || !text.trim()) problems.push(`order.suggest.${key} must be a text`);
  }
  for (const [at, texts] of [["ai.ask.confirmMove", c.ai.ask.confirmMove], ["beans.checkinTexts", c.beans.checkinTexts]] as const) {
    if (!isPlain(texts)) problems.push(`${at} must be an object`);
    else for (const [key, text] of Object.entries(texts)) if (typeof text !== "string" || !text.trim()) problems.push(`${at}.${key} must be a text`);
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
  if (c.achievements.enabled && c.achievements.channelId !== null) id("achievements.channelId", c.achievements.channelId);
  if (!isPlain(c.hours)) problems.push("hours must be an object");
  else if (c.hours.enabled) {
    const h = c.hours;
    id("hours.channelId", h.channelId);
    for (const key of ["open", "close"] as const) if (!Number.isInteger(h[key]) || h[key] < 0 || h[key] > 23) problems.push(`hours.${key} must be 0-23`);
    if (h.open >= h.close) problems.push("hours.close must be later in the day than hours.open");
    for (const key of ["opening", "closing", "closed"] as const) if (!Array.isArray(h[key]) || h[key].length === 0 || h[key].some((l) => typeof l !== "string" || !l.trim() || l.length > 300)) problems.push(`hours.${key} must be a list of lines, up to 300 characters each`);
    for (const key of ["book", "row", "more", "nothing", "nobody"] as const) if (typeof h[key] !== "string" || !h[key].trim() || h[key].length > 200) problems.push(`hours.${key} must be a text of at most 200 characters`);
  }
  if (c.wrapped.enabled) {
    id("wrapped.channelId", c.wrapped.channelId);
    if (!(c.wrapped.weekday >= 0 && c.wrapped.weekday <= 6)) problems.push("wrapped.weekday must be 0 (Sunday) to 6");
    if (!(c.wrapped.hour >= 0 && c.wrapped.hour <= 23)) problems.push("wrapped.hour must be 0-23");
  }
  if (c.evening.enabled) {
    id("evening.channelId", c.evening.channelId);
    if (!(c.evening.hour >= 0 && c.evening.hour <= 23)) problems.push("evening.hour must be 0-23");
    if (!(c.evening.pollHours >= 1 && c.evening.pollHours <= 768)) problems.push("evening.pollHours must be 1-768");
    if (!c.evening.prompts.length) problems.push("evening.prompts needs at least one, for when the AI is off");
  }
  if (c.nicknames.enabled) {
    if (!c.nicknames.format.includes("{n}")) problems.push("nicknames.format needs {n}, the member's place");
    if (c.nicknames.format.replace("{n}", "999").length > 32) problems.push("nicknames.format is too long for a 32-character nickname");
    if (!(c.nicknames.windowDays >= 1)) problems.push("nicknames.windowDays must be 1 or more");
    if (!(c.nicknames.hour >= 0 && c.nicknames.hour <= 23)) problems.push("nicknames.hour must be 0-23");
    if (!/^[a-z0-9_-]{1,22}$/.test(c.nicknames.command)) problems.push("nicknames.command may only use a-z, 0-9, - and _ (1-22)");
    c.nicknames.exclude.forEach((x, i) => id(`nicknames.exclude[${i}]`, x));
    if (!isPlain(c.nicknames.pinned)) problems.push("nicknames.pinned must be an object of user ID to a number or \"last\"");
    else for (const [user, pin] of Object.entries(c.nicknames.pinned)) {
      id(`nicknames.pinned key`, user);
      if (pin !== "last" && !(Number.isInteger(pin) && pin >= 0)) problems.push(`nicknames.pinned["${user}"] must be a whole number (0 or more) or "last"`);
    }
  }
  if (c.ai.enabled) {
    if (!(c.ai.dailyBudgetUsd > 0)) problems.push("ai.dailyBudgetUsd must be more than 0");
    if (!["low", "medium", "high"].includes(c.ai.effort)) problems.push("ai.effort must be low, medium or high");
    c.ai.index.excludeChannels.forEach((x, i) => id(`ai.index.excludeChannels[${i}]`, x));
    c.ai.index.includeBots.forEach((x, i) => id(`ai.index.includeBots[${i}]`, x));
    const mem = c.ai.memory;
    if (!isPlain(mem)) problems.push("ai.memory must be an object");
    else if (mem.enabled) {
      id("ai.memory.channelId", mem.channelId);
      if (!(Number.isInteger(mem.perPerson) && mem.perPerson >= 1 && mem.perPerson <= 20)) problems.push("ai.memory.perPerson must be 1 to 20");
      if (!(mem.days >= 1)) problems.push("ai.memory.days must be 1 or more");
      if (!(Number.isInteger(mem.hour) && mem.hour >= 0 && mem.hour <= 23)) problems.push("ai.memory.hour must be 0-23");
    }
    if (!(c.ai.index.keepDays >= 0) || !(c.ai.index.backfillPerChannel >= 0)) problems.push("ai.index.keepDays and backfillPerChannel must be 0 (no limit) or more");
  }
  if (c.status.enabled) for (const key of ["busy", "empty"] as const) if (!Array.isArray(c.status[key]) || c.status[key].length === 0 || c.status[key].some((l) => typeof l !== "string" || !l.trim())) problems.push(`status.${key} needs at least one line of text`);
  if (c.table.enabled && !(Number.isInteger(c.table.maxPeople) && c.table.maxPeople >= 1 && c.table.maxPeople <= 12)) problems.push("table.maxPeople must be 1 to 12");
  if (!isPlain(c.table.lastOut)) problems.push("table.lastOut must be an object");
  else for (const key of ["title", "note"] as const) if (typeof c.table.lastOut[key] !== "string" || !c.table.lastOut[key].trim() || c.table.lastOut[key].length > 60 || /\p{Cc}/u.test(c.table.lastOut[key])) problems.push(`table.lastOut.${key} must be one line of text, at most 60 characters`);
  if (!isPlain(c.occasions)) problems.push('occasions must be an object of "12-24" or "lunar 1-1" to a name');
  else for (const [day, name] of Object.entries(c.occasions)) {
    if (!/^(\d\d-\d\d|lunar \d{1,2}-\d{1,2})$/.test(day)) problems.push(`occasions["${day}"]: write days as "12-24" or "lunar 1-1"`);
    if (typeof name !== "string" || !name) problems.push(`occasions["${day}"] needs a name`);
  }
  if (!/^[a-z0-9_-]{0,10}$/.test(c.commandPrefix)) problems.push("commandPrefix may only use a-z, 0-9, - and _ (at most 10)");
  c.onlyChannels.forEach((x, i) => id(`onlyChannels[${i}]`, x));
  if (problems.length) throw new Error(problems.join("; "));
  return c.onlyChannels.length && options.scope !== false ? scopeToChannels(c).config : c;
}

/**
 * A test bot keeps to its channels. Whatever would act on the rest of the server is switched off,
 * whatever the file says: role changes (ranks, game roles, customer of the day), nicknames, voice rooms, voice
 * tracking (it would record everyone in voice), greetings, and posts aimed at other channels. The
 * notes say what was switched off, for the startup log.
 */
export function scopeToChannels(input: BotConfig): { config: BotConfig; notes: string[] } {
  const c = structuredClone(input);
  const allowed = new Set(c.onlyChannels);
  const notes: string[] = [];
  const off = (what: string, on: boolean, turnOff: () => void) => {
    if (!on) return;
    turnOff();
    notes.push(what);
  };
  off("voice tracking", c.voice.enabled, () => (c.voice.enabled = false));
  off("rank roles", c.beans.ranks.length > 0, () => (c.beans.ranks = []));
  off("nicknames", c.nicknames.enabled, () => (c.nicknames.enabled = false));
  off("voice rooms", c.voiceRooms.enabled, () => (c.voiceRooms.enabled = false));
  off("game roles", c.gameRoles.enabled, () => (c.gameRoles.enabled = false));
  off("greetings", c.greeter.enabled, () => (c.greeter.enabled = false));
  off("customer of the day", c.customerOfTheDay.enabled, () => (c.customerOfTheDay.enabled = false));
  off("announcements outside the test channels", c.beans.announceChannelId !== null && !allowed.has(c.beans.announceChannelId), () => (c.beans.announceChannelId = null));
  off("achievement posts outside the test channels", c.achievements.channelId !== null && !allowed.has(c.achievements.channelId), () => (c.achievements.channelId = null));
  off("the guard's nagging outside the test channels", c.order.nag.enabled && !allowed.has(c.order.nag.channelId), () => (c.order.nag.enabled = false));
  off("ideas for drinks outside the test channels", c.order.suggest.enabled && !allowed.has(c.order.suggest.channelId), () => (c.order.suggest.enabled = false));
  off("best-brews outside the test channels", c.bestBrews.enabled && !allowed.has(c.bestBrews.channelId), () => (c.bestBrews.enabled = false));
  off("the opening hours outside the test channels", c.hours.enabled && !allowed.has(c.hours.channelId), () => (c.hours.enabled = false));
  off("the notebook outside the test channels", c.ai.memory.enabled && !allowed.has(c.ai.memory.channelId), () => (c.ai.memory.enabled = false));
  off("Café Wrapped outside the test channels", c.wrapped.enabled && !allowed.has(c.wrapped.channelId), () => (c.wrapped.enabled = false));
  off("evening topics outside the test channels", c.evening.enabled && !allowed.has(c.evening.channelId), () => (c.evening.enabled = false));
  return { config: c, notes };
}

/** Whether a channel (or a thread in it) is one the bot may act in. Everything is, unless onlyChannels is set. */
export function inScope(c: BotConfig, channelId: string | null | undefined, parentId?: string | null): boolean {
  if (!c.onlyChannels.length) return true;
  return Boolean((channelId && c.onlyChannels.includes(channelId)) || (parentId && c.onlyChannels.includes(parentId)));
}
