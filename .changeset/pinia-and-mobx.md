---
"@stainless-code/persist": patch
---

Two stores work as their pages say:

- **Pinia:** saving in IndexedDB failed for every store, with a `DataCloneError` in `onError`, unless `partialize` picked only simple values. It works now, also with lists, objects, `Map` and `Set`.
- **MobX:** loading replaced fields that aren't saved with copies. A store that refers to another one, such as a root store, lost it. Those fields stay as they are now.
