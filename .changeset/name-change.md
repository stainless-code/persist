---
"@stainless-code/persist": minor
---

**If you empty your store and then change its name, turn that around.** Change the name first, and only then the state. Or use the new `switchTo(name, reset)`, which does both. A change that still waits is saved under the old name now. So with `throttleMs`, a store that was emptied before would be saved over the entry of the last user.

Another name or storage with `setOptions` mixes up nothing any more:

- A save that waits or is tried again is saved where it was made. Before, it went to the new name or storage, and the old one never got it.
- A load ends where it began, with the options from before. Before, a new `maxAge` or `migrate` could delete or change the old entry, or the old load an entry in the new storage.
- A save that has its state already keeps its `version`. Before, `retryWrite` could mark old data as new.
- If the `version` changes while `migrate` runs, it runs again for the new one. Before, its old result was saved with the new number.
- Going back to a name whose last save isn't through yet brings that state back, also with a storage that answers slowly.
- A change that waited for a load isn't lost when `onFinishHydration` sets another name or loads again.
- With Valtio and Pinia, a change right before another name is saved under the old one. Before, it went to the new one. If [a store of your own](https://stainless-code.com/persist/stores/your-own) tells its changes a moment later, a change in the very same moment still does.
- `clearStorage()` and `clearAll()` delete the entry they were called for, also when the name changes right after. With Valtio and Pinia, a change right before `clearStorage()` no longer brings the entry back. With every store, a load that ends after it doesn't either.
- Inside an effect of Vue, MobX or signals, a new name doesn't make the effect run again with each change of the store.
- If `onFinishHydration` throws, a change that waited for the load is saved all the same.
- `clearAll()` also removes what changes until its promise is done. After that, a change of something else doesn't bring the entry back, only one of what you save.
- A tab that stopped because a newer version of your app has saved stays stopped, until its `version` changes. Before, another name or storage was enough, and it could save its old data over newer data.

[What happens when the name changes](https://stainless-code.com/persist/concepts/load-and-save#another-name-or-storage)
