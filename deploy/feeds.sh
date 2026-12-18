#!/bin/sh
# Copies daily-drip's match log next to mini-monster each minute, for Café Wrapped and /ask. Only that one file
# crosses over; daily-drip's state (members' sealed Riot tokens) never does. Run by a user timer:
#   install -m 755 deploy/feeds.sh ~/.local/bin/mini-monster-feeds
#   cp deploy/mini-monster-feeds.service deploy/mini-monster-feeds.timer ~/.config/systemd/user/
#   systemctl --user daemon-reload && systemctl --user enable --now mini-monster-feeds.timer
set -eu
dest="$HOME/mini-monster/feeds"
mkdir -p "$dest"
tmp=$(mktemp "$dest/.matches.XXXXXX")
trap 'rm -f "$tmp"' EXIT
docker cp daily-drip:/app/data/matches.jsonl - 2>/dev/null | tar -xO >"$tmp" || exit 0
[ -s "$tmp" ] || exit 0
# Replace it only when it changed, so the bot doesn't reread an identical file.
if ! cmp -s "$tmp" "$dest/matches.jsonl"; then
  chmod 644 "$tmp"
  mv "$tmp" "$dest/matches.jsonl"
  echo "matches.jsonl updated ($(wc -l <"$dest/matches.jsonl") rows)"
fi
