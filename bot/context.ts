import type { ButtonInteraction, ChatInputCommandInteraction, Client, Guild, ModalSubmitInteraction, RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import type { BotConfig } from "./config.ts";
import type { Store } from "./store.ts";

export interface Ctx {
  client: Client<true>;
  store: Store;
  /** The current settings: always read through this, since they can change while running. */
  config(): BotConfig;
  guild(): Guild;
  log(message: string): void;
  now(): Date;
  /** Registers the slash commands again, after something they list has changed. */
  refreshCommands?(): Promise<void>;
}

/** One thing the bot does. Every handler checks its own `enabled` setting each time it runs. */
export interface Feature {
  name: string;
  /** Slash commands, built from the current settings (re-registered when they change). */
  commands?(config: BotConfig): RESTPostAPIChatInputApplicationCommandsJSONBody[];
  command?: Record<string, (ctx: Ctx, i: ChatInputCommandInteraction) => Promise<void>>;
  /** A command whose name comes from the settings: its handler when `name` is it. */
  named?(config: BotConfig, name: string): ((ctx: Ctx, i: ChatInputCommandInteraction) => Promise<void>) | undefined;
  /** Buttons whose custom ID starts with `prefix:`. */
  button?: { prefix: string; run(ctx: Ctx, i: ButtonInteraction, value: string): Promise<void> };
  /** Forms whose custom ID starts with `prefix:`. */
  modal?: { prefix: string; run(ctx: Ctx, i: ModalSubmitInteraction, value: string): Promise<void> };
  /** Gateway listeners, attached once. */
  attach?(ctx: Ctx): void;
  /** After connecting, and again after the settings change. */
  sync?(ctx: Ctx): Promise<void>;
  everyMinute?(ctx: Ctx): Promise<void>;
}
