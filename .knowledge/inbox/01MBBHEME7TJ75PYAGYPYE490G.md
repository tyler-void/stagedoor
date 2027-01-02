---
id: "01MBBHEME7TJ75PYAGYPYE490G"
kind: "decision"
summary: "a note is only ever about whoever wrote the message it comes from, and a second AI call approves it"
provenance:
  origin: "contemporaneous"
  date: "2027-01-02"
paths:
  - "bot/features/notebook.ts"
rejected:
  - "notes about people from what others say of them: that is gossip, and the one it is about was never asked"
  - "one call that writes and judges: the one that found a joke worth keeping is the wrong one to say it may be kept"
---

The model names a line, and the code takes the author of that line as the one the note is about; it can't choose
somebody. An unclear or missing verdict from the second call counts as no.

Notes go with their source: deleted when the message is, on /forget-me, and when somebody opts out of the notebook
alone (/so-tay). People who opted out aren't read, and a note that names them is thrown away. Each note keeps its
channel, so that it can only be used where everyone could have read it, once answers use notes at all.
