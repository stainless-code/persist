---
"@stainless-code/persist": patch
---

`onFinishHydration` now calls a listener added right after `persistStore()` (or `persistForm`) also when the storage is blocked or unavailable, or when `getItem` throws at once. Such a listener hears the end of the load once, as it does with a storage that works or rejects later; a listener added after the end is not called for the past load.
