---
"@stainless-code/persist": patch
---

Persist writes only when what you save has changed. Until now, every change of the store wrote it again, also a change of a field that you leave out with `partialize`.

- **No more lost data with one store in two storages.** With `crossTab` and two open tabs, loading one part wrote the other one as this tab knew it, and replaced what was just saved. A list in IndexedDB could be empty after that.
- **Opening a page no longer starts [`maxAge`](https://stainless-code.com/persist/guides/old-data) again.** It did with Valtio, and with any store that you save in two parts, because the load was written back. Each change of the store still starts it again, also one of a field that you leave out.
- **Data of another `version` without `migrate` stays** until something that you save changes. Before, the first change of anything replaced it with your defaults.

What was deleted by hand, or couldn't be saved, is still written with the next change of anything. `getItem` of [a storage of your own](https://stainless-code.com/persist/storage/your-own) is called a little more often, and `setItem` less.
