---
"@stainless-code/persist": minor
---

**`setOptions` no longer takes another `name`, `storage`, `registry`, `crossTab` or `crossTabEventTarget`.** They are fixed from the start, and another one throws an error. With another name, the state of now was saved there, so the next user could get what the last one had left. And a `registry` that came later was never used.

```ts
// before
saved.setOptions({ name: `app:cart:${userId}` });
await saved.rehydrate();

// after
await saved.flush();
saved.destroy();
emptyCart();
saved = persistStore(cart, { name: `app:cart:${userId}`, storage });
```

[The guide about several users](https://stainless-code.com/persist/guides/several-users) has it for all stores of an app.

**`onRehydrateStorage` is gone.** Take `onFinishHydration` for your code, and `useHydrated` for your UI.

```ts
// before
persistStore(cart, {
  name: "app:cart",
  storage,
  onRehydrateStorage: () => (state, error) => {
    if (error) report(error);
    else start();
  },
});

// after
const saved = persistStore(cart, {
  name: "app:cart",
  storage,
  onError: report,
});
saved.onFinishHydration(start);
```

`onFinishHydration` also calls you when loading failed. In plain JavaScript, a warning during development tells you if a store still has the old option.
