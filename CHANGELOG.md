# @stainless-code/persist

## 0.8.0

### Minor Changes

- [#112](https://github.com/stainless-code/persist/pull/112) [`f5f4fee`](https://github.com/stainless-code/persist/commit/f5f4feeb661fd43151a61bc9fc2c7d8a8aaf6873) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **`setOptions` no longer takes another `name`, `storage`, `registry`, `crossTab` or `crossTabEventTarget`.** They are fixed from the start, and another one throws an error. With another name, the state of now was saved there, so the next user could get what the last one had left. And a `registry` that came later was never used.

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

## 0.7.3

### Patch Changes

- [#105](https://github.com/stainless-code/persist/pull/105) [`13b81b2`](https://github.com/stainless-code/persist/commit/13b81b2bf7d04e57c1824d800416ed330c496c2e) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Attaching Persist inside an effect no longer hangs the app during development. In a Vue `watchEffect` or a MobX `autorun`, the effect ran again with each change of the store, and with Pinia it never ended.

  If a store changes in the same moment as it is attached, nobody knows what it starts with. The panel says "Can’t say yet" then, when that counts.

- [#107](https://github.com/stainless-code/persist/pull/107) [`dab0034`](https://github.com/stainless-code/persist/commit/dab0034a8a684e44041b23de27f9c4579f17ccbd) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **If you use `createEncryptedStorage` or `createCompressedStorage`, please update.** Encrypting and compressing take a moment, and other calls could overtake a save in it:

  - **A deleted entry could stay on the device.** `clearStorage()` or `clearAll()` right after a change removed the entry, and the save put it back after that, encrypted or compressed as always. A logout is such a moment.
  - **An old state could replace a newer one.** If someone deleted most of a large state, the larger save from before could end last. The deleted data was back after the next page load. From about 50 KB on, two changes in the same moment were enough.
  - **A load could miss a save that was still on its way.**

  Now a storage keeps the calls for one name in order, also if you put both around each other. Two storages that you create separately over IndexedDB don't know of each other, so take one for everything that uses the same entry. If an entry of a user who has logged out may still be on a device, call `storage.removeItem` with its name once.

  Two more fixes, for every storage:

  - With Valtio and Pinia, `await saved.flush()` right after a change waits for that change too. Before, it could say `true` although a slow storage didn't have it yet, or a full one refused it.
  - If a listener of `onFinishHydration` throws, a change that was waiting for the load is saved all the same. Before, it waited for the next change.

- [#110](https://github.com/stainless-code/persist/pull/110) [`a28a652`](https://github.com/stainless-code/persist/commit/a28a6522f9287f4fff3e15729047a2177e8061fe) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **If you use `createBroadcastCrossTab` with an encrypted or compressed storage, please update.** The other tabs heard of a removal only after `clearStorage()` or `clearAll()` was over. If the page was left right then, as at a logout, they never heard of it. They kept the data of the user who had logged out, and could save it again.

  Now the message is sent before the call is over, with every storage.

## 0.7.2

### Patch Changes

- [#101](https://github.com/stainless-code/persist/pull/101) [`99e99e3`](https://github.com/stainless-code/persist/commit/99e99e3b56f322bdd14aff24639a38c14cfaa53f) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Persist writes only when what you save has changed. Until now, every change of the store wrote it again, also a change of a field that you leave out with `partialize`. Only when nothing is saved yet, the first change of anything saves your defaults once, as before.

  - **Loading one part of a store no longer overwrites the other one.** If you save one store in two storages, with `crossTab` and two open tabs, each load wrote the other part as this tab knew it, and replaced what was just saved. A list in IndexedDB could be empty after that.
  - **Two open tabs no longer save in turn without end.** With `crossTab`, each load was saved again and woke the other tab, hundreds of times a second, and real changes got lost in between. This happened with Valtio, and with any store that you save in two parts, except for MobX.
  - **Opening a page no longer starts [`maxAge`](https://stainless-code.com/persist/guides/old-data) again.** It did with Valtio, and with any store that you save in two parts, because the load was written back. Each change of the store still starts it again. For a field that you leave out, that happens once a hundredth of the time has passed.
  - **Data of another `version` without `migrate` stays** until something that you save changes. Only a change of anything in the same moment as `persistStore` still replaces it. Before, the first change of anything replaced it with your defaults.

  What was deleted by hand, or couldn't be saved, is still written with the next change of anything. So a change of something that you don't save calls `getItem` of [a storage of your own](https://stainless-code.com/persist/storage/your-own) now, and `setItem` only when there is a reason, such as `maxAge`.

  The comparison takes a moment for very large data: loading a list of 20,000 items from IndexedDB takes about 5 to 7 milliseconds longer.

  [A store of your own](https://stainless-code.com/persist/stores/your-own) can tell Persist one more thing: `store`, if you save it in two parts.

## 0.7.1

### Patch Changes

- [#96](https://github.com/stainless-code/persist/pull/96) [`630724c`](https://github.com/stainless-code/persist/commit/630724cc4ded64d0212acc79c6e0cf1df9aca853) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Two stores work as their pages say:

  - **Pinia:** saving in IndexedDB failed for every store, with a `DataCloneError` in `onError`, unless `partialize` picked only simple values. Plain objects, lists, dates, `Map` and `Set` are saved now. If you have [a store of your own](https://stainless-code.com/persist/stores/your-own) with proxies in it, you can give it a `toPlain` that removes them.
  - **MobX:** loading replaced observable objects and lists with copies, also in fields that aren't saved. A store that refers to another one, such as a root store, lost it. A field that wasn't loaded stays the same object now.

- [#92](https://github.com/stainless-code/persist/pull/92) [`b619347`](https://github.com/stainless-code/persist/commit/b6193477c09415d46b6e109b2ee53ee33f9ebf1c) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - When a browser closes IndexedDB while your page is open, for example after a long sleep, Persist [opens it again](https://stainless-code.com/persist/storage/indexeddb#when-the-browser-closes-the-connection) with the next load or save. For a database of your own, give its names, `store: ["my-app", "state"]`, because Persist can't open a store from `createStore` again.

## 0.7.0

### Minor Changes

- [#86](https://github.com/stainless-code/persist/pull/86) [`d45aa33`](https://github.com/stainless-code/persist/commit/d45aa33980faa8ef94be96a3b8daa89ca3e1ce32) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Your stores show up in the new [Persist panel for TanStack Devtools](https://stainless-code.com/persist/guides/inspect) by themselves. Persist tells the panel about them in development only, and a production bundle has nothing of it.

- [#89](https://github.com/stainless-code/persist/pull/89) [`08ff5c4`](https://github.com/stainless-code/persist/commit/08ff5c4c958cbee9d54472c420a49e1139ab34fe) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - A tab that is still open after a release doesn't overwrite what the newer version of your app has saved. It stops saving, and the new option `onOutdated` lets you [ask for a reload](https://stainless-code.com/persist/guides/change-the-shape#a-tab-that-is-still-open).

### Patch Changes

- [#86](https://github.com/stainless-code/persist/pull/86) [`87fa26e`](https://github.com/stainless-code/persist/commit/87fa26ea4baaef3ad0c91352e6580381081def31) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Valtio: after a load, parts of the state that weren't saved could stay as they were when your app changed them. They can be changed now, and whoever holds a part of the proxy keeps it.

## 0.6.0

### Minor Changes

- [#84](https://github.com/stainless-code/persist/pull/84) [`3b4db44`](https://github.com/stainless-code/persist/commit/3b4db44354aabbd0467a618223d54488d4883a70) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Keep half-written forms, with React Hook Form and TanStack Form.

  - **`persistForm(form, { name, fields })`** saves a form while it differs from its default values. After a reload or a closed tab, the text is there again.
  - **A draft ends by itself**, when the form was sent or reset. It stays when sending fails.
  - **You name the fields.** A password is never saved because somebody forgot about it.

  The imports are `sources/react-hook-form` (7.61 or newer) and `sources/tanstack-form`.

## 0.5.0

### Minor Changes

- [#81](https://github.com/stainless-code/persist/pull/81) [`aff14df`](https://github.com/stainless-code/persist/commit/aff14dfc8179811df3d1b5d6a2bcc6107adef93c) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Save at once, and know when it is done.

  - **`saved.flush()`** writes a waiting change now, for example before someone leaves the page. It resolves to `true` when the storage has the latest change. The store goes on being saved after it.
  - **`saved.getSaveStatus()`** and **`saved.onSaveStatus(listener)`** say `saved`, `saving` or `failed`, for a small "Saved" next to a field.

  A change that waits for `throttleMs` is no longer forgotten when two reloads of the state overlap.

## 0.4.2

### Patch Changes

- [#78](https://github.com/stainless-code/persist/pull/78) [`ea3e0d6`](https://github.com/stainless-code/persist/commit/ea3e0d6b1c176632e183f9f46bd7b177e9b72e3e) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - An app no longer crashes at startup when the browser blocks `localStorage` or `sessionStorage`, for example because the user blocks all site data. The store now works without saving, and `onError` gets the reason, as on a server.

## 0.4.1

### Patch Changes

- [#39](https://github.com/stainless-code/persist/pull/39) [`4387948`](https://github.com/stainless-code/persist/commit/4387948554f6527515b4fb04632e893cf094e3ef) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Ship Intent skills for the full public surface — core `persist`, `persist-*` (sources/codecs/backends/transport), and `<framework>-persist`. Re-run `npx @tanstack/intent@latest install` if agent config still points at `skills/tanstack-store`.

## 0.4.0

### Minor Changes

- [#36](https://github.com/stainless-code/persist/pull/36) [`4cc9ec6`](https://github.com/stainless-code/persist/commit/4cc9ec672e881f054ec2da04c3b76cbe6779d592) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./codecs/standard-schema` — sync `~standard` codec, `PersistStorage` wraps (`withStandardSchema` / `withStandardSchemaAsync`), and JSON factories. Types vendored; no runtime peer. `createStorage` rethrows `PersistDecodeRethrowError` from decode (wrong-lane / programmer errors — not clearCorrupt).

  Remove `./codecs/zod`. Migrate to `createStandardSchemaStorage(getStorage, schema)` (Zod ≥3.24 / v4 via `~standard`). Encode writes schema `value` (defaults/transforms). Yup / async `~standard.validate` → async lane (async hydrate — gate UI).

## 0.3.0

### Minor Changes

- [#34](https://github.com/stainless-code/persist/pull/34) [`470ef1d`](https://github.com/stainless-code/persist/commit/470ef1dfbd702c506674b6639d14f26acf921dc2) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add Alpine framework adapter (`./frameworks/alpine`) — `useHydrated` + `$hydrated` plugin over `HydrationSignal`.

- [#34](https://github.com/stainless-code/persist/pull/34) [`470ef1d`](https://github.com/stainless-code/persist/commit/470ef1dfbd702c506674b6639d14f26acf921dc2) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add Lit `HydrationController` framework adapter (`./frameworks/lit`).

- [#31](https://github.com/stainless-code/persist/pull/31) [`f7d4abc`](https://github.com/stainless-code/persist/commit/f7d4abcbb39c1f7c4d4ec0a63324188ec5d85c60) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add first-party Pinia source adapter (`./sources/pinia`) with shape-named `persistStore` over `persistSource`.

- [#31](https://github.com/stainless-code/persist/pull/31) [`f7d4abc`](https://github.com/stainless-code/persist/commit/f7d4abcbb39c1f7c4d4ec0a63324188ec5d85c60) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add first-party Redux source adapter (`./sources/redux`) with `persistStore` and companion `persistableReducer` (classic + RTK).

## 0.2.1

### Patch Changes

- [#20](https://github.com/stainless-code/persist/pull/20) [`cb6ca1d`](https://github.com/stainless-code/persist/commit/cb6ca1dce91dc9f4716a5ac35f1cf4e6e707967c) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Ship the public docs site at https://stainless-code.com/persist (`apps/docs`); README is now the npm landing digest that links there.

## 0.2.0

### Minor Changes

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./frameworks/angular` and `./frameworks/preact` hydration adapters over the `HydrationSignal` seam.

  - `./frameworks/angular` (peer `@angular/core >=17.0.0`): `useHydrated(signal)` → readonly `Signal<boolean>`. Call inside a component's injection context (`effect()` requires it).
  - `./frameworks/preact` (peer `preact >=10.19.0`): `useHydrated(signal)` → `{ hydrated }` via `useSyncExternalStore` (preact/compat). `@ts-expect-error` on the 3-arg call (Preact types omit `getServerSnapshot`; runtime ignores it).

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./transport/crosstab` subpath — `createBroadcastCrossTab`, a zero-dep `BroadcastChannel` bridge for cross-tab sync over backends that fire no `storage` events (IndexedDB). Returns `{ crossTabEventTarget, wrap, close }`: pass the target as `crossTabEventTarget` and `wrap(storage)` as `storage` so writes/removes broadcast to other tabs. Posts `storageArea: null` on every event so key-only matching applies in every tab (each tab owns its own backend instance — reference equality on `raw` would fail across tabs). Guards `BroadcastChannel` availability (SSR, Node <18) and posts after the write settles so receivers rehydrate into committed state.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add two zero-dep storage wrappers over the `StateStorage` seam — both async web-global adapters (no peer dep), composing with `createStorage(backend, codec)`:

  - `./backends/encrypted` — `createEncryptedStorage(getStorage, { key })`: AES-GCM via WebCrypto (`crypto.subtle`). Each stored value is `base64(iv).base64(ciphertext)`; the AES-GCM auth tag means a wrong key or tampered ciphertext throws on decrypt → the backend's async `getItem` rejects → persist-core reports it via `onError` phase `"hydrate"` (NOT the codec's `clearCorruptOnFailure` path, which only fires when the codec throws parsing a raw value). Returns `undefined` when `crypto.subtle` is unavailable; `createStorage` then returns `undefined` (the consumer can fall back, or `persistSource` no-ops if no storage resolves).
  - `./backends/compressed` — `createCompressedStorage(getStorage, { format? })`: native `CompressionStream`/`DecompressionStream` (`gzip` | `deflate` | `deflate-raw`, default `gzip`); output is base64 so it stays string-wire. Returns `undefined` when the stream APIs are unavailable. Stacks with `createEncryptedStorage` (compress-then-encrypt is the standard order).

  **Design note:** encryption + compression are backend **wrappers**, not sync `StorageCodec`s, because `crypto.subtle` and the stream APIs are async and the `StorageCodec` seam is sync. The codec serializes the envelope (sync); the wrapper encrypts/compresses the serialized string (async).

  Also adds a README comparison table vs zustand-persist / redux-persist / @tanstack/query-persist-client / pinia-persist, and a migration guide with option-mapping tables + port snippets for each incumbent.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `createMigrationChain` — a zero-dep core helper that builds a `migrate` callback from a per-version step chain. Plug into `PersistOptions.migrate`.

  - `steps[N]` takes vN → v(N+1); the chain walks from the stored version to `version`, awaiting each.
  - `onNewer` (default `"throw"` — a downgrade is a bug) / `onOlder` (default `"discard"` — dropped support for that version).
  - Eager construction validation: a gap in the covered range, an out-of-range key, or a non-integer version throws now.
  - Beyond TanStack `buster` (discards on mismatch) — transforms instead.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./backends/node-fs` — `nodeFsStateStorage({ dir })`, an async `StateStorage<string>` over Node `fs.promises` (one file per key under `dir`). No peer dep (`node:fs` is a Node built-in). Keys are sanitized to filename-safe segments with a short hash suffix (`app:prefs:v1` → `app_prefs_v1.<hash>`) so distinct keys that sanitize to the same segment don't collide on one file; `..`/`.`/empty keys are refused; missing files map to `null` (no throw); the dir is created lazily on first write. Compose with `createStorage(() => nodeFsStateStorage({ dir }), codec)`. Unblocks server / SSR / CLI persistence.

  Also adds export/pack validation (`check:pack`: `@arethetypeswrong/cli` + `publint` + `knip`) and README storage + codec decision matrices.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add three React Native storage subpaths over the `StateStorage` seam, mirroring the `./backends/idb` template (own subpath, optional peer, no cross-entry value imports):

  - `./backends/async-storage` (peer `@react-native-async-storage/async-storage >=1.0.0`) — `asyncStorageStateStorage` / `createAsyncStorage`. Fully async, string-wire; `useHydrated` gating mandatory. Accepts a custom `AsyncStorage` instance (e.g. `getLegacyStorage()`) to namespace.
  - `./backends/mmkv` (peer `react-native-mmkv >=4.0.0`) — `mmkvStateStorage` / `createMmkvStorage({ id, path?, encryptionKey? })`. Synchronous (no hydration gate needed); uses the v4 `createMMKV` factory + `getString`/`set`/`remove` API. Pair `encryptionKey` for secrets-at-rest.
  - `./backends/secure-store` (peer `expo-secure-store >=12.0.0`) — `secureStoreStateStorage` / `createSecureStoreStorage`. OS keychain/keystore, async, **~2KB value limit per key** — for small secrets (auth tokens), not large state; pair `partialize` to persist a tiny slice.

  All three compose via `createJSONStorage` (jsonCodec default); swap codecs with `createStorage(backend, codec)`.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `createSessionStorage` — a zero-dep core DX factory over `sessionStorage` (per-tab; `crossTab` is meaningless). Returns `undefined` when `sessionStorage` is unavailable (SSR / non-DOM) or defined-but-broken (Node 22+ half-built global). No new subpath — exports from the core `.` entry.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./frameworks/solid` and `./frameworks/vue` hydration subpaths — `useHydrated(signal)` over the `HydrationSignal` seam, mirroring the React adapter (`./frameworks/react`).

  - `./frameworks/solid` (peer `solid-js >=1.6.0`): returns a Solid `Accessor<boolean>` via `from`; the subscription is owned by the reactive scope and cleaned up on scope dispose. Uses the `from(producer, initialValue)` overload so the accessor is `Accessor<boolean>` (not `boolean | undefined`); reads `isHydrated()` for the initial value (pull-model signal — no initial notification).
  - `./frameworks/vue` (peer `vue >=3.3.0`): returns a Vue `Ref<boolean>` via `shallowRef`; subscription cleaned up via `onScopeDispose` — call inside `setup()` or an `effectScope()`.

  Both render `true` on the server (the no-op `PersistApi` is always-hydrated, so the signal is `true` server-side) — matching the `HydrationSignal` adapter contract. Each ships as its own subpath with the peer as optional, no cross-entry value imports.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add four source adapters over the `PersistableSource` seam — shape-named (not library-named): same persistable shape → same name → same merge semantics, regardless of library; the subpath carries the library. Each is a thin `persistSource` wrapper mapping the library's store API:

  - `./sources/zustand` (peer `zustand >=4.0.0`): `persistStore(store, opts)` — zustand's `getState`/`setState`/`subscribe` map directly. Same name + shallow-spread merge as `./sources/tanstack-store`'s `persistStore` (same shape); alias one if importing both.
  - `./sources/jotai` (peer `jotai >=2.0.0`): `persistAtom(store, atom, opts)` — wraps a writable atom + jotai `Store`; replace-merge default (like `persistAtom` from `./sources/tanstack-store`) so primitive atoms don't hydrate to `{}`.
  - `./sources/valtio` (peer `valtio >=1.0.0`): `persistProxy(proxyObject, opts)` — `snapshot` for reads, `Object.assign` for writes, `subscribe` for changes.
  - `./sources/mobx` (peer `mobx >=6.0.0`): `persistObservable(observable, opts)` — `toJS` for reads, `Object.assign` for writes, `observe` for changes.

  Each is its own subpath with the peer optional, no cross-entry value imports. README "Wrapping your store" recipe section shows both the shipped adapter + the underlying `persistSource` mapping for customization.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Reorganize the public subpath namespace. Adapter subpaths are now category-prefixed. **Breaking** (early package; consumers must update imports) — the four subpaths that existed on `main` are renamed:

  - `./seroval` → `./codecs/seroval`
  - `./idb` → `./backends/idb`
  - `./tanstack-store` → `./sources/tanstack-store`
  - `./react` → `./frameworks/react`

  The rest of the surface (`./codecs/zod`, `./backends/{async-storage,mmkv,secure-store,encrypted,compressed,node-fs}`, `./transport/crosstab`, `./sources/{zustand,jotai,valtio,mobx}`, `./frameworks/{solid,vue,svelte,svelte-store,angular,preact}`) is NEW — added by sibling changesets, not renames.

  The `.` (core) entry is unchanged.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add Svelte hydration adapters over the `HydrationSignal` seam, covering both pre- and post-runes Svelte. Two subpaths because `svelte/reactivity` (runes) is Svelte 5+ and would break a Svelte 4 import — each subpath owns its dep range:

  - `./frameworks/svelte` (requires Svelte ≥5.7 at runtime for `createSubscriber`; the package peer stays `>=3.0.0` shared with `./frameworks/svelte-store`) — `hydratedRune(signal)` via `svelte/reactivity` `createSubscriber`. Returns `{ readonly current: boolean }`; read `current` inside a reactive context (`$derived`/`$effect`/component/`{#if}`). Subscription owned by the reactive context, cleaned up on context dispose. Post-runes.
  - `./frameworks/svelte-store` (peer `svelte >=3.0.0`) — `hydratedStore(signal)` via `svelte/store` `readable`. Returns `Readable<boolean>`; auto-subscribe with `$hydratedStore`. Works on Svelte 4 (pre-runes) AND Svelte 5 (for users who prefer the store API). Subscription tied to the store's subscriber lifecycle.

  Both render `true` on the server (no-op `PersistApi` is always-hydrated) — matching the `HydrationSignal` adapter contract. Each is its own subpath with `svelte` optional, no cross-entry value imports.

- [#7](https://github.com/stainless-code/persist/pull/7) [`934af37`](https://github.com/stainless-code/persist/commit/934af373f3653707537e47100021a9dbc008a94a) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Add `./codecs/zod` subpath — `zodCodec` / `createZodStorage`, a schema-gated codec over the `StorageCodec` seam. `encode` validates `state` against a `ZodType` before serializing the envelope (invalid state never persists; the throw surfaces via `onError` phase `"write"`). `decode` parses + validates the stored `state`; a validation failure throws into persist-core's corrupt-payload path → returns `null`, or with `clearCorruptOnFailure` removes the key. Validates `state` only — `version` / `timestamp` / `buster` stay the envelope's concern. `zod` is an optional peer (`>=3.20.0`, stable across v3/v4 via `ZodType` + `.parse`).

## 0.1.1

### Patch Changes

- [#4](https://github.com/stainless-code/persist/pull/4) [`efc5614`](https://github.com/stainless-code/persist/commit/efc5614799cd26c7e81b8a679d13f058deadd475) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - `createStorage` now shape-checks the resolved backend and treats one missing `getItem`/`setItem`/`removeItem` as unavailable. Fixes the Node 22+ SSR crash where `localStorage` exists as an object (so the availability lookup doesn't throw) but its methods are `undefined` without a valid `--localstorage-file` path — previously this passed availability and threw `storage.getItem is not a function` inside `hydrate`; now `persistSource`/`persistStore`/`persistAtom` collapse to the no-op `PersistApi`.

## 0.1.0

### Minor Changes

- [#2](https://github.com/stainless-code/persist/pull/2) [`dbf0428`](https://github.com/stainless-code/persist/commit/dbf0428edf45479a45dd6a092ba7f130278b9691) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Ship consumer Agent Skills via TanStack Intent. Adds `skills/tanstack-store/SKILL.md` (packaged in the npm tarball), the `tanstack-intent` keyword for registry discovery, `intent:validate` / `intent:stale` scripts, `intent validate` gated in `prepublishOnly`, and a `check-skills.yml` CI workflow for skill validation + post-release staleness review. No runtime API change.
