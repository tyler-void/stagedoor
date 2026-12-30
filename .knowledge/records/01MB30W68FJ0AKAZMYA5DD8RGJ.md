---
id: "01MB30W68FJ0AKAZMYA5DD8RGJ"
kind: "gotcha"
summary: "the message index has no user IDs in its text: find messages about someone by their names, never by <@id>"
provenance:
  origin: "contemporaneous"
  date: "2026-12-30"
paths:
  - "bot/features/barista.ts"
---

Tags are turned into the name the person had at that moment before a message is indexed (`entryOf`, `untagIndex`), so a
search for the ID finds nothing, and does so silently. A test that writes a raw `<@id>` straight into the store hides it.

Nickname-ladder names ("đẹp trai 9") are left out of such a search: they are dealt out anew every day, so an old message
with that name is about somebody else. SQLite's index drops accents but keeps "đ", so names are not folded with `foldName`.
