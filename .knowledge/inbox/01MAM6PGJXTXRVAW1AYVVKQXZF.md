---
id: "01MAM6PGJXTXRVAW1AYVVKQXZF"
kind: "decision"
summary: "polls are the bot's own messages; a member's answer is shown only after the AI has read it, else not at all"
provenance:
  origin: "contemporaneous"
  date: "2026-12-24"
paths:
  - "bot/features/polls.ts"
  - "bot/features/evening.ts"
symbols:
  - "bot/features/polls.ts#refusalFor"
rejected:
  - "Discord's built-in polls: a posted poll can't be edited, so no answer could ever be added"
  - "showing the answer first and removing it if the AI objects: the owner asked for the check before it's displayed"
  - "letting answers through when the AI is off or fails: the check would stop working exactly when nobody is watching"
---

Asked for by the owner on 2026-12-24. The AI only picks a reason from a fixed list; the words members
see are ours, so text typed into the form can't make the bot say something. One added answer per
member per poll and four tries, since each try costs a call. Jokes between friends are meant to pass:
tested on 33 real Vietnamese answers (slang, no accents, instructions to the model), twice, nothing
harmful passed and 2 jokes were refused in one of the runs. Rerun such a set when the prompt or model changes.
