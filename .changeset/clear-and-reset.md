---
"@stainless-code/persist": patch
---

Two fixes for data that came back, or got lost.

- **A logout while a store still loads.** `clearAll()` and `clearStorage()` removed the entry, but the load had read it already, and saved it again if `version` was raised with `migrate`, or if anything had changed in the meantime. So the data of the last user was back on the device. Now a clear ends a load that is on its way: it brings nothing in, and it migrates, removes and reports nothing. What waited to be saved is forgotten, and the store keeps what it has. This concerns storages that answer later: IndexedDB, encrypted, compressed, files.
- **A reset in several tabs.** With `skipPersist` and `onCrossTabRemove: () => store.setState(initial)`, as in [the guide](https://stainless-code.com/persist/guides/several-tabs#when-another-tab-clears-it), a tab that went back to the defaults deleted what the other tab had saved since. The change was gone from both tabs. Now, what a store becomes inside `onCrossTabRemove` saves and removes nothing. After it, the tab loads the entry if there is one again, unless somebody has changed something in the meantime. If a store is saved in two parts, [put back only the fields of the part](https://stainless-code.com/persist/guides/two-storages#several-tabs) that was removed: the other part takes the rest for a change.
