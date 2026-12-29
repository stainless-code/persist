---
"@stainless-code/persist": patch
---

Persist writes only when what you save has changed. Until now, every change of the store wrote it again, also a field that you leave out with `partialize`, and so did a page load with some stores.

- **No more lost data with one store in two storages.** With `crossTab` and two open tabs, loading one part wrote the other one as this tab knew it, and replaced what was just saved. A list in IndexedDB could be empty after that.
- **[`maxAge`](https://stainless-code.com/persist/guides/old-data) counts from the last change of what you save.** A visit, or a change of something else, started it again, so some data never got too old. If you set `maxAge` and relied on that, [save the time of the visit](https://stainless-code.com/persist/guides/old-data) in your state.
- **Data of another `version` without `migrate` stays** until something that you save changes. Before, the first change of anything replaced it with your defaults.

What was deleted by hand, or couldn't be saved, is still written with the next change of anything. `getItem` of [a storage of your own](https://stainless-code.com/persist/storage/your-own) is called a little more often, and `setItem` less.
