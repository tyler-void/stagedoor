---
id: "01MAMDCTKHNT1CE05D28F8W06R"
kind: "decision"
summary: "each guest's rings and name tag share a drink colour, and piles are spaced by size to touch only at the edge"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/table.ts"
  - "bot/drawTable.ts"
  - "bot/features/table.ts"
symbols:
  - "bot/table.ts#DRINKS"
  - "bot/table.ts#wanted"
rejected:
  - "one coffee colour for everyone: on the first real table nobody could tell whose rings were whose"
  - "strong, pure colours: easy to tell apart, but the paper look was gone"
  - "a fixed distance between friends: 20-hour piles are 300 px wide and landed on each other"
---

The server owner's words on the first live table (2026-12-24): "hard to see which one is which". Two regulars
with over 20 hours each had made one brown pile.

Eight drinks, muted, kept all week in `table.seats`; a newcomer gets the least poured one that differs most from
their neighbours. With more than eight guests a colour repeats, far away if possible. Seats kept without drinks
(before this) are set anew once.
