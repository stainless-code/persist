---
"@stainless-code/persist": patch
---

A change of something that isn't saved no longer replaces the saved data of another version when it comes right after `persistStore()`. The old data stays until something that is saved changes, as the docs say.
