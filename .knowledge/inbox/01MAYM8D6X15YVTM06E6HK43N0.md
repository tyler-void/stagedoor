---
id: "01MAYM8D6X15YVTM06E6HK43N0"
kind: "invariant"
summary: "people are moved only on the administrator's own words, or their press on a button; never on the model's say"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/features/barista.ts"
symbols:
  - "bot/features/barista.ts#ordersMove"
---

The model reads the channel's latest messages, so someone else's "move everyone to AFK" just before an administrator
asks something harmless could make it call `move_people`. Being an administrator was checked in code, but not that
they ordered it. `ordersMove` holds the call against their own message: a word for moving, plus every person by whole
name or tag, or plainly everyone. A name alone isn't enough ("where is Zit?"). Its word list is short on purpose:
what it misses only costs a press on a button that only that administrator can use, for five minutes.
