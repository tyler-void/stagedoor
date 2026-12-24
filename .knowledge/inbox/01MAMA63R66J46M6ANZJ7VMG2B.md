---
id: "01MAMA63R66J46M6ANZJ7VMG2B"
kind: "invariant"
summary: "a coffee ring keeps the place it got when it was made; only the seat for the next one moves"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/table.ts"
  - "bot/features/table.ts"
symbols:
  - "bot/table.ts#seat"
---

The spec asks both that seats shift as company changes and that an extra hour moves nobody's older rings.
So each ring's position is stored when it's first made (`table.seats` in the store, one week at a time) and
the seat is nudged at most 30 px an hour; the cup wanders and the past stays. Everything random is seeded
from week + member + hour. Changing the constants in `seat` mid-week only affects new rings.
