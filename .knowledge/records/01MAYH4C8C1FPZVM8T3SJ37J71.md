---
id: "01MAYH4C8C1FPZVM8T3SJ37J71"
kind: "invariant"
summary: "tagged in chat, the bot answers by /ask's rules: same visible channels, and only a real reply here counts"
provenance:
  origin: "contemporaneous"
  date: "2026-12-28"
paths:
  - "bot/features/barista.ts"
symbols:
  - "bot/features/barista.ts#answerFor"
---

`/ask` and being tagged share `answerFor`, so nothing a channel's readers can't see reaches a chat reply either.
A forwarded message also has a `reference`, and it may point to a channel people here can't read, so only
references of type Default in the same channel are fetched and quoted. A ping that comes with replying to one of the
bot's posts isn't a question: only its own tag, or a reply to one of its chat answers, is.
