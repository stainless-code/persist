---
"@stainless-code/persist": patch
---

An `onError` that throws is reported as an uncaught error. It no longer reaches `setState`, `flush()` says `false`, and the save status is `failed`. The same holds for the error about a missing storage.
