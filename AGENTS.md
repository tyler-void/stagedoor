# Working on a Discord server with stagedoor (for AI agents)

stagedoor has two halves:

- **The CLI** (`src/`, `bun src/cli.ts`): one-off changes through Discord's API: channels, roles,
  permissions, nicknames, slash commands. Run it from wherever the bot token is (`--env-file .env`).
- **mini-monster** (`bot/`): the always-on bot for what needs someone there all the time: café
  ranks from voice and chat, voice rooms, game roles, the best-brews board, greetings, `/order`,
  the customer of the day. It runs in Docker on msi-server, in `~/mini-monster`.

## How to change a server

1. **Look first.** `server channels`, `server roles`, `server members`, `server activity`, and the
   bot's report: `ssh msi-server 'docker exec mini-monster bun bot/report.ts --days 30'`.
2. **Back up.** `server export --file stagedoor-backup-<server>-<what>.json` before anything that
   renames, moves, re-permissions or takes roles away. `server import <file> --yes` puts it back.
3. **Propose, then preview.** Tell the person what you'd change and why, then run it with
   `--dry-run` and show them the requests.
4. **Apply only what they approved.** Destructive commands refuse to run without `--yes`.
5. Discord's own limits: a bot only edits roles below its own; nobody can rename the server owner;
   a channel can be renamed twice per 10 minutes; Discord keeps no voice history (the bot's
   report has voice time only from when it started watching).

## How to change what the bot does

Its settings are `~/mini-monster/config/bot.json` on the server (`config/bot.example.json` shows
every field). The bot rereads the file within 5 seconds: no restart. A bad edit is refused and
logged, and the old settings stay. So:

```sh
ssh msi-server 'cat ~/mini-monster/config/bot.json'                      # read
ssh msi-server 'cp ~/mini-monster/config/bot.json ~/mini-monster/config/bot.json.bak'
# write the edited file back, then check the bot took it:
ssh msi-server 'docker logs --since 1m mini-monster'                      # "config: reloaded"
```

New roles or channels a feature needs: make them with the CLI first, then put their IDs in the
settings.

## Changing the bot's code

Features live in `bot/features/`, one file each, built on the `Feature` shape in `bot/context.ts`.
Rules that don't need Discord go in `bot/logic.ts`, with tests in `test/bot.test.ts`. Before
calling a change done: `bun run typecheck` and `bun test`, then try it with a local run
(`DISCORD_TOKEN=… DATA_DIR=<scratch> bun bot/main.ts`) before deploying.

Changes reach `main` through a pull request: CI (typecheck and tests) must pass and the owner
approves; the owner's admin role may bypass the approval.

Deploy a commit that is on `main` (until the server deploys `main` by itself). Ship it from git,
not from the working tree: a Windows checkout has CRLF line endings, and `core.autocrlf=false`
makes `git archive` give the LF files the repo holds. Each step runs only if the one before
worked, and `.deployed-sha` is written only once the bot logged that it runs, so a failed copy
can't look like a deploy:

```sh
git fetch origin && sha=$(git rev-parse --short origin/main) &&
git -c core.autocrlf=false archive "$sha" bot package.json bun.lock Dockerfile .dockerignore compose.yaml \
  | ssh msi-server 'set -e; tar -xf - -C ~/mini-monster' &&
ssh msi-server 'set -e; cd ~/mini-monster && docker compose build -q && docker compose up -d && sleep 30 && docker logs --tail 5 mini-monster' &&
ssh msi-server "docker logs --since 2m mini-monster 2>&1 | grep -q 'running; press' && echo $sha > ~/mini-monster/.deployed-sha && echo deployed $sha"
```

A good start logs `running; press Ctrl+C to stop`. `~/mini-monster/.deployed-sha` says which commit
runs. The server's own files (`.env`, `config/`, `feeds/`) aren't in git, and a deploy never
touches them. The token is only in `~/mini-monster/.env` (mode 600): never print it.

## Project knowledge (enouement)

This repository records why the code is the way it is with enouement (`.knowledge/`, modules `src`,
`bot` and `deploy`). Before changing code run `enou brief <paths>`; after a change, capture what was
learned with `enou record` (drafts only); never run `enou accept`, `reject` or `redact`, which are the
owner's. The git hooks in `.githooks/` run `enou lint` (`git config core.hooksPath .githooks` once
per clone); they do nothing where `enou` isn't installed.
