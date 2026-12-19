---
id: "01MA70ZZMH1566678EBBZQJERT"
kind: "convention"
summary: "the store's users.name holds usernames, never display names: the nickname ladder rewrites those daily"
provenance:
  origin: "contemporaneous"
  date: "2026-12-19"
paths:
  - "bot/features/beans.ts"
  - "bot/store.ts"
---

Both writers of `store.add(..., name)` pass `user.username`: the message path always did, the voice
path passed the display name until the nickname ladder (2026-12-19), which would have made report
and leaderboard names change every day.
