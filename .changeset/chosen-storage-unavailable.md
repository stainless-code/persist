---
"@stainless-code/persist": patch
---

A `storage` that is given but `undefined` (for example `createSessionStorage()` returned `undefined` because the browser blocks it) no longer falls back to `localStorage`. Nothing is saved, `flush()` is `false`, and `onError` gets the "storage unavailable" error. Leave `storage` out to keep the default `localStorage`.
