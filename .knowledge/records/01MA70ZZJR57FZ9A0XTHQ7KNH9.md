---
id: "01MA70ZZJR57FZ9A0XTHQ7KNH9"
kind: "decision"
summary: "nickname ladder: x is the leaderboard place over 30 days; members with no activity get shuffled places after"
provenance:
  origin: "contemporaneous"
  date: "2026-12-19"
paths:
  - "bot/features/nicknames.ts"
  - "bot/logic.ts"
symbols:
  - "bot/logic.ts#ladder"
rejected:
  - "a level that only grows (random start, +1 per N beans): the owner wanted a rank that can fall"
  - "the 30-day bean score itself: the owner chose places, 1 = most active"
  - "'đẹp trai x · name' keeping people's names: the owner wanted just the rank"
---

Asked for by the server owner on 2026-12-19 for FPT Café: every member's nickname becomes
"đẹp trai {n}", recomputed once a day. Places come from `store.leaderboard` (beans in the window,
then voice); everyone with no beans follows in a fresh random order each day, which is what makes the
first days "random" while the bot has little data. The owner, bots and `nicknames.exclude` are skipped
(Discord never lets a bot rename the server owner anyway).
