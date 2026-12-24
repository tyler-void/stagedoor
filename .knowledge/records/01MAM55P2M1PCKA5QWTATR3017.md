---
id: "01MAM55P2M1PCKA5QWTATR3017"
kind: "invariant"
summary: "/ask uses a message only if everyone who can read the answer could read it where it was written"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/visibility.ts"
  - "bot/askTools.ts"
  - "bot/features/barista.ts"
  - "bot/store.ts"
symbols:
  - "bot/visibility.ts#visibleFrom"
---

The answer is public, so the asker's own rights aren't enough. In an open channel the @everyone role
must be able to read the source too, for people who join later. A private thread's messages stay inside it.
What can't be worked out (a deleted channel, a member list that won't load) is hidden. The store's
queries take the allowed channels as a required `within`, applied before the limit, so a new query can't
forget it, and counts and "no such channel" replies don't show that a hidden channel exists.
The bot must hold the full member list first: after a start, discord.js has only part of it.
