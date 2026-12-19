---
id: "01MA71X95RPFWYT691GDSV1WWR"
kind: "decision"
summary: "members leave the ladder by renaming themselves or /<command> off, and rejoin with a 'đẹp trai …' name or /<command> on"
provenance:
  origin: "contemporaneous"
  date: "2026-12-19"
paths:
  - "bot/features/nicknames.ts"
  - "bot/features/beans.ts"
symbols:
  - "bot/logic.ts#looksLikeLadder"
rejected:
  - "only the owner's nicknames.exclude: members had no say over their own name"
  - "a command only, renaming by hand overwritten daily: the owner wanted a self-chosen name to count as opting out"
---

Chosen by the server owner on 2026-12-19 ("both"). A member on the ladder whose nickname changes to
something that doesn't read as a ladder name (`looksLikeLadder`: starts like the format, accents and
case ignored) is opted out (meta `nicknames.optout`) and their saved original is dropped, since they
chose a name. Naming themselves "đẹp trai …" again opts them back in. The bot's own renames are told
apart by the `renaming` set (cleared 15 s after each change), not by the audit log. Pinned and excluded
members and the owner can't opt in or out: those are the owner's calls. `/beans` shows the member's
ladder number and the beans needed to pass the next one up (`climb`).
