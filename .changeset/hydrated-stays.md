---
"@stainless-code/persist": minor
---

**A page that waits for the saved state is no longer taken away later.** `hydrated` of all frameworks and `hasHydrated()` went back to `false` with each later load. With `crossTab`, each change in one tab took the page of the other one away for a moment, with the cursor and what was being typed. Now they say that the first load is over, and stay `true`.

If you used that going back, change it:

- **A placeholder for each `rehydrate()` of your own:** listen to `onHydrate` and `onFinishHydration`. They call you for each load that the start, you or another tab has asked for, as before.
- **Something that runs after each load because `hydrated` has changed, such as an effect:** it now runs only after the first one. Listen to your store instead.
- **Waiting for `rehydrate()` by asking `hasHydrated()`:** that is `true` at once now. Await the promise that `rehydrate()` returns.
