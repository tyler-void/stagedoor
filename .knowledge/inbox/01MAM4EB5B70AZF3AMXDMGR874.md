---
id: "01MAM4EB5B70AZF3AMXDMGR874"
kind: "gotcha"
summary: "never use Intl's chinese calendar for Vietnamese dates: ICU puts Tết 2027 on Feb 7, it is Feb 6"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/lunar.ts"
  - "bot/logic.ts"
symbols:
  - "bot/lunar.ts#lunarDate"
---

Seen 2026-12-24 on Bun 1.4.5: that new moon falls minutes before midnight in Beijing and ICU's approximation
rounds it over. It also counts from UTC+8, so in 2007 and 2030 it is a day off Vietnam's calendar anyway.
`bot/lunar.ts` follows Hồ Ngọc Đức's algorithm at UTC+7; the tests hold the known Tết dates and leap months.
