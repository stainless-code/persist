# Architecture

Brief maintainer reference for the seam model and entry-point layout. The full API contract lives in the **JSDoc of each module** (hovers + published typings); the consumer-facing guide is the root [`README.md`](../README.md) § Extensibility guide. This file points at it, not a restatement.

## Three seams

Persistence is bound to a structural `PersistableSource` (`getState` / `setState` / `subscribe`) rather than a specific store, so the same middleware persists TanStack Store, zustand, Redux, or a hand-rolled atom. Three seams make every backend × codec cell a one-line composition:

| Seam        | Type                             | Role                                                                                                                       |
| ----------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Backend** | `StateStorage<TRaw = string>`    | `getItem` / `setItem` / `removeItem` — sync or Promise-returning, string-wire by default, generic for structured backends. |
| **Codec**   | `StorageCodec<S, TRaw = string>` | Pure `encode` / `decode` between the persisted envelope (`StorageValue`) and the backend's wire type.                      |
| **Source**  | `PersistableSource<TState>`      | The reactive store to persist — structural, store-agnostic.                                                                |

`createStorage(backend, codec, options)` composes a `PersistStorage`; `persistSource(source, options)` wires it to a store. **Factory policy:** codec factories take the backend as an argument; a backend earns its own factory only when it needs real adaptation (IndexedDB). Everything else composes — no factory-per-combination.

## Entry points (optional peer when the adapter needs one)

| Entry                                             | Module                                      | Optional peer                                 |
| ------------------------------------------------- | ------------------------------------------- | --------------------------------------------- |
| `@stainless-code/persist`                         | `core/index` (`persist-core` + `hydration`) | none (zero-dep core, enforced by a gate test) |
| `@stainless-code/persist/codecs/seroval`          | `adapters/codecs/seroval`                   | `seroval`                                     |
| `@stainless-code/persist/codecs/standard-schema`  | `adapters/codecs/standard-schema`           | none                                          |
| `@stainless-code/persist/backends/idb`            | `adapters/backends/idb`                     | `idb-keyval`                                  |
| `@stainless-code/persist/backends/async-storage`  | `adapters/backends/async-storage`           | `@react-native-async-storage/async-storage`   |
| `@stainless-code/persist/backends/mmkv`           | `adapters/backends/mmkv`                    | `react-native-mmkv`                           |
| `@stainless-code/persist/backends/secure-store`   | `adapters/backends/secure-store`            | `expo-secure-store`                           |
| `@stainless-code/persist/backends/encrypted`      | `adapters/backends/encrypted`               | none (web global)                             |
| `@stainless-code/persist/backends/compressed`     | `adapters/backends/compressed`              | none (web global)                             |
| `@stainless-code/persist/backends/node-fs`        | `adapters/backends/node-fs`                 | none (Node built-in)                          |
| `@stainless-code/persist/transport/crosstab`      | `adapters/transport/crosstab`               | none (web global)                             |
| `@stainless-code/persist/sources/tanstack-store`  | `adapters/sources/tanstack-store`           | `@tanstack/store` (types only)                |
| `@stainless-code/persist/sources/zustand`         | `adapters/sources/zustand`                  | `zustand`                                     |
| `@stainless-code/persist/sources/jotai`           | `adapters/sources/jotai`                    | `jotai`                                       |
| `@stainless-code/persist/sources/valtio`          | `adapters/sources/valtio`                   | `valtio`                                      |
| `@stainless-code/persist/sources/mobx`            | `adapters/sources/mobx`                     | `mobx`                                        |
| `@stainless-code/persist/sources/pinia`           | `adapters/sources/pinia`                    | `pinia`                                       |
| `@stainless-code/persist/sources/redux`           | `adapters/sources/redux`                    | `redux`                                       |
| `@stainless-code/persist/sources/react-hook-form` | `adapters/sources/react-hook-form`          | `react-hook-form` (>=7.61, types only)        |
| `@stainless-code/persist/sources/tanstack-form`   | `adapters/sources/tanstack-form`            | `@tanstack/form-core` (>=1)                   |
| `@stainless-code/persist/frameworks/react`        | `adapters/frameworks/react`                 | `react`                                       |
| `@stainless-code/persist/frameworks/preact`       | `adapters/frameworks/preact`                | `preact` (>=10.19)                            |
| `@stainless-code/persist/frameworks/solid`        | `adapters/frameworks/solid`                 | `solid-js`                                    |
| `@stainless-code/persist/frameworks/angular`      | `adapters/frameworks/angular`               | `@angular/core` (>=17)                        |
| `@stainless-code/persist/frameworks/vue`          | `adapters/frameworks/vue`                   | `vue`                                         |
| `@stainless-code/persist/frameworks/lit`          | `adapters/frameworks/lit`                   | `lit` (>=3)                                   |
| `@stainless-code/persist/frameworks/alpine`       | `adapters/frameworks/alpine`                | `alpinejs` (>=3)                              |
| `@stainless-code/persist/frameworks/svelte`       | `adapters/frameworks/svelte`                | `svelte` (>=5.7 runes)                        |
| `@stainless-code/persist/frameworks/svelte-store` | `adapters/frameworks/svelte-store`          | `svelte` (>=3 store)                          |

