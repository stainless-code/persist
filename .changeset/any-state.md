---
"@stainless-code/persist": patch
---

**A store whose whole state is a list, a number or a text comes back as it was saved.** The default `merge` spread everything into an object: `["milk"]` came back as `{ 0: "milk" }`, and `5` as `{}`, and the next change saved that. Now only objects are combined field by field, as always, and everything else is taken as it was saved, also a `Map`, a `Set` or a `Date` with a codec that keeps them. This is for TanStack Store, Redux, Zustand, Valtio and MobX. If an app has saved such a damaged state already, it is of another kind now, see below, and the store starts with its defaults.

**What is saved isn't loaded any more when it is of another kind than the state,** such as a list where the store now has an object. The store keeps its state, and `onError` hears of it, with the phase `hydrate`. This also happens when `partialize` returns something else than the state, for example only a token. Add a `merge` then:

```ts
partialize: (state) => state.token,
merge: (token, state) => ({ ...state, token }),
```
