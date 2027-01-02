---
id: "01MB6M1QHD3NZHXXWNAP5DDK5J"
kind: "decision"
summary: "an order may rest on the model's reading of a message, unlike moving people; it's always the asker's, and always said"
provenance:
  origin: "contemporaneous"
  date: "2027-01-01"
paths:
  - "bot/features/barista.ts"
  - "bot/askTools.ts"
rejected:
  - "matching the asker's words against an order's shape, as for moving people: people order in endless ways, and a wrong cup costs nothing"
  - "a button to confirm each order: that's what /order and the menu buttons are already"
---

`order_item` writes down an order by whoever is talking to the bot, at most five a message, whatever else the model read
in the chat. Nobody can be made to order through somebody else's message, only be bought something by the asker.

The menu's own line is put under the answer by the code, not left to the model, and it is posted even when the model
fails after the order: an order that stands but wasn't said would look like a drink out of nowhere.
