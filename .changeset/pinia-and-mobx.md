---
"@stainless-code/persist": patch
---

Two stores work as their pages say:

- **Pinia:** saving in IndexedDB failed for every store, with a `DataCloneError` in `onError`, unless `partialize` picked only simple values. Plain objects, lists, dates, `Map` and `Set` are saved now. If you have [a store of your own](https://stainless-code.com/persist/stores/your-own) with proxies in it, its new `toPlain` does the same.
- **MobX:** loading replaced every field with a copy, also those that aren't saved. A store that refers to another one, such as a root store, lost it. A field that didn't change stays the same object now.