No barrel — importing a subpath is the dependency opt-in. Each subpath entry owns its optional peer dep when the adapter needs one — the no-peer entries are the core, standard-schema, encrypted, compressed, node-fs, and crosstab subpaths — and the peer stays external in the build (`tsdown.config.ts` `neverBundle`) so consumers tree-shake cleanly.

## Folder layout

`src/` splits at the dependency-direction boundary:

- **`core/`** — the zero-dep engine (`persist-core.ts`, `hydration.ts`) plus `index.ts` (the `.` entry that re-exports both). Nothing in `core/` imports an adapter. `form.ts` holds what the two form adapters share: when a draft is worth saving, and when it is over. The `.` entry doesn't export it.
- **`adapters/<seam>/`** — opt-in entries that own an optional peer and import only from `core/`:
  - `codecs/` — `StorageCodec` adapters (seroval, Standard Schema) + Standard Schema `PersistStorage` wraps
  - `backends/` — `StateStorage` adapters + wrappers (idb, async-storage, mmkv, secure-store, encrypted, compressed, node-fs)
  - `transport/` — `CrossTabEventTarget` adapters (crosstab — BroadcastChannel bridge)
  - `sources/` — `PersistableSource` adapters (tanstack-store, zustand, jotai, valtio, mobx, pinia, redux, react-hook-form, tanstack-form). Shape-named, not library-named — same persistable shape → same name → same merge semantics; the subpath carries the library. Alias when importing two same-shape adapters into one module.
  - `frameworks/` — `HydrationSignal` framework adapters (react, preact, solid, angular, vue, lit, alpine, svelte, svelte-store)

A per-entry self-check test pins the invariant: every adapter's relative imports resolve into `core/` (no cross-adapter coupling). `dist/` mirrors `src/` (`dist/<seam>/<name>.mjs` via tsdown's record-form `entry` keyed by `<seam>/<name>`) — src folder → tsdown key → dist path → subpath, all 1:1.

## The devtools package

`packages/devtools` is `@stainless-code/persist-devtools`, a panel for TanStack Devtools with its own version and changelog. The full package split ([plan](./plans/multi-package-split.md)) can come later: this one is new, so nothing moves.

- **One package, small entries.** The shells of React, Preact, Solid and plain JavaScript take the same function, so they share the `.` entry. `./vue`, `./svelte` and `./angular` wrap it in what their shell wants. `./svelte` ships a `.svelte` file that the app compiles.
- **How stores show up.** `persistSource` adds each store to an `InspectHub` on `globalThis` (`Symbol.for("@stainless-code/persist/inspect/1")`) and tells it what happened. That is ambient state, which the tenets rule out, so it is fenced in: only where `NODE_ENV` is `development` and a `document` exists, never on a server, and it changes nothing about saving. The alternative, passing every store to the panel, is what people forget. Who loads first doesn't matter, nor does a second copy of Persist in the bundle.
- **The hub is a contract between two packages.** Its types are `@internal` and not in the published typings. When its shape changes, raise the number in the key, and the `peerDependencies` range of the panel.
- **The panel writes only when asked.** It reads through the storage of the store, async ones too, and only while it is open. While it reads, `looking` in the hub is above zero, and `createStorage` leaves an entry it can't decode alone, also with `clearCorruptOnFailure`. "What if the storage is full" swaps the storage with `setOptions` and swaps it back.
- **Nothing in production.** `draw.ts` asks for the panel with `import()` inside the condition; `production.test.ts` bundles both packages to prove it.
- **Preact is bundled**, so the panel depends on no UI library of the app or of TanStack. Everything is in a shadow root.

