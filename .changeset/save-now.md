---
"@stainless-code/persist": minor
---

Save at once, and know when it is done.

- **`saved.flush()`** writes a waiting change now, for example before someone leaves the page. It resolves to `true` when the storage has the latest change. The store goes on being saved after it.
- **`saved.getSaveStatus()`** and **`saved.onSaveStatus(listener)`** say `saved`, `saving` or `failed`, for a small "Saved" next to a field.

A change that waits for `throttleMs` is no longer forgotten when two reloads of the state overlap.
