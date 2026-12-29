---
"@stainless-code/persist": patch
---

Persist writes only when what you save has changed. Until now, every change of the store wrote it again, also a change of a field that you leave out with `partialize`. Only when nothing is saved yet, the first change of anything saves your defaults once, as before.

- **Loading one part of a store no longer overwrites the other one.** If you save one store in two storages, with `crossTab` and two open tabs, each load wrote the other part as this tab knew it, and replaced what was just saved. A list in IndexedDB could be empty after that.
- **Two open tabs no longer save in turn without end.** With `crossTab`, each load was saved again and woke the other tab, hundreds of times a second, and real changes got lost in between. This happened with Valtio, and with any store that you save in two parts, except for MobX.
- **Opening a page no longer starts [`maxAge`](https://stainless-code.com/persist/guides/old-data) again.** It did with Valtio, and with any store that you save in two parts, because the load was written back. Each change of the store still starts it again. For a field that you leave out, that happens once a hundredth of the time has passed.
- **Data of another `version` without `migrate` stays** until something that you save changes. Only a change of anything in the same moment as `persistStore` still replaces it. Before, the first change of anything replaced it with your defaults.

What was deleted by hand, or couldn't be saved, is still written with the next change of anything. So a change of something that you don't save calls `getItem` of [a storage of your own](https://stainless-code.com/persist/storage/your-own) now, and `setItem` only when there is a reason, such as `maxAge`.

The comparison takes a moment for very large data: loading a list of 20,000 items from IndexedDB takes about 5 to 7 milliseconds longer.

[A store of your own](https://stainless-code.com/persist/stores/your-own) can tell Persist one more thing: `store`, if you save it in two parts.
