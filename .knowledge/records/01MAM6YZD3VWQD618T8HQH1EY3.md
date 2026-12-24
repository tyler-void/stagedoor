---
id: "01MAM6YZD3VWQD618T8HQH1EY3"
kind: "invariant"
summary: "channel tags stay <#id> in the message index; a name is filled in per answer, only for channels its readers see"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/features/barista.ts"
  - "bot/askTools.ts"
symbols:
  - "bot/askTools.ts#namesOf"
---

A channel's or private thread's name can itself be the secret. Until 2026-12-24 names were written into
the stored text, so any answer could repeat them; those rows were read again from Discord. A hidden,
deleted and made-up channel all read "unknown-channel". People's and roles' names are still stored, so
a search for a nickname finds the messages that tag them.
