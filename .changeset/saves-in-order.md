---
"@stainless-code/persist": patch
---

**If you use `createEncryptedStorage` or `createCompressedStorage`, please update.** Encrypting and compressing take a moment, and other calls could overtake a save in it:

- **A deleted entry could stay on the device.** `clearStorage()` or `clearAll()` right after a change removed the entry, and the save put it back after that, encrypted or compressed as always. A logout is such a moment.
- **An old state could replace a newer one.** If someone deleted most of a large state, the larger save from before could end last. The deleted data was back after the next page load. From about 50 KB on, two changes in the same moment were enough.
- **A load could miss a save that was still on its way.**

Now a storage keeps the calls for one name in order, also if you put both around each other. Two storages that you create separately over IndexedDB don't know of each other, so take one for everything that uses the same entry. If an entry of a user who has logged out may still be on a device, call `storage.removeItem` with its name once.

Two more fixes, for every storage:

- With Valtio and Pinia, `await saved.flush()` right after a change waits for that change too. Before, it could say `true` although a slow storage didn't have it yet, or a full one refused it.
- If a listener of `onFinishHydration` throws, a change that was waiting for the load is saved all the same. Before, it waited for the next change.
