---
"@stainless-code/persist": minor
---

**A storage that you have chosen is never swapped for localStorage any more.** When it couldn't be made, the function returned `undefined`, and Persist took that for "nothing chosen": it saved to localStorage, for good, and said nothing. This concerned `createSessionStorage()` where the browser blocks it, compressed storages without `CompressionStream`, and encrypted ones on a page over plain `http`. That one saved plain text. Now nothing is saved, and `onError` gets the error, or the console during development.

**What to change:** if you pass `undefined` on purpose to get localStorage, leave the option out instead. Otherwise that store saves nothing any more, and the message says so.

```ts
// before
persistStore(store, {
  name,
  storage: isNative ? createMmkvStorage({ id: "app-prefs" }) : undefined,
});
// after
persistStore(store, {
  name,
  ...(isNative && { storage: createMmkvStorage({ id: "app-prefs" }) }),
});
```

What was saved in localStorage before stays there.
