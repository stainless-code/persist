---
"@stainless-code/persist": patch
---

Another name with `setOptions({ name })` mixes up nothing any more:

- A save that waits or is tried again is saved under the old name. Before, it was saved under the new one, and the old one never got it.
- A load ends with the options it began with. Before, the `maxAge` or `migrate` of the new name could delete or change the entry of the old one.
- A change that waited for a load isn't lost when `onFinishHydration` sets another name or loads again.
- Going back to a name whose last save isn't through yet brings that state back.
- `clearStorage()` deletes the entry it was called for, also when a listener sets another name.
- A tab that stopped because a newer version of your app has saved stays stopped. Before, it could save its old data over newer data of the next name.

[What happens when the name changes](https://stainless-code.com/persist/concepts/load-and-save#change-options-later)
