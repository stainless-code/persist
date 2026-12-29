---
"@stainless-code/persist": patch
---

Two stores work as their pages say:

- **Pinia:** saving in IndexedDB failed for every store, with a `DataCloneError` in `onError`, unless `partialize` picked only simple values. Plain objects, lists, dates, `Map` and `Set` are saved now. If you have [a store of your own](https://stainless-code.com/persist/stores/your-own) with proxies in it, you can give it a `toPlain` that removes them.
- **MobX:** loading replaced observable objects and lists with copies, also in fields that aren't saved. A store that refers to another one, such as a root store, lost it. A field that wasn't loaded stays the same object now.
