---
id: "01MA70ZZKN6S6F398QEPMMADPH"
kind: "invariant"
summary: "the ladder saves each member's own nickname once, and restores it only over a nickname the ladder gave"
provenance:
  origin: "contemporaneous"
  date: "2026-12-19"
paths:
  - "bot/features/nicknames.ts"
symbols:
  - "bot/logic.ts#isLadderNick"
---

`nicknames.originals` in the store's meta table maps user ID to the nickname they had before their
first rename (null = none). It is written before the first `setNickname`, never overwritten afterwards,
and an entry is removed once that member is restored, excluded or gone. Restoring (feature off, or a
member added to `exclude`) only replaces a nickname that still matches the format, so a name a member
picked for themselves in the meantime is never overwritten. Losing this key means people's own
nicknames are gone: the bot's volume holds the only copy besides any manual backup.
