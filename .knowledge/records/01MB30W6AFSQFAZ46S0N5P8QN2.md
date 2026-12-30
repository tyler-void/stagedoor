---
id: "01MB30W6AFSQFAZ46S0N5P8QN2"
kind: "decision"
summary: "fixed texts are written in English in the code and said through t(); words.ts holds the Vietnamese"
provenance:
  origin: "contemporaneous"
  date: "2026-12-30"
paths:
  - "bot/words.ts"
  - "bot/features/"
rejected:
  - "Vietnamese straight in the code: the repo is public, and its defaults and tests are English"
  - "every text as a setting: about 150 more fields to check, and a new text would be missing in old settings files"
---

The setting `words` picks the language. The English sentence is the key, so changing it needs the same change in `VI`.
`test/words.test.ts` fails when a text has no Vietnamese, when the {places} differ, or when a reply skips `t()`.
What the model reads (prompts, tool results) stays in English on purpose: members never see it.
