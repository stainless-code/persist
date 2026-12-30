---
"@stainless-code/persist": minor
---

**A read that fails once no longer costs what was saved.** When the storage couldn't be read, the store started with its defaults, and the next change replaced the entry, which was fine. Now Persist reads it again before it saves for the first time:

- **If that works,** what is saved is loaded. What somebody has changed since the start stays too, unless the entry has something else in one of the changed fields. Then what is saved wins, as in every load.
- **If it finds data of a newer version of your app,** that stays, and this tab stops saving, as an old tab does.
- **If it fails too,** the change is saved, as before. So an app whose key is lost goes on. If the right key may still come back, [let go of the store until you have it](https://stainless-code.com/persist/guides/encrypt#with-the-wrong-key).

While it reads again, your page stays as it is: `hasHydrated()` stays `true`, and `onHydrate` and `onFinishHydration` don't call you again. A broken entry is replaced with the next change, as before.

**A logout stays a logout while another tab migrates.** A tab that was just bringing data of an older version along wrote it back after another tab had cleared everything. Now it looks once more right before that, and writes nothing if the entry is gone. That costs one more read, only for a migration.

**An old tab goes on saying `failed` after `clearStorage()`.** It saves nothing any more since a newer version of your app has saved. But after a clear, `getSaveStatus()` said `saved`, and `flush()` said `true`.
