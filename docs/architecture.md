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

- **`core/`** — the zero-dep engine (`persist-core.ts`, `hydration.ts`) plus `index.ts` (the `.` entry that re-exports both). Nothing in `core/` imports an adapter. `form.ts` holds what the two form adapters share: when a draft is worth saving, and when it is over. `transformed.ts` holds what the encrypted and the compressed storage share: the calls for one name reach the storage below in the order they came in, though each text takes a moment. `second-read.ts` is the one word between the core and a form that no app needs. The `.` entry exports none of them.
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
- **The hub is a contract between two packages.** Its types are `@internal` and not in the published typings. A field that is new or can be missing now is fine, as long as an old panel only gets less exact with it. For any other change of its shape, raise the number in the key, and the `peerDependencies` range of the panel.
- **The panel writes only when asked.** It reads through the storage of the store, async ones too, and only while it is open. While it reads, `looking` in the hub is above zero, and `createStorage` leaves an entry it can't decode alone, also with `clearCorruptOnFailure`. "What if the storage is full" swaps the storage with `setOptions` and swaps it back.
- **Nothing in production.** `draw.ts` asks for the panel with `import()` inside the condition; `production.test.ts` bundles both packages to prove it.
- **Preact is bundled**, so the panel depends on no UI library of the app or of TanStack. Everything is in a shadow root.

## Hydration lifecycle

`persistSource` hydrates on create (skip with `skipHydration`; `rehydrate()` is awaitable), subscribe-writes when what is saved has changed (gated until hydrated; optional trailing `throttleMs`), and tears down via `destroy()`. `flush()` writes a waiting change now and waits for the storage; `getSaveStatus()` / `onSaveStatus` say whether the latest change is there. The core has no hook for the status: it is one line in each framework's external-store API. The hydration signal (`HydrationSignal` from `hydration`) is observed from outside the store — framework adapters mount it into their external-store mechanism (React / Preact `useSyncExternalStore`, Solid `createSignal` + `onCleanup`, Angular `signal` + `effect`, Vue `shallowRef` + `onScopeDispose`, Lit `ReactiveController`, Alpine reactive bag + `$hydrated`, Svelte runes / stores) without coupling to the store's read path. SSR policy: render `hydrated = true` on the server; `null` signal = no persistence = hydrated.

## What counts as a change

A store says only _that_ something has changed. So the core remembers what the storage has, as far as this tab knows (`known` in `persist-core.ts`): the form of the entry and its time. Each notification takes one of three ways:

| The slice, compared with `known`             | What happens                                            |
| -------------------------------------------- | ------------------------------------------------------- |
| Different, or nobody can say                 | Written at once, as if there was no comparison.         |
| The same, and the store is telling of a load | Nothing. That is no change of the app.                  |
| The same otherwise                           | One look at the storage (`look`), and usually no write. |

**The form** is the text that the codec has made. The slice is encoded with the time of the known entry, and the same characters mean that a write would store the same. A codec that makes no text, as for IndexedDB, has a flat list of everything in the entry instead. `listAll` makes it, and gives back the old list itself when nothing in it is different, so `===` is the whole comparison for both. An object that nobody can look into, such as one of a class, or a list with gaps, makes the slice "nobody can say". A wrapper such as the Standard Schema wraps passes on how the storage encodes, and the text of what it has read (`passText`). References are never asked: a store may change its objects in place, and Zustand saves a `push` inside `set` too.

**`known` changes** in these places only:

- At the start and after `clearStorage()`, it is the state of that moment, older than any entry, or than any after the clear. So defaults alone are never news, and a change after that is. It is read one microtask later, never in the call: Vue, MobX and signals would make an effect that attaches a store or clears its storage run again with each change. Valtio and Vue tell a change one microtask late. So whatever is told before a second microtask is over makes `known` `undefined`, and is written, except for what a store tells at the very moment when another part of it loads (`merging`).
- A write sets it, and it counts once the write has arrived. A change of anything before that writes again, since the first write may still fail, and then this one makes up for it. One that fails never arrives.
- A load sets it to what was loaded. A load that finds nothing it can use (no entry, another version without `migrate`, an error) leaves it as it was. That is why data of another version stays until the slice changes.
- `onCrossTabRemove` sets it, if it has changed the slice: to the state it has made, older than any entry.
- A migration, another storage or another name make it `undefined`.

**Loads are no changes.** Two parts of one store in two storages are two `persistSource` calls on one store, so when one part loads, the other one is notified. If it wrote then, it would put back what this tab has, over what another tab has just saved. `loading` has the stores that are telling of a load, until the next task, because Valtio tells later. Which store that is, a source says with `store`, since each `persistStore` call makes a source of its own. A slice that is different is written even then.

**Neither is a reset by another tab.** What the store becomes inside `onCrossTabRemove` saves and removes nothing, since the other tab may have saved something newer by then. That is so for the part whose entry is gone: for another part of the same store, one of its own fields that changes is a change. After it, the tab looks whether there is an entry again, and loads that one. If the slice isn't what the reset has made any more when the answer comes, somebody has changed it since. That is newer, so there is no load, and `known` becomes `undefined`, so that taking the change back is written too.

