# Contributing

You can work on mini-monster (the bot) or the stagedoor CLI without access to the server the real bot runs on, and without its token: you run **your own test bot** from your own computer, in **one test channel** of the server, and send a pull request when it's good. The owner reviews, merges and deploys it.

## 1. Set up

You need [Bun](https://bun.sh) 1.4.5 and Git.

```sh
git clone https://github.com/tyler-void/stagedoor.git   # or your fork
cd stagedoor
bun install
bun run typecheck && bun test        # everything should pass before you start
```

## 2. Make your own test bot

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application (e.g. `yourname-dev`) and, under **Bot**, copy its token (**Reset Token**). Turn on the **Server Members** and **Message Content** intents on the same page.
2. Put the token in `.env` (gitignored, never commit it):
   ```
   DISCORD_TOKEN=your-token
   ```
3. Ask the server owner to add your bot. They invite it **with no permissions**, then open the test channel to it alone:
   ```sh
   # the owner runs this with the real bot's token, once your bot is in the server
   bun src/cli.ts server channel permissions bot-dev --role "yourname-dev" \
     --allow ViewChannel,SendMessages,ReadMessageHistory,EmbedLinks,AttachFiles --env-file .env
   ```
   Your bot can then read and write in that channel only. It can't see the rest of the server, and can't change roles.

## 3. Run it

```sh
cp config/bot.dev.example.json config/bot.json
```

In Discord, turn on **Settings → Advanced → Developer Mode**, then right-click the server and the test channel to **Copy ID**, and put them in `config/bot.json` (`guildId`, `onlyChannels`, and the channel IDs of the features you turn on). Then:

```sh
bun --env-file .env bot/main.ts
```

It logs `test bot: only in …` with what it switched off, then `running; press Ctrl+C to stop`. Try your commands in the test channel: they're prefixed, `/dev-beans`, `/dev-order`… so they never sit next to the real bot's under the same name.

**What a test bot can't do, on purpose.** With `onlyChannels` set, it never changes roles (ranks, game roles, customer of the day), opens voice rooms, records who's in voice, greets newcomers, or posts outside its channels, whatever `bot.json` says. That keeps two bots from fighting over the same server. To work on one of those features, use a server of your own where you're the owner and leave `onlyChannels` empty.

**The AI features** (`/ask`, the barista's lines in Wrapped and evening topics) need an Anthropic API key of your own: put it in `.env` as `MINI_MONSTER_ANTHROPIC_API_KEY` and set `"ai": { "enabled": true }`. Give the key its own Console workspace with a small monthly limit; the bot also stops at `dailyBudgetUsd`. Without a key, everything else works.

`data/` (your bot's database) and `config/bot.json` are gitignored.

## 4. Change things

- **A feature** lives in `bot/features/<name>.ts`, built on the `Feature` shape in `bot/context.ts`; add it to `FEATURES` in `bot/main.ts`, and its settings (with defaults and checks) to `bot/config.ts` and both example configs.
- **Rules that don't need Discord** (scores, dates, matching, parsing) go in `bot/logic.ts`, with tests in `test/bot.test.ts`. The database is `bot/store.ts`. `/ask`'s tools are in `bot/askTools.ts`.
- **The CLI** is `src/`, tested end to end against a fake Discord in `test/cli.test.ts`.
- Keep messages friendly and short; the server is mostly Vietnamese, so a mix of Vietnamese and English is at home.
- Never commit tokens, keys, `config/bot.json`, `data/`, or real server or member IDs (the examples use placeholders like `100000000000000000`).

## 5. Send it

```sh
git switch -c my-feature
# ... work, test in the channel ...
bun run typecheck && bun test
git commit -am "Short description of what changed"
git push -u origin my-feature
```

Open a pull request against `main` and say what to try in the test channel. CI runs the typecheck and the tests on it; the owner reviews, merges, and deploys the real bot (see [AGENTS.md](AGENTS.md) for how deploys work).

The README's **TODO** lists what's wanted, from search quality to games.