## Hydration lifecycle

`persistSource` hydrates on create (skip with `skipHydration`; `rehydrate()` is awaitable), subscribe-writes when what is saved has changed (gated until hydrated; optional trailing `throttleMs`), and tears down via `destroy()`. Each name in a storage has a record (`Place`) with its unfinished save, so a load or a save ends where it began, whatever name or storage is set meanwhile. The storage is compared by its `raw`, so a wrapper is the same place. A load takes the options of its place: those of now, or of when it was left. If the `version` changes while `migrate` runs, it runs again. A save (`Save`) holds the options of its beginning, as `version` and `buster` belong to the state. `clearAll` clears again until nothing changes any more, since one store may answer the change of another later; it stops when the name changes. A record that the app has left is kept only until that is done. If the app comes back before, the save goes on, and the load starts from what it writes, not from what the storage answers. `switchTo` is for another user. At the call it saves what is unsaved, also a change that the store hasn't told yet. One microtask later, when the other stores of the app have left too, it does the rest at once: the name, the `reset` of the app as a change of Persist, and the load. From the call until `reset` has returned, nothing is loaded or saved (`needsReset`), also when it throws. If something was typed before the first load of the old place was over, that load ends without the store (`finishLoad`). After a clear, nothing is unsaved until something changes. What a store changes in answer to the `reset` of another (`ownChanges`) doesn't count, nor does a change that comes while `clearAll` runs (`clearing`, `openClears`). While the state is still that of the last user, a clear is about their place (`placeOfState`). `flush()` writes a waiting change now and waits for the storage; `getSaveStatus()` / `onSaveStatus` say whether the latest change is there. The core has no hook for the status: it is one line in each framework's external-store API. The hydration signal (`HydrationSignal` from `hydration`) is observed from outside the store — framework adapters mount it into their external-store mechanism (React / Preact `useSyncExternalStore`, Solid `from`, Angular `signal` + `effect`, Vue `shallowRef` + `onScopeDispose`, Lit `ReactiveController`, Alpine reactive bag + `$hydrated`, Svelte runes / stores) without coupling to the store's read path. SSR policy: render `hydrated = true` on the server; `null` signal = no persistence = hydrated.

## What counts as a change

A store says only _that_ something has changed. So the core remembers what the storage has, as far as this tab knows (`known` in `persist-core.ts`): the form of the entry and its time. It belongs to a place, that is a name in a storage, and ends with it. Each notification takes one of three ways:

| The slice, compared with `known`                                                                  | What happens                                            |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Different, or nobody can say                                                                      | Written at once, as if there was no comparison.         |
| The same, and the store is telling of a load, or of something from before a clear or another name | Nothing. That is no change of the app.                  |
| The same otherwise                                                                                | One look at the storage (`look`), and usually no write. |

**The form** is the text that the codec has made. The slice is encoded with the time of the known entry, and the same characters mean that a write would store the same. A codec that makes no text, as for IndexedDB, has a flat list of everything in the entry instead. `listAll` makes it, and gives back the old list itself when nothing in it is different, so `===` is the whole comparison for both. An object that nobody can look into, such as one of a class, or a list with gaps, comes with `UNSURE` in the list, and then "nobody can say". A wrapper such as the Standard Schema wraps passes on how the storage encodes, and the text of what it has read (`passText`). Otherwise references are never asked: a store may change its objects in place, and Zustand saves a `push` inside `set` too.

**`known` changes** in these places only:

