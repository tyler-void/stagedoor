# stagedoor

Run a Discord server, and the app behind its bot, from the terminal, for people and for AI agents. The portal and the server settings are the front of house; this is the side entrance.

Two halves:

- **The CLI** makes one-off changes: the app and its intents, slash commands, and a server's channels, roles, permissions and nicknames, each one previewable with `--dry-run` and undoable from a backup.
- **[mini-monster](#mini-monster-the-bot)**, a bot that stays online for what needs someone there all the time: ranks earned in voice and chat, voice rooms on demand, game roles, a hall of fame, greetings.

[AGENTS.md](AGENTS.md) is how an agent should use both: look, back up, propose, preview, then apply what the person approved. [CONTRIBUTING.md](CONTRIBUTING.md) is how to work on it with a test bot of your own, fenced into one channel (`onlyChannels`, `commandPrefix`).

It works with your application's **bot token**, through Discord's documented API, so it can do what that token is allowed to do:

| | |
| --- | --- |
| `stagedoor app` · `app set` | Show the app; change its description, tags, icon, cover image, interactions endpoint and install URLs |
| `stagedoor intents` · `intents on/off` | The privileged intents (presence, members, message-content), like the switches on the portal's Bot page |
| `stagedoor bot` · `bot set` | The bot user: username, avatar, banner |
| `stagedoor commands` · `export` · `import` · `delete` · `clear` | Slash commands, global or per server (`--guild`) |
| `stagedoor emojis` · `upload` · `rename` · `delete` | The app's own emojis (up to 2,000) |
| `stagedoor guilds` | The servers the bot is in |
| `stagedoor invite` | The link that adds the bot to a server, or installs it for a user |
| `stagedoor server` · `members` · `channels` | A server the bot is in: its members and nicknames, its channels as the sidebar shows them |
| `stagedoor server nick` · `nick-all` | One member's nickname, or everyone's at once (saving the old ones first) |
| `stagedoor server channel create` · `rename` · `move` | Channels and categories |
| `stagedoor server roles` · `role create` · `edit` · `move` · `delete` · `add` · `remove` | Roles: names, colors, permissions (`--permissions +ModerateMembers,-BanMembers`), order, and who has them |
| `stagedoor server activity` | When each member last wrote and how often, to spot quiet members (Discord keeps no voice history) |
| `stagedoor server export` · `import` | The channel layout and nicknames as JSON: edit it to reorganize, or keep it to put things back |

It **can't** create an application or rename one: Discord has no API for either, and creating apps needs your own login, which only the portal may use. The intent switches only exist for apps in under 100 servers; bigger apps need Discord's verification.

## Use

```sh
bun install
export DISCORD_BOT_TOKEN=...          # Developer Portal -> your app -> Bot -> Reset Token
bun src/cli.ts app
bun src/cli.ts intents on presence
bun src/cli.ts app set --description "Posts your daily shop" --tags valorant,shop --icon icon.png
bun src/cli.ts commands --guild 123456789012345678
bun src/cli.ts invite --permissions ViewChannel,SendMessages,EmbedLinks
```

The token can also come from a `.env` file (`--env-file .env`, reading `DISCORD_BOT_TOKEN` or `DISCORD_TOKEN`) or a file of its own (`--token-file path`). It's never printed, and `--verbose` shows each request's method and path, not its headers.

Every change can be previewed: `--dry-run` prints the request instead of sending it. Commands that delete or overwrite (`commands import`, `delete`, `clear`, `emojis delete`, `server nick-all`, `server import`, `server role delete`, `server role remove`) refuse to run without `--yes`.

## Inside a server

The `server` commands act as the bot, with the permissions its role has in that server, so the bot needs **Manage Nicknames** for nicknames and **Manage Channels** for channels, and **Manage Roles** for roles, the **Server Members** intent (`stagedoor intents on members`) to see who's there, and the **Message Content** intent for `server activity`. A bot can only edit roles below its own, so drag its role to the top of Server Settings → Roles. `server export` saves channels, roles and who has which role, so `server import` can undo any of it. Changes show in the server's audit log as the bot's. `--guild` takes a server's ID or name, and can be left out when the bot is in only one.

```sh
bun src/cli.ts invite --permissions ManageNicknames,ManageChannels,ViewChannel
bun src/cli.ts server export --file stagedoor-backup-before.json # channels and nicknames, as they are now
bun src/cli.ts server nick-all oke --except tyler --yes          # saves everyone's old nickname first
bun src/cli.ts server channel create "oke zone" --type category
bun src/cli.ts server channel move memes --category "oke zone"
bun src/cli.ts server import stagedoor-backup-before.json --yes # and back again
```

`server import` makes the server match a file: it renames and moves the channels listed by `id`, creates the ones listed without one (a `"parent"` can name a category by name, new ones included), sets the nicknames listed, and leaves everything the file doesn't mention alone. It never deletes a channel.

Discord sets limits that no bot gets around: nobody can change the **server owner's** nickname, a bot can't rename anyone whose highest role is above its own (drag the bot's role up in Server Settings → Roles), and a channel can be renamed only twice every 10 minutes. Members the bot can't rename are skipped and listed, not treated as an error.

## For AI agents

- `stagedoor describe` prints every command with its arguments, options, and whether it changes or deletes anything, as JSON.
- `--json` makes every answer `{"ok": true, "data": ...}`, or `{"ok": false, "error": {"message", "status", "code", "details"}}` with Discord's own error code and field errors.
- Exit codes: `0` done, `1` usage error, `2` Discord refused or failed, `3` destructive and needs `--yes`.
- Run a change with `--dry-run` first, show the person the request, then run it for real.

## Development

`bun test` runs the CLI end to end against a fake Discord, and the bot's rules, store and settings on their own; `bun run typecheck`. The CLI has no runtime dependencies; the bot uses discord.js, and resvg (WebAssembly) for the table's labels in Playpen Sans (`bot/fonts`, SIL Open Font License).

## mini-monster, the bot

Everything is switched on, and pointed at roles and channels, in one settings file (`config/bot.json`; [the example](config/bot.example.json) shows every field). The bot rereads it when it changes, so a feature can be turned on or moved without a redeploy.

| Feature | What it does |
| --- | --- |
| `voice` | Counts time in voice, for people who can hear and aren't alone in the channel |
| `beans` | Coffee beans for chatting (once a minute), voice time and a daily `/checkin` streak. Beans over the last 30 days set a rank role, which the bot gives and, after its first 30 days watching, takes away. `/beans`, `/leaderboard` |
| `voiceRooms` | Join the lobby channel and get a voice room of your own, deleted once it's empty |
| `roomLine` | The line under a voice room's name says what's on its table: "3 cà phê sữa đá, 1 trà sữa, ngồi từ 21h". A cup lands where the person it was served to sits and stays until the room is empty. Drinks only, no names, and only those ordered where everyone who sees the room can read. From `crowd.people` on it says that another stool came out. What people write there themselves is never touched. Needs Set Voice Channel Status and Manage Channels |
| `gameRoles` | A message with a button per game: press to get that game's ping role |
| `bestBrews` | Messages with enough ☕ reactions are copied to a hall-of-fame channel |
| `greeter` | A random welcome line for each new member |
| `order` | `/order` a drink from the café's menu, for yourself or someone else. `nag`: whoever sits down in voice without a drink gets a word in one channel, with the menu as buttons and one to be left alone, a regular's usual drink first (`usual`); at most once in `againHours`, and only for rooms everyone there can see |
| `order.suggest` | Members ask the bot for a new drink; it posts a card, and administrators or `roleIds` say yes or no. A yes is on the menu the next day, with lines the AI writes, and can be taken off again |
| `customerOfTheDay` | Each morning, a role for one member who was around that week |
| `hours` | The café's opening hours: a line in the morning, a soft close at night ("I'll lock up once you've all gone home"), and once the open voice rooms are empty the day's book: each customer's time in them and what they had. Hidden rooms are never counted |
| `ai.memory` | The guard's notebook: a few notes per member about jokes, tastes and plans, written once a night from what they said themselves in channels everybody reads, and checked by a second look before they're kept. `/so-tay` shows each member their own, to erase or opt out. So far he only writes; answers don't use them |
| `table` | `/table`: one café table a week, and everyone leaves the rings of their own drink on it, in its colour, as is their name tag: one per hour in voice, darker after midnight, cups closer the more time people spent together. Rings never move once made. Café Wrapped carries the finished table, with the week's last guest's parking ticket on it if `lastOut` is on (the scarf, where there's no table). Drawn in a process of its own; the dark edge imitates the coffee-ring effect (Deegan et al., Nature 389, 827, 1997) |
| `status` | The bot's own status in the member list: a line from `busy` while people are in voice (`{n}` is how many), else one from `empty`; another each hour |
| `scarf` | `/scarf` knits the week in voice into a picture: a row per quarter hour, a lane and a motif per member (two hours to finish one), ground yarn by how full the café is, gold after midnight. Café Wrapped wears it too. Drawn in plain TypeScript under Fair Isle's rule of two yarns a row, after the scarves people knit from data |
| `evening` | A question or poll each evening, written by the AI. Its polls are the bot's own, since Discord's can't be changed once posted: press an answer to vote, or **➕ Add your own** (one each; `ownOptions`). The AI reads an added answer before anyone sees it, and one it can't read isn't shown |
| `occasions` | Days the bot knows about, solar (`12-24`) or Vietnamese lunar (`lunar 1-1`): the evening topic is about them and the scarf gets a band of firs |

`bun bot/report.ts` prints recent activity per member as JSON (read-only), for deciding what to change.

Run it with Docker: put `DISCORD_TOKEN` in `.env` (see `.env.example`) and the settings in `config/bot.json`, then `docker compose up -d --build`. The container is read-only, has no ports, and keeps its data in a volume. It needs the Server Members and Message Content intents (`stagedoor intents on members message-content`).

## TODO

The bot runs, and `/ask` answers from a first version of its search. What it can't do well yet:

### `/ask`: search over the whole server's history

- [x] **The whole history.** Every channel is read back to its first message (resumable, progress kept per channel), and nothing is dropped for age unless `keepDays` says so.
- [x] **Forum posts and threads**, active and archived, private ones included, and the text chat of voice channels.
- [x] **Who said it, under today's name.** Snippets show the author's current name (or "left the server"); profiles give each member's first and latest message, message count and favourite channels over the whole history.
- [ ] **More per member:** messages per year, the words and emoji they use most.
- [x] **Called by name.** With `ai.ask.mentions`, tagging the bot, or replying to such an answer, gets a short reply in the chat: the same search, the same rules on private channels and the same limits as `/ask` (past them it only reacts with 😴). An administrator can have it move people between voice rooms: at once when their whole message is that order ("kéo Zit qua Phòng Trà đi chú"), else after pressing a button.
- [x] **Search tools.** `/ask`'s model searches by itself: keywords narrowed by member, channel and dates, messages read in order (one person in one channel, a period), member profiles, Valorant matches newest first. Citations keep one numbering per answer.
- [x] **A memory of the conversation.** The channel's last few `/ask` questions and answers (2 hours) go along as conversation turns, with the channel's latest messages; the stable start of the prompt is cached.
- [ ] **Know the people from the start.** Beans, voice and badges only count from when the bot started (2026-12-19). Rebuild message counts per member per day from the history, so profiles and Wrapped have a past (voice can't be rebuilt: Discord keeps no voice history).

### Ranking

- [ ] **No reranking yet.** Results are SQLite FTS5's BM25 over the question's words joined with `OR`, nothing more. Add: a boost when the words appear next to each other (`NEAR`, phrases), a recency boost, more weight for messages by the people the question is about, and then a rerank of the top ~50 by a small model (Claude Haiku: one cheap call) or by local embeddings.
- [ ] **Neighbouring messages.** A hit is shown alone; add the messages just before and after it, since a reply is often only clear next to what it answers.
- [ ] **An eval set.** 30-50 real questions with the messages that should answer them, to see whether each change helps (search hit rate and answer quality), instead of guessing.

### Vietnamese

- [ ] **Accents are thrown away.** The tokenizer is `unicode61 remove_diacritics 2`: typing without accents works, but different words become the same (`ma`, `má`, `mà`, `mã`, `mạ` all match `ma`). Index both forms and rank exact-accent matches higher.
- [ ] **Words are split into syllables.** Vietnamese words are often two or more syllables (`hàn xẻng`, `cà phê`, `rớt rank`), and each syllable is searched on its own. Match multi-syllable phrases (FTS phrase queries, or word segmentation such as a VnCoreNLP-style segmenter) and prefer messages where they appear together.
- [ ] **Chat shorthand and teen code.** `ko`/`k`/`hông` = không, `dc`/`đc` = được, `j` = gì, `vs` = với, `nma` = nhưng mà, `bt` = bình thường, `ae` = anh em… Normalize both the index and the question with a small dictionary the server can add to.
- [ ] **Stopwords.** The list is short and hand-made; tune it on the server's own messages.

### Friends testing

- [ ] Try `/ask` with real questions ("X là ai", "ai hay chơi Jett", "hôm nào đi xem phim", questions without accents, with shorthand, about old events), and note the ones that miss: they become the eval set above.

## License

[MIT](./LICENSE)
