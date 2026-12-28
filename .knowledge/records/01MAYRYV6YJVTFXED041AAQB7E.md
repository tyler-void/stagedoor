---
id: "01MAYRYV6YJVTFXED041AAQB7E"
kind: "decision"
summary: "the week's last guest is noted the moment the open rooms empty, also when they only move to a hidden room"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/features/lastOut.ts"
supersedes: "01MAYPN8995T82RP90QQAFXA5P"
rejected:
  - "reading voice_sessions at the end of the week: voice counts only in company, so the last two always end in the same minute"
  - "a hidden room as not going home: whoever saw them stay last and finds no ticket can tell they went somewhere hidden, and an earlier guest keeps a ticket that is not true"
  - "keeping only the week's latest time: when company comes back later that night, the one noted before was not the last"
  - "telling from voice_sessions whether company came back: it also has company in hidden rooms and names no room, so a vanished ticket told on them"
---

Whoever empties every room that all readers of the Wrapped channel can see, between 23:00 and 08:00, is noted
per night (counted from 18:00) under the meta key `table.lastOut`. They must have had company in the 30 minutes before.
Moving to another open room or the lobby is not leaving. Moving anywhere else is: the ticket says what everyone saw.

Once a minute, people sitting together in an open room before that night's 08:00 make the earlier note go: the
ticket says "last out", and that must be true. What happens after 08:00 is another day and changes nothing.