- At the start and after `clearStorage()`, it is the state of that moment, older than any entry, or than any after the clear. So defaults alone are never news, and a change after that is. After `clearAll()`, a change of something else isn't either (`isGone`): at a logout, one part of a store must not come back because another one changes. That state is read one microtask later, never in the call: Vue, MobX and signals would make an effect that attaches a store or clears its storage run again with each change. Valtio and Vue tell a change one microtask late. So whatever is told before a second microtask is over makes `known` `undefined`, and is written, except for what a store tells at the very moment when another part of it loads (`merging`).
- A write sets it, and it counts once the write has arrived. A change of anything before that writes again, since the first write may still fail, and then this one makes up for it. One that fails never arrives. `isUnsaved` says so.
- A load sets it to what was loaded. A load that finds nothing it can use (no entry, another version without `migrate`, an error) leaves it as it was. That is why data of another version stays until the slice changes.
- A migration makes it `undefined`: nobody can say.
- In a new place, it is the state of that moment too, but `isUnsaved`: the next notification writes.

**No call reads the store,** since an effect around it would run again with each change. A change that waits, for the throttle or a load, was told already. So its slice is kept at that moment (`waiting`), and `setOptions` with another place and `flush` save that one. For most stores, this is only a reference. A source with `toPlain` pays with one copy for each change that waits. The adapters of Valtio, Pinia and MobX need no copy. They have `readNow`, an internal function that reads the store without the effect noticing. It isn't public: a source of an app works without it, except for a change that it hasn't told yet. `destroy()` still reads if something waits, and so do the listeners of a load that an app has set.

**Loads are no changes.** Two parts of one store in two storages are two `persistSource` calls on one store, so when one part loads, the other one is notified. If it wrote then, it would put back what this tab has, over what another tab has just saved. `loading` has the stores that are telling of a load, until the next task, because Valtio tells later. Which store that is, a source says with `store`, since each `persistStore` call makes a source of its own. A slice that is different is written even then.

**Stores that tell later.** Valtio and Vue tell a change a microtask after it:

- `hasUntold` compares the slice with `known` when nobody has told of a change: before another name or user (with `readNow`), before another one resets, and before a load goes into the store. Something different is a change that would be lost.
- `late` is `known` for one microtask after a clear or another name, with `readNow`, and after the `reset` of `switchTo`. A notification that finds the same slice then is the report of a change from before. It must not bring back what was cleared, or save it under the next name.
- What changed before the first load isn't saved. So if the store has told such a change, `known` is read again when that load begins.

**The look** (`isMissing`) is for what no store tells:

- The entry is gone, because the app or a person has deleted it, or older than the known one: write.
- It is newer: another tab has saved. There is no news here to replace it with, so it stays.
- It is the known one: write only if `merge`, a codec or a schema has changed what was loaded, or if a hundredth of `maxAge` has passed. The second one keeps the promise that each change starts the time again. A hundredth means a write every 1.7 hours at most for seven days, and an entry lives for 99 % of `maxAge` or more after the last change.

The look asks at the moment of the change, never later: an app that closes a menu and then deletes everything at logout doesn't want its data back. An async storage may answer later. If there was a write, a load or a `clearStorage()` in the meantime, the answer doesn't count. If it leads to a write, the storage is asked once more right before, since another tab may have saved, or the app may have deleted the entry, while the first answer was on its way. A storage without locks leaves a gap of one call after that. `destroy()` doesn't stop a look, since the change came before it. But the look writes only the state that it was started for, and tries once. What the store becomes after `destroy()` is never saved. Each write of a tab gets a later time than its last one, so the time alone says which entry is there.

**A change that couldn't be saved is still news.** If its write has failed, and another tab saves something newer, the next notification writes the change all the same, also one from the load of another part. "Newer wins" is only for a tab that has nothing new to say. Otherwise a full storage would lose a change that the person can see on the screen.

## Several instances and `switchTo`

Each `persistSource` call switches by itself, and an app may wait for one before it starts the next. But they can share a store, or follow each other, so the `reset` of one can empty the part of another that still belongs to the last user. The instances of a page know each other for that (`neighbours`, weakly, until `destroy()`). `makeMove` wraps the three things that change stores in a switch (`Move`):

