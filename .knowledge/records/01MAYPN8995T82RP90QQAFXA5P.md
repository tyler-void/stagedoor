---
id: "01MAYPN8995T82RP90QQAFXA5P"
kind: "decision"
summary: "the week's last guest is noted the moment they leave, not worked out from voice_sessions"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/features/lastOut.ts"
rejected:
  - "reading voice_sessions at the end of the week: voice counts only in company, so the last two always end in the same minute"
  - "keeping only the week's latest time: when company comes back later that night, the one noted before was not the last"
---

Whoever empties every room that all readers of the Wrapped channel can see, between 23:00 and 08:00, is noted
per night (counted from 18:00) under the meta key `table.lastOut`. They must have had company in the 30 minutes before.

When someone who had company later that night empties the rooms, the earlier note goes, even if they themselves
do not qualify: the ticket says "last out", and that must be true. Walking into another room, a hidden one
included, is not going home, and leaving a hidden room says nothing.
