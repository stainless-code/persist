---
name: persist
description: Core @stainless-code/persist concepts — persistSource, PersistOptions, PersistApi, hydration gate, throttle, cross-tab, migrate. Load before framework hydration skills or when wiring a custom PersistableSource.
license: MIT
metadata:
  type: core
  library: "@stainless-code/persist"
  library_version: "0.8.1"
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
- **Another user** — put the user into the name, `await saved.flush()` for every store, then load the page anew. That is the way to recommend.
- **Another user without a reload** — `flush()` all, `destroy()` all, only then empty the stores, attach them again under names with the next user in them, and `await flush()` on the new ones (it waits for the load). Never empty a store before `destroy()`: that is saved over the last user's entry. Don't change the name with `setOptions` for this: the last user's state stays in memory. Two quick switches must not overlap: let the calls share one run that ends with the last user asked for, and show the user it returns, not the one asked for. Show a placeholder meanwhile, and make sure the old page is gone before the switch: in React `flushSync(() => setUser(undefined))`, in Angular `appRef.tick()` after setting the signal; the others need nothing. Empty caches of server answers (`queryClient.clear()`) while it shows. **End whatever the old page has started** (fetch, timer, socket, upload): abort it when the page unmounts, or check `signal.aborted` before changing the store. Otherwise the answer of the old page lands with the next user, and is saved in their entry. Persist can't tell the two apart. Leaving the page (`location.assign`) avoids all of this. Needs 0.7.3: before, `flush()` could miss the last change of Valtio and Pinia.
- **Logout** — `flush()` all, `await registry.clearAll()`, then leave the page, also if it rejects. Another open tab still has the state and would save it again: `crossTab: true` with `onCrossTabRemove: () => location.reload()`, and with IndexedDB `createBroadcastCrossTab` too. `onCrossTabRemove: () => store.setState(initial)` is only for `skipPersist`; without it, the next change of anything saves the defaults as a new entry.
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
