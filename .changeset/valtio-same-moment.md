---
"@stainless-code/persist": patch
---

**With Valtio, a change counts from the moment you make it,** as with the other stores. Valtio tells others of it a moment later, so what you called on the next line came first:

- a change, then `destroy()`: the change was lost. Now it is saved.
- a change, then `clearStorage()` or `clearAll()`: the change was saved after the clear. Now nothing is.
- a change, then `rehydrate()`: the change was lost. Now it is saved, and then loaded.
- `clearStorage()` in `onFinishHydration`: the old entry came back. Now it stays gone.

Pinia tells later as well, and can't be asked, so the first three are still so there: call `await saved.flush()` before.

If you have connected a store of your own that calls its listeners later, `subscribe` can now give back `tellNow` next to `unsubscribe`. You don't have to.
