---
"@stainless-code/persist": patch
---

**If you use `nodeFsStateStorage`, please update.** With files in Node, a saved state could be lost:

- **Two quick changes could destroy the file.** The second save began while the first was still running, and both wrote to the same file. The next start loaded an older state or none, though `flush()` had said `true`. Saves of one name now run one after another, and two names never wait for each other.
- **A full disk could delete the last good entry.** The file was emptied before the new state was written. Now the new state goes to a file of its own first, and then takes the place of the old one. If that fails, the old one stays.
- **Another program could read half a file** during a save. Now it gets the old state or the new one.

Your files keep their names and are read as before. The folder now needs room for one more entry during a save, and your program must be allowed to make files in it.