**A save after a failed read asks again.** `hasMissed` says that the last load couldn't read the entry. The first save that would write something begins a load instead (`isQuiet`). With nothing there, or if that load fails too, the change is written. Once is enough if that write arrives, since an app whose key is lost has to go on. If it fails too, the next save reads again. A `rehydrate()` that fails doesn't count. Until then, a change of something that isn't saved does nothing at all, not even save the defaults once: there would be a write that no read came before. Whatever this tab writes itself, or a clear, ends it. Nobody outside hears of that load: the app is in use, and a page that shows a placeholder until `hasHydrated()` would be gone while somebody types in it. Inside, all is as in any load, so nothing is written before it ends. Only a form is told, with `onSecondRead`, as it keeps what somebody writes while its draft loads. A broken entry, or a `migrate` that throws, is no failed read.

**What people change around the second read is put on top** (`keepChanges`), as in a merge of Git: `missedWith` has what was in each saved field after the first read. If the entry has the same as that in each field that has changed since, both sides stay. If not, what is saved wins as a whole. Field by field would be wrong: somebody adds a todo and selects it, the entry has other todos and none selected, and the result would select a todo that is gone, after each reload. To let every change win would be worse: one note, added to a list that was empty only because of the failed read, would replace all the others. That is the fault that the second read is for.

**The second read counts as a reload for a newer version.** Nobody knows whether that entry was there at the start. So an app that has gone back to an older version, and couldn't read at first, asks for one reload that it wouldn't need.

**A migration looks right before it writes.** It may have taken its time. If the entry is gone by then, another tab has cleared, and the load ends as with an empty storage. If that look fails, the result is written, as the entry was there a moment ago. A gap of one call is left.

**A store that tells later is asked first.** Valtio calls its listeners one microtask after a change. A load, a clear, a reset or `destroy()` in between would come before the change that the app has made first. So the core calls `tellNow` of the subscription, which compares the version of the proxy. Pinia has nothing to compare, and finding out would cost a second walk through the state for each change. So its page says to wait for `flush()`. Whatever `tellNow` throws, such as an error in the app's `skipPersist`, goes to `onError`, and the clear or `destroy()` goes on: a logout has to end.

**A clear ends what came before it.** A change that waits is forgotten, and so is a load that is on its way: `clearStorage` takes its number (`hydrationVersion`), so it stops at the first line after the next answer. It says nothing about a newer version, and removes, migrates and reports nothing. Loading is over a moment later, and the store keeps what it has. If the load went on instead, it would bring the data of somebody who has logged out back into the store, and the next change of anything would save it.

**The look** (`isMissing`) is for what no store tells:

- The entry is gone, because the app or a person has deleted it, or older than the known one: write.
- It is newer: another tab has saved. There is no news here to replace it with, so it stays.
- It is the known one: write only if `merge`, a codec or a schema has changed what was loaded, or if a hundredth of `maxAge` has passed. The second one keeps the promise that each change starts the time again. A hundredth means a write every 1.7 hours at most for seven days, and an entry lives for 99 % of `maxAge` or more after the last change.

The look asks at the moment of the change, never later: an app that closes a menu and then deletes everything at logout doesn't want its data back. An async storage may answer later. If there was a write, a load or a `clearStorage()` in the meantime, the answer doesn't count. If it leads to a write, the storage is asked once more right before, since another tab may have saved, or the app may have deleted the entry, while the first answer was on its way. A storage without locks leaves a gap of one call after that. `destroy()` doesn't stop a look, since the change came before it. But the look writes only the state that it was started for, and tries once. What the store becomes after `destroy()` is never saved. Each write of a tab gets a later time than its last one, so the time alone says which entry is there.

**A change that couldn't be saved is still news.** If its write has failed, and another tab saves something newer, the next notification writes the change all the same, also one from the load of another part. "Newer wins" is only for a tab that has nothing new to say. Otherwise a full storage would lose a change that the person can see on the screen.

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
- **`setOptions` takes no `name`, `storage`, `registry`, `crossTab` or `crossTabEventTarget`** — they belong to an instance from start to end, and another one throws. To change them, destroy the instance and attach the store again. Only the devtools get a `setOptions` that also swaps the storage, to try what a full one does.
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

**A test waits until something is so, and never for a time in which it should be so.** `until` in `src/testing/until.ts` does that, and what has to come late is held back until the test lets it go. A fixed time is only for what must _not_ happen. Otherwise the test fails on a busy machine, and nobody looks closely any more when it fails for a reason.

### The laws

A test shows one case that somebody thought of. `src/core/laws.test.ts` states what Persist promises for every case, and checks it with 5000 histories of an app that changes, clears, loads, lets go and comes back, on slow and failing storages and in two tabs. `src/testing/device.ts` plays them: no answer, timer or message moves until the history says so.

- **When it fails**, it names the law, the sentence in the docs that promises it, the shortest history, and a command that plays only this one and prints all that happens. Then either the code is wrong, or the law is: change the docs first in that case, since a test compares the words.
- **What is broken and known** is in `KNOWN`, by issue, each with the laws that it breaks. A fix has to take its line out, or a test fails.
- **CI plays the same histories each time.** After a change in the core, play 100,000 new ones: `bun run test:laws` (about 15 seconds).

It leaves out what the docs leave open: which change is lost to the second read after a failed load, two tabs that change at the same moment, a change while a store loads that `destroy()` ends, and what one tab still has on its way when another one clears.

## Reference

- Public docs — [https://stainless-code.com/persist](https://stainless-code.com/persist) (`apps/docs`).
- Root [`README.md`](../README.md) — npm/repo landing.
- [`glossary.md`](./glossary.md) — ubiquitous language (backend, codec, source, envelope, hydration signal, generation guard, entry).
- [`roadmap.md`](./roadmap.md) — forward-looking work.
- `.agents/skills/docs-governance` — docs lifecycle for this folder.
