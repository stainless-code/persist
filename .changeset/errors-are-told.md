---
"@stainless-code/persist": patch
---

Errors reach the app, and only there.

- **A broken entry is told.** When the saved entry was half a text, or a schema rejected it, the store started with its defaults, and nobody heard of it. Now `onError` gets the reason, with the phase `hydrate`, once for each load. Without `onError`, you see it in the console during development. What happens to the entry stays as it was, also with `clearCorruptOnFailure`.
- **An `onError` that throws** no longer reaches the code that changes your store, `flush()` no longer says `true` in that case, and a store no longer loads forever. The error isn't swallowed: it shows up as an uncaught one, a moment later. So a test with `onError: (error) => { throw error }` sees it as an uncaught error now, and no longer at the line that changed the store.
- **`onFinishHydration` always calls you.** When the browser blocked the storage, or there was none, a listener on the line after `persistStore()` was never called, so an app that waited for it never started. Without a storage, `hasHydrated()` was `true` from the start. In a browser, it is `false` now until the listeners are told, once, as with every other storage. On a server without a storage, and in a worker, it stays `true`, and nobody is called. And one listener that throws no longer keeps the others from being called.

If you have written a `PersistStorage` of your own, `getItem` now gets a second argument, `onBroken`. Call it with the error when an entry is there and can't be used. You don't have to.
