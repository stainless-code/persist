---
"@stainless-code/persist": patch
---

A saved entry that the codec or a schema rejects now goes to `onError` with phase `hydrate`, instead of being dropped without a word.
