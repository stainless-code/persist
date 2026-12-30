---
"@stainless-code/persist": patch
---

**With Valtio, a change counts from the moment you make it,** as with the other stores. Valtio tells others of it a moment later, so what you called on the next line came first:

- a change, then `destroy()`: the change was lost. Now it is saved. So let go of the store before you empty it: `state.items = []` and then `destroy()` saves the empty list now, as with Zustand.
- a change, then `clearStorage()`: the change was saved after the clear. Now nothing is.
- a change, then `rehydrate()`: the change was lost. Now it is saved, and then loaded. With `throttleMs`, what is saved still wins over a change that waits, as with every store.
- `clearStorage()` in `onFinishHydration`: the old entry came back. Now it stays gone.

Pinia tells later as well, and can't be asked, so the first three are still so there: call `await saved.flush()` before.

**With `throttleMs`, an error in your `skipPersist` or `partialize` goes to `onError`,** with every store. Before, it was thrown at the line that changed the store, and nobody else heard of it. In production, an app without `onError` hears nothing of it now, so pass one. `clearStorage()` and `destroy()` always finish, whatever your code throws.

**After `destroy()`, a tab no longer hears that a newer version has saved.** That could happen when a store was let go of right after it had loaded from an empty storage that answers later.

If you have connected a store of your own that calls its listeners later, `subscribe` can now give back `tellNow` next to `unsubscribe`. You don't have to.