1. **`reset`.** Before it, each other instance saves what waits, under the name it has. After it, an instance whose part has changed stops (`stop`), as if its own switch had begun: it saves nothing, and `hasHydrated()` is `false`.
2. **`load`** of the one that switches. What it changes elsewhere is derived. It is remembered as known, not saved.
3. **`return`.** Someone who was stopped loads the entry again.

**When somebody returns** depends on the `round`: those that have switched, until one of them switches a second time. Who has switched already returns at once, and the running `switchTo` waits for it (`returning`). Everybody else may be the next one to switch. So they wait until no switch runs, and one task longer (`waitingToReturn`). Then `await a.switchTo(…); await b.switchTo(…)` never shows the last user again in between, and a part that is the same for every user comes back.

**A `reset` that comes too late.** If the app did something else in between, the last user is back in that part. A `reset` that does nothing, since the first one had emptied both, would leave them there. So `switchTo` rejects if exactly what came back is still in the store (`isBroughtBack`), unless that is also what the other `reset` had left, or the store has a new object. In a store that changes in place, a part that only follows another one can look like that by mistake. Then the entry isn't loaded, and nothing is lost.

**Two for the same part.** An instance that somebody has forgotten to destroy would bring the last user back into the part of the one that has switched. That one switches again, and the forgotten one stays stopped, with an error and the status `failed`.

A change by a person in a part that isn't switched yet is saved for the last user. Persist can't know better: the state there is still theirs.

## Sync vs async

One API. Sync backends (localStorage) settle hydration before first paint; async backends (IndexedDB) ride the same `getItem` Promise branch (`instanceof Promise`, not thenable duck-typing — a stored value with `then` is never a pending read). Gate UI on `useHydrated` for async backends. Standard Schema: `withStandardSchema` / `withStandardSchemaAsync` for sync vs async `~standard`; JSON factories are sugar. `PersistDecodeRethrowError` from `decode` is rethrown by `createStorage` (not clearCorrupt).

## Beyond Query-persister parity

`buster` / `maxAge` / `throttleMs` / `retryWrite` ship alongside versioned `migrate`, cross-tab sync (`crossTab` + `onCrossTabRemove`), the hydration signal, and the codec seam — beyond what TanStack Query's `persistQueryClient` offers. **Deliberate `maxAge` default divergence:** prefs shouldn't silently expire, so `maxAge` is opt-in rather than default-on.

## Limitations (by design)

What the core deliberately does **not** do — the seams exist for these, but no shipped impl:

