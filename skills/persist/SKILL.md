---
name: persist
description: Core @stainless-code/persist concepts — persistSource, PersistOptions, PersistApi, hydration gate, throttle, cross-tab, migrate. Load before framework hydration skills or when wiring a custom PersistableSource.
license: MIT
metadata:
  type: core
  library: "@stainless-code/persist"
  library_version: "0.7.1"
sources:
  - stainless-code/persist:src/core/persist-core.ts
  - stainless-code/persist:docs/architecture.md
  - stainless-code/persist:README.md
---

# Persist

Zero-dep `persistSource(source, options)` owns hydrate → subscribe → write. First-party `./sources/*` adapters map library APIs onto `PersistableSource` (`getState` / `setState` / `subscribe`) and may add opinions (default `merge`, reducer wraps, assign vs `$patch`).

## When to use this skill

- Custom store shape (no `persist-*` adapter).
- Shared Options / `PersistApi` semantics across adapters.
- Before `react-persist` (and other framework hydration skills).

Library-specific wiring → the matching `persist-*` composition skill.

## Minimal custom source

```ts
import { createJSONStorage, persistSource } from "@stainless-code/persist";

const persist = persistSource(
  {
    getState: () => state,
    setState: (updater) => {
      state = updater(state);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
  },
  {
    name: "app:custom:v1",
    storage: createJSONStorage(() => localStorage),
  },
);
```

## Contracts agents must not invent

- **Hydration write gate** — `setState` before hydrate settles does not clobber storage. Don't double-gate manually.
- **`throttleMs`** — trailing-only; first write waits out the window. `flush()` writes a pending change now, and the store goes on being saved. `destroy()` flushes too, and ends it.
- **Leaving the page** — `flush()` on `visibilitychange` when `document.visibilityState === "hidden"`. Never `destroy()` there: a page that comes back would not be saved any more.
- **Only changes are written** — a `setState` that leaves the partialized slice as it was doesn't write it again, also when it hands over new objects. Compared by content, so in-place stores are safe. A deleted entry comes back with the next change of anything. Never add your own equality check or a "last saved" copy. In IndexedDB, an object of a class of your own always counts as changed.
- **`maxAge`** — opt-in; prefs should not silently expire. Each change of the store starts it again, also of a field that isn't saved (to a hundredth of `maxAge`). A page load alone doesn't.
- **Data of another `version` without `migrate`** — isn't loaded, and stays until something that is saved changes.
- **`instanceof Promise`** on reads — not thenable duck-typing.
- **`PersistDecodeRethrowError`** — decode errors that must rethrow / skip `clearCorrupt` (e.g. wrong sync/async schema lane).
- **`migrate`** — called once with `(state, fromVersion)`; multi-step chains → `createMigrationChain`.
- **An old tab** — a running tab that meets data with a higher `version` stops saving and calls `onOutdated` once (without it: `onError`, phase `write`). Show a "please reload" there; don't write to the storage yourself. An app that starts with newer data (a rollback) goes on saving.
- **The next user** — `await switchTo(name, reset)`. It saves what waits under the old name, sets the name, calls `reset`, and loads. `reset` is required: it puts the app's empty state into the store, for every field, also those outside `partialize`. It must be synchronous and is not saved. Never empty the store before the call: that is saved over the last user's entry. If `reset` throws, the promise rejects, and nothing is loaded or saved until a later switch succeeds. Call no other method of the API in `reset`. With several stores, or several `persistStore` calls on one, switch each: `Promise.all` or one after the other, before the person can type. Each `reset` empties its own part. What it empties elsewhere is not saved, but loaded again.
- **Logout** — `await Promise.all([registry.clearAll(), saved.switchTo("app:prefs", emptyPrefs), …])`: clear first, switch every store in the same go, to a name without a user id. `clearAll` alone leaves the state in memory. If a removal fails, the promise rejects, but the stores are empty.
- **A guest who logs in and keeps the cart** — take the items out of the state, `await switchTo(…)`, add them as a normal change, and remove the guest's entry once `await flush()` is `true`.
- **Another `name` that keeps the state** — `setOptions({ name })`, then `await rehydrate()`. Another `storage` works the same: the same name in two storages is two entries. A waiting save, a retry and a running load end in the old place. In the same place, new options count at once, also for a load under way. A save that has its state keeps its `version`. A tab that stopped as an old one stays stopped until `version` changes.
- **Teardown** — `persist.destroy()` for non-singleton lifetimes.
- **Debugging** — `@stainless-code/persist-devtools` adds a TanStack Devtools panel that shows what a reload would bring back, and pretends a full or blocked storage. Stores show up by themselves in development; never register them.

## `PersistApi` (keep the reference)

`flush()` (resolves to whether the latest change is in the storage, never rejects), `getSaveStatus()` (`saved` / `saving` / `failed`), `onSaveStatus`, `rehydrate()`, `hasHydrated()`, `onHydrate`, `onFinishHydration`, `switchTo`, `setOptions`, `clearStorage`, `getOptions`, `destroy`.

## Hydration signal for UI

```ts
import { toHydrationSignal } from "@stainless-code/persist";

export const hydration = toHydrationSignal(persist);
// frameworks/react → useHydrated(hydration) — see react-persist
```

## Backend × codec (short)

| State              | Backend        | Helper / codec      |
| ------------------ | -------------- | ------------------- |
| JSON-able          | `localStorage` | `createJSONStorage` |
| `Set`/`Map`/`Date` | `localStorage` | seroval codec       |
| Structured clone   | IndexedDB      | `identityCodec`     |

See also: `persist-*` for sources / codecs / backends / transport; `*-persist` for UI frameworks.
