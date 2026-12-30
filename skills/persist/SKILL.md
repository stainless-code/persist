---
name: persist
description: Core @stainless-code/persist concepts — persistSource, PersistOptions, PersistApi, hydration gate, throttle, cross-tab, migrate. Load before framework hydration skills or when wiring a custom PersistableSource.
license: MIT
metadata:
  type: core
  library: "@stainless-code/persist"
  library_version: "0.9.1"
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

let state = { count: 0 };
const listeners = new Set<() => void>();

const persist = persistSource(
  {
    getState: () => state,
    setState: (updater) => {
      state = updater(state);
      for (const listener of listeners) listener();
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
- **`throttleMs`** — trailing-only; first write waits out the window. `flush()` writes a pending change now, and the store goes on being saved. `destroy()` flushes too, and ends it. With `crossTab`, a waiting change is lost when another tab saves: `flush()` on `visibilitychange` and `blur`, save what each tab changes under a name of its own, or leave `throttleMs` out.
- **Leaving the page** — `flush()` on `visibilitychange` when `document.visibilityState === "hidden"`. Never `destroy()` there: a page that comes back would not be saved any more.
- **Only changes are written** — a `setState` that leaves the partialized slice as it was doesn't write it again, also when it hands over new objects. Compared by content, so in-place stores are safe. A deleted entry comes back with the next change of anything. Never add your own equality check or a "last saved" copy. In IndexedDB, an object of a class of your own always counts as changed.
- **`maxAge`** — opt-in; prefs should not silently expire. Each change of the store starts it again, also of a field that isn't saved (to a hundredth of `maxAge`). A page load alone doesn't.
- **Data of another `version` without `migrate`** — isn't loaded, and stays until something that is saved changes.
- **`instanceof Promise`** on reads — not thenable duck-typing.
- **`PersistDecodeRethrowError`** — decode errors that must rethrow / skip `clearCorrupt` (e.g. wrong sync/async schema lane).
- **`migrate`** — called once with `(state, fromVersion)`; multi-step chains → `createMigrationChain`.
- **An old tab** — a running tab that meets data with a higher `version` stops saving and calls `onOutdated` once (without it: `onError`, phase `write`). Show a "please reload" there; don't write to the storage yourself. An app that starts with newer data (a rollback) goes on saving.
- **Another user** — put the user into the name, and load the page anew when the user changes. Make one `BroadcastChannel` before you ask who is logged in, and remember a message that comes before the stores are attached. Before `location.assign`: tell the other tabs, wait for a logout that is still running, `flush()` all, `destroy()` all, and put a sentence in place of the page (`document.documentElement.replaceChildren`, with a new, hidden `body` next to the sentence: it takes what the old page still puts in, and without a `body` the browser doesn't ask "leave this page?"): the old page lives until the next one is there, and must save and show nothing. Other tabs, on that message, and a page with `event.persisted` on `pageshow`, send nothing: they `destroy()` all and put the sentence at once, wait for a logout of their own that is still running, and `location.reload()`. Show a placeholder from the click on, and wait for the saved state on the next page. `sessionStorage` survives the change, so there too: the user in the name, and the store in the registry. In React Native, `reloadAppAsync()` from `expo`. **Don't build a change of user without a reload,** also not when asked for a smooth one: a late answer, a cache, a timer or a second tab brings one user's data into another user's entry. Something that has to survive the login, such as a guest's cart, is saved anyway: the next page reads the guest's entry (with the cart's `version` and `migrate`), adds it, and clears it once it is saved. The whole code, and what it doesn't cover: https://stainless-code.com/persist/guides/several-users
- **Logout** — one run that two clicks share: end the session inside it, first; tell the other tabs and give them 50 ms; `destroy()` all, `flush()` all (it waits for a save that is on its way), then `await registry.clearAll()`, and leave the page, also if it rejects. For this order, register the stores yourself (`registry.register(() => store.clearStorage())`): with the option `registry`, `destroy()` takes them out. If ending the session fails, let the next click try again. `onCrossTabRemove: () => store.setState(initial)` is only for `skipPersist`; without it, the next change of anything saves the defaults as a new entry.
- **Teardown** — `persist.destroy()` for non-singleton lifetimes. A change made while it still loads is lost with it: `await persist.flush()` first.
- **A read that fails** — the store starts with its defaults (`onError`, phase `hydrate`). The first save reads again before it writes (`hasHydrated()` stays `true`, no listener is called again): if that works, the change stays only if the entry has nothing else in the changed fields, else what is saved wins as a whole; if it fails too, the change replaces the entry; if that save fails as well, the next change reads again. A broken entry is replaced with the next change, without a second read.
- **Debugging** — `@stainless-code/persist-devtools` adds a TanStack Devtools panel that shows what a reload would bring back, and pretends a full or blocked storage. Stores show up by themselves in development; never register them.

## `PersistApi` (keep the reference)

`flush()` (resolves to whether the latest change is in the storage, never rejects), `getSaveStatus()` (`saved` / `saving` / `failed`), `onSaveStatus`, `rehydrate()`, `hasHydrated()`, `onHydrate`, `onFinishHydration` (also after a load that failed, errors go to `onError`), `setOptions` (throws for `name`, `storage`, `registry` and the `crossTab` options: `destroy()` and attach again), `clearStorage`, `getOptions`, `destroy`.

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