- **No IndexedDB integration in core** — seam only (`StateStorage<TRaw>` + `identityCodec`); IDB lives in `./backends/idb` (idb-keyval peer). No transaction batching, key-range cursors, or IDB-specific error mapping in core.
- **No multi-key batching** — one key per `persistSource`; no atomic multi-key write. `PersistRegistry.clearAll` is best-effort `allSettled`, not a transaction.
- **No key-namespacing helper** — `name` is a raw string; no built-in prefix convention.
- **Trailing-only throttle** — no leading edge; the first write waits out the window (explicit trade-off vs TanStack Query's leading+trailing).
- **`retryWrite` uncapped by design** — no max-attempts / backoff; the callback owns termination (can spin forever).
- **`setOptions` cannot re-wire structural options** — `registry`, `crossTab`, `crossTabEventTarget` are set at create time only.
- **No selective / per-field hydrate** — `merge` is the only knob; no field-level hydration hooks.
- **No built-in cross-tab payload diff** — full rehydrate on every matching event; no "only changed fields" optimization.
- **No built-in size/quota introspection** — `retryWrite` reacts to failures; the core never probes quota.
- **No SSR serialize-and-rehydrate** — the server renders `hydrated: true`; shipping server state to the client for first-paint is the framework adapter's job (`useHydrated` server snapshot).
- **Async detection is native same-realm `Promise` only** — cross-realm / custom-thenable backends aren't supported (deliberate, so a stored value with a `then` property isn't mistaken for a pending read).
- **Cross-tab `onCrossTabRemove` is the only removal primitive** — no symmetric "another tab wrote" callback distinct from `rehydrate()`.
- **No telemetry / observability beyond `onError`** — no write-success / hydrate-success / retry-attempt events.
- **`partialize` runs on every `setState`**, and once around each load — no memoization hook for expensive projections (consumer's responsibility).
- **No time-travel** — the devtools show the state of now and what is saved, not a history of states.

## Publishing & API docs

- **Public docs** — canonical site is [`apps/docs`](../apps/docs) (`@stainless-code/persist-docs`, Blume), base `/persist`, live at [https://stainless-code.com/persist](https://stainless-code.com/persist). Root scripts: `docs:dev` / `docs:api` / `docs:validate` / `docs:check` / `docs:build` / `docs:audit` / `docs:preview`. CI runs that pipeline; merge of a `docs`-labeled PR (or release / `workflow_dispatch`) deploys via FTP ([`.github/workflows/deploy-docs.yml`](../.github/workflows/deploy-docs.yml)). Brand assets live under `apps/docs/public/`; accent overrides in `apps/docs/theme.css`. Maintainer Tier-B (`docs/architecture.md`, glossary, plans) stays in this folder.
- **Public surface** — every export from an entry point is the public API and carries JSDoc that reads well in hovers and published typings. `@default` / `@example` tags survive into the shipped `.d.mts` (tsdown dts preserves JSDoc). Only the types of the `InspectHub` are `@internal`; `stripInternal: true` in `tsconfig.json` drops them from the dts.
- **`PersistStorage.raw`** — stays **public** (semi-public seam): set by `createStorage` and identity-compared by cross-tab rehydrate; hand-rolled `PersistStorage` implementations may omit it. Typed `unknown` deliberately (only identity matters; typing it `StateStorage<TRaw>` would cascade the wire-type generic for no benefit).
- **Internal aliases** — non-exported helper types (e.g. the listener alias) are kept out of public signatures: `PersistApi.onHydrate` / `onFinishHydration` inline `(state: TState) => void` so the shipped dts never leaks an unexported type name into a hover. The internal alias is reserved for the implementation's listener Sets.
- **API reference** — `bun run docs:api` runs [TypeDoc](https://typedoc.org) (`typedoc.json`) with the markdown + frontmatter plugins into MDX under `apps/docs/content/reference/api` (generated, gitignored except hand-authored `index.mdx` + `meta.ts`). `apps/docs/scripts/rewrite-api-links.ts` cleans prior output and rewrites links/anchors for the docs site routes. `treatWarningsAsErrors` + `validation.invalidLink` gate unresolved `{@link}` targets; all current `{@link}` resolve within the core entry (no cross-entry links).

## Test matrix

Two runners, split by what they need:

| Runner                                    | Scope                        | Pattern            | Why                                                                                                                                    |
| ----------------------------------------- | ---------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `bun:test`                                | `src/**/*.test.ts`           | `bun test ./src`   | No DOM — fast unit tests for the core, codecs, backends, transport, source + framework adapters, and hydration SSR/snapshot contracts. |
| `vitest` + jsdom + @testing-library/react | `{,packages/*/}tests-dom/**` | `bun run test:dom` | The React `useHydrated` rerender + unmount-detach path needs a DOM + a client renderer (`useSyncExternalStore` reactivity).            |

The split is structural — `tests-dom/` is a top-level directory outside `bun test ./src`'s scan, so the two runners never pick up the same file. `check` runs both in parallel; CI runs them as separate jobs (`Test`, `Test (DOM)`) gated by the single `CI complete` job. The bun suite's `src/adapters/frameworks/react.test.ts` header documents which contracts it pins and which it deliberately leaves to the vitest suite.

## Reference

- Public docs — [https://stainless-code.com/persist](https://stainless-code.com/persist) (`apps/docs`).
- Root [`README.md`](../README.md) — npm/repo landing.
- [`glossary.md`](./glossary.md) — ubiquitous language (backend, codec, source, envelope, hydration signal, generation guard, entry).
- [`roadmap.md`](./roadmap.md) — forward-looking work.
- `.agents/skills/docs-governance` — docs lifecycle for this folder.
