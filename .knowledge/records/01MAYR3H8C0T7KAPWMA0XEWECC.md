---
id: "01MAYR3H8C0T7KAPWMA0XEWECC"
kind: "invariant"
summary: "a room's line is written only over nothing or over the bot's own last texts, remembered before they are sent"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/features/roomLine.ts"
---

People write in the line under a voice room too, and theirs always wins. Discord's event for a changed line names
no author, so the bot knows itself by its last three texts there. They are stored before the request goes out:
the event can arrive before the request's own answer (measured 2026-12-28: 371 ms against 436 ms).

A line that lands after everyone left stays and greets the next guests, so the bot takes that one back. Someone
wiping the bot's line silences it until the room has been empty.
