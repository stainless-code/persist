---
"@stainless-code/persist": patch
---

**A store whose whole state is a list, a number or a text comes back as it was saved.** The default `merge` spread everything into an object: `["milk"]` came back as `{ 0: "milk" }`, and `5` as `{}`, and the next change saved that. Now only objects are combined field by field, as always, and everything else is taken as it was saved: a list with TanStack Store, Redux, Zustand, Valtio and MobX, and with the first three also a number, a text, or a `Map`, a `Set` or a `Date` with a codec that keeps them. If an app has saved such a damaged state already, the store starts with its defaults, and `onError` hears of it, see below.

**What is saved isn't loaded any more when it is of another kind than the state,** such as a list where the store now has an object. The store keeps its state, and `onError` hears of it, with the phase `hydrate`. Over a number, a text or a boolean, only damage from earlier versions is refused: a saved `5` over `""` loads. A saved `null` or `false` is no fault: `partialize: (state) => state.draft && …` had nothing to save, and the state stays as it is. If your `partialize` returns another kind of value than the state, for example only a token, add a `merge`:

```ts
partialize: (state) => state.token,
merge: (token, state) => ({ ...state, token: token as string }),
```
