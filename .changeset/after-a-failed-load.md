---
"@stainless-code/persist": minor
---

**A read that fails once no longer lets the next change replace what is saved.** When the storage couldn't be read, the store started with its defaults, and the next change was saved over an entry that was still good. Now Persist reads it again before it saves for the first time:

- **If that works,** what is saved is loaded. Persist keeps the change if it can tell that nothing saved is lost by it. Otherwise what was saved wins. In a form, what somebody types in a field stays, and a `merge` of your own decides for itself. [Load and save](https://stainless-code.com/persist/concepts/load-and-save) has the cases.
- **If it finds data of a newer version of your app,** that stays, and this tab stops saving, as an old tab does.
- **If it fails too,** the change is saved, as before. So an app whose key is lost goes on. If the right key may still come back, [let go of the store until you have it](https://stainless-code.com/persist/guides/encrypt#with-the-wrong-key).
- **If it can't be saved either,** the next change reads again first. So a storage that was away for a while mostly keeps what it had. It can still be replaced if it comes back just between that read and the save, or if a `retryWrite` of yours tries the same save again later. As long as it is away, `onError` hears of two errors for each save, one for the read and one for the save itself.

While it reads again, your page stays as it is: `hasHydrated()` stays `true`, and `onHydrate` and `onFinishHydration` don't call you again. A broken entry is replaced with the next change, as before.

**A logout stays a logout while another tab migrates.** A tab that was just bringing data of an older version along wrote it back after another tab had cleared everything. Now it looks once more right before that, and writes nothing if the entry is gone. That costs one more read, only for a migration.

**An old tab goes on saying `failed` after `clearStorage()`.** It saves nothing any more since a newer version of your app has saved. But after a clear, `getSaveStatus()` said `saved`, and `flush()` said `true`.
