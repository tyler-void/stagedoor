---
id: "01MAYJ6HZ52D4C5YG8SFNB0HN6"
kind: "decision"
summary: "the bot moves people between rooms only for administrators, and never throws anyone out of voice"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/askTools.ts"
  - "bot/features/barista.ts"
symbols:
  - "bot/askTools.ts#MOVE_TOOL"
rejected:
  - "anyone with Discord's Move Members permission: that also covers Barista, Waiter and VIP, and the owner agreed to Café Owners only"
  - "disconnecting people: the owner agreed to moving between rooms"
---

Agreed with the owner on 2026-12-28. The code checks the asker, not the model: `movePeople` refuses for anyone else,
and the tool isn't even offered. Rooms are limited to `roomsFrom`, so it can't show or use a hidden room, and it
reports what happened to each person so the answer can't claim more.
