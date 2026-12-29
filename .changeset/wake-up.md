---
"@stainless-code/persist": minor
---

When a browser closes IndexedDB while your page is open, for example after a long sleep, Persist [opens it again](https://stainless-code.com/persist/storage/indexeddb#when-the-browser-closes-the-connection) with the next load or save. Before, every save could fail until a reload.
