# @stainless-code/persist

## 0.9.1

### Patch Changes

- [#148](https://github.com/stainless-code/persist/pull/148) [`8cff82d`](https://github.com/stainless-code/persist/commit/8cff82df9cb432a81e718e6b41ee4e21a0ee64d7) Thanks [@mbogdanov](https://github.com/mbogdanov), [@SutuSebastian](https://github.com/SutuSebastian)! - With `crossTab`, a change that waits for `throttleMs` stays when another tab only saves what this one knows already, such as the defaults of a part that nobody has changed. Until now, it was replaced by that.

## 0.9.0

### Minor Changes

- [#159](https://github.com/stainless-code/persist/pull/159) [`bd1aa86`](https://github.com/stainless-code/persist/commit/bd1aa86123e98da7c01be3828a36d6faaa282919) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **A read that fails once no longer lets the next change replace what is saved.** When the storage couldn't be read, the store started with its defaults, and the next change was saved over an entry that was still good. Now Persist reads it again before it saves for the first time:

  - **If that works,** what is saved is loaded. Persist keeps the change if it can tell that nothing saved is lost by it. Otherwise what was saved wins. In a form, what somebody types in a field stays, and a `merge` of your own decides for itself. [Load and save](https://stainless-code.com/persist/concepts/load-and-save) has the cases.
  - **If it finds data of a newer version of your app,** that stays, and this tab stops saving, as an old tab does.
  - **If it fails too,** the change is saved, as before. So an app whose key is lost goes on. If the right key may still come back, [let go of the store until you have it](https://stainless-code.com/persist/guides/encrypt#with-the-wrong-key).
  - **If it can't be saved either,** the next change reads again first. So a storage that was away for a while mostly keeps what it had. It can still be replaced if it comes back just between that read and the save, or if a `retryWrite` of yours tries the same save again later. As long as it is away, `onError` hears of two errors for each save, one for the read and one for the save itself.

  While it reads again, your page stays as it is: `hasHydrated()` stays `true`, and `onHydrate` and `onFinishHydration` don't call you again. A broken entry is replaced with the next change, as before.

  **A logout stays a logout while another tab migrates.** A tab that was just bringing data of an older version along wrote it back after another tab had cleared everything. Now it looks once more right before that, and writes nothing if the entry is gone. That costs one more read, only for a migration.

  **An old tab goes on saying `failed` after `clearStorage()`.** It saves nothing any more since a newer version of your app has saved. But after a clear, `getSaveStatus()` said `saved`, and `flush()` said `true`.

  **A form keeps the draft of a field that appears later,** also when somebody writes something in it and erases it again before the draft has come in.

- [#156](https://github.com/stainless-code/persist/pull/156) [`c6a16b5`](https://github.com/stainless-code/persist/commit/c6a16b5f206d4a30b7e0add4d96de76edff19bc0) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **A storage that you have chosen is never swapped for localStorage any more.** When it couldn't be made, the function returned `undefined`, and Persist took that for "nothing chosen": it saved to localStorage, for good, and said nothing. This concerned `createSessionStorage()` where the browser blocks it, compressed storages without `CompressionStream`, and encrypted ones on a page over plain `http`. That one saved plain text. Now nothing is saved, and `onError` gets the error, or the console during development.

  **What to change:** if you pass `undefined` on purpose to get localStorage, leave the option out instead. Otherwise that store saves nothing any more, and the message says so.

  ```ts
  // before
  persistStore(store, {
    name,
    storage: isNative ? createMmkvStorage({ id: "app-prefs" }) : undefined,
  });
  // after
  persistStore(store, {
    name,
    ...(isNative && { storage: createMmkvStorage({ id: "app-prefs" }) }),
  });
  ```

  What was saved in localStorage before stays there.

- [#167](https://github.com/stainless-code/persist/pull/167) [`caf3519`](https://github.com/stainless-code/persist/commit/caf3519aabe012ae199a0bd51e943bb82c2ab1d6) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **A page that waits for the saved state is no longer taken away later.** `hydrated` of all frameworks and `hasHydrated()` went back to `false` with each later load. With `crossTab`, each change in one tab took the page of the other one away for a moment, with the cursor and what was being typed. Now they say that the first load is over, and stay `true`.

  If you used that going back, change it:

  - **A placeholder for each `rehydrate()` of your own:** listen to `onHydrate` and `onFinishHydration`. They call you for each load that the start, you or another tab has asked for, as before.
  - **Something that runs after each load because `hydrated` has changed, such as an effect:** it now runs only after the first one. Listen to your store instead.
  - **Waiting for `rehydrate()` by asking `hasHydrated()`:** that is `true` at once now. Await the promise that `rehydrate()` returns.

### Patch Changes

- [#161](https://github.com/stainless-code/persist/pull/161) [`4a45a12`](https://github.com/stainless-code/persist/commit/4a45a125fbeecb5a782e6b4f012978009efc8d5d) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - `require()` and Jest find the packages. They get the same file as `import`. Jest has to compile ES modules in `node_modules`; the README shows the setting, and what helps with Valtio, Preact, Solid and Seroval in CommonJS code.

## 0.8.1

### Patch Changes

- [#149](https://github.com/stainless-code/persist/pull/149) [`9bf4845`](https://github.com/stainless-code/persist/commit/9bf48450da7f71755d364d88bb302dcccd833b57) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **A store whose whole state is a list, a number or a text comes back as it was saved.** The default `merge` spread everything into an object: `["milk"]` came back as `{ 0: "milk" }`, and `5` as `{}`, and the next change saved that. Now only objects are combined field by field, as always, and everything else is taken as it was saved: a list with TanStack Store, Redux, Zustand, Valtio and MobX, and with the first three also a number, a text, or a `Map`, a `Set` or a `Date` with a codec that keeps them. If an app has saved such a damaged state already, the store starts with its defaults, and `onError` hears of it, see below.

  **What is saved isn't loaded any more when it is of another kind than the state,** such as a list where the store now has an object. The store keeps its state, and `onError` hears of it, with the phase `hydrate`. Over a number, a text or a boolean, only damage from earlier versions is refused: a saved `5` over `""` loads. A saved `null` or `false` is no fault: `partialize: (state) => state.draft && …` had nothing to save, and the state stays as it is. If your `partialize` returns another kind of value than the state, for example only a token, add a `merge`:

  ```ts
  partialize: (state) => state.token,
  merge: (token, state) => ({ ...state, token: token as string }),
  ```

- [#137](https://github.com/stainless-code/persist/pull/137) [`f6e7da2`](https://github.com/stainless-code/persist/commit/f6e7da2cc9b500e24b85c638eb8bce4e99beaeb3) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Two fixes for data that came back, or got lost.

  - **A logout while a store still loads.** `clearAll()` and `clearStorage()` removed the entry, but the load had read it already, and saved it again if `version` was raised with `migrate`, or if anything had changed in the meantime. So the data of the last user was back on the device. Now a clear ends a load that is on its way: it brings nothing in, and it migrates, removes and reports nothing. What waited to be saved is forgotten, and the store keeps what it has. This concerns storages that answer later: IndexedDB, encrypted, compressed, files.
  - **A reset in several tabs.** With `skipPersist` and `onCrossTabRemove: () => store.setState(initial)`, as in [the guide](https://stainless-code.com/persist/guides/several-tabs#when-another-tab-clears-it), a tab that went back to the defaults deleted what the other tab had saved since. The change was gone from both tabs. Now, what a store becomes inside `onCrossTabRemove` saves and removes nothing. After it, the tab loads the entry if there is one again, unless somebody has changed something in the meantime. If a store is saved in two parts, [put back only the fields of the part](https://stainless-code.com/persist/guides/two-storages#several-tabs) that was removed: the other part takes the rest for a change.

- [#143](https://github.com/stainless-code/persist/pull/143) [`8dfe5ec`](https://github.com/stainless-code/persist/commit/8dfe5ecb86f3ea82e4d8036153d5403ff0054126) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Errors reach the app, and only there.

  - **A broken entry is told.** When the saved entry was half a text, or a schema rejected it, the store started with its defaults, and nobody heard of it. Now `onError` gets the reason, with the phase `hydrate`, once for each load. Without `onError`, you see it in the console during development. What happens to the entry stays as it was, also with `clearCorruptOnFailure`.
  - **An `onError` that throws** no longer reaches the code that changes your store, `flush()` no longer says `true` in that case, and a store no longer loads forever. The error isn't swallowed: it shows up as an uncaught one, a moment later. So a test with `onError: (error) => { throw error }` sees it as an uncaught error now, and no longer at the line that changed the store.
  - **`onFinishHydration` always calls you.** When the browser blocked the storage, or there was none, a listener on the line after `persistStore()` was never called, so an app that waited for it never started. Without a storage, `hasHydrated()` was `true` from the start. In a browser, it is `false` now until the listeners are told, once, as with every other storage. On a server without a storage, and in a worker, it stays `true`, and nobody is called. And one listener that throws no longer keeps the others from being called.

  If you have written a `PersistStorage` of your own, `getItem` now gets a second argument, `onBroken`. Call it with the error when an entry is there and can't be used. You don't have to.

- [#135](https://github.com/stainless-code/persist/pull/135) [`653b616`](https://github.com/stainless-code/persist/commit/653b616043d239310e145539dbaac6a22b37fff0) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - The skill for a store of your own tells its listeners about each change, so that changes are saved and your UI hears of the load. The skill for Secure Store saves `{ token }` instead of the bare text, which came back as single letters.

- [#126](https://github.com/stainless-code/persist/pull/126) [`23b2fdb`](https://github.com/stainless-code/persist/commit/23b2fdbb0ff31d6dd9f8e235d420974853b1eb80) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **If you use `nodeFsStateStorage`, please update.** With files in Node, a saved state could be lost:

  - **Two quick changes could destroy the file.** The second save began while the first was still running, and both wrote to the same file. The next start loaded an older state or none, though `flush()` had said `true`. Saves of one name now run one after another, and two names never wait for each other.
  - **A full disk could delete the last good entry.** The file was emptied before the new state was written. Now the new state goes to a file of its own first, and then takes the place of the old one. If that fails, the old one stays.
  - **Another program could read half a file** during a save. Now it gets the old state or the new one.

  Your files keep their names and are read as before. The folder now needs room for one more entry during a save, and your program must be allowed to make files in it.

- [#127](https://github.com/stainless-code/persist/pull/127) [`aec8c72`](https://github.com/stainless-code/persist/commit/aec8c72fbde4cc92c56b57f1015464b11d721ddc) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **If you use Secure Store with the name of a user in `name`, please update.** One person could load the token of another on the same phone, because every sign that Secure Store doesn't allow became `_`: `auth:王伟` and `auth:李娜` were both `auth___`, and `jo+work@x` was the same as `jo_work@x`. Now such names have an entry of their own.

  They start empty once, so these people log in again. That is every name with a sign other than letters, digits, `_`, `.`, `-` and `:`. All others keep what they have, such as `auth_token` and `auth:token:v1`.

- [#132](https://github.com/stainless-code/persist/pull/132) [`6d3d242`](https://github.com/stainless-code/persist/commit/6d3d2424000f9aab4d5921449e9615f46ca18928) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - `useHydrated` works in Solid 2. Before, the page stayed empty there, with `[REACTIVITY_HALTED]` in the console, because Solid 2 changed a function that Persist used. The same code now runs in Solid 1, from 1.6 on, and in Solid 2, and you have nothing to change.

- [#115](https://github.com/stainless-code/persist/pull/115) [`9b7a369`](https://github.com/stainless-code/persist/commit/9b7a3690af92a07005de92624dfe5e84ff1a5f4c) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - The description of `throttleMs` says what happens with `crossTab`: a change that waits is lost when another tab saves. [The guide](https://stainless-code.com/persist/guides/several-tabs#with-throttlems) shows three ways around it.

- [#147](https://github.com/stainless-code/persist/pull/147) [`b71f436`](https://github.com/stainless-code/persist/commit/b71f436489705715fcc6fb684531963550d7163b) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **On a server, `useHydrated` now says `true` in Vue, Svelte, Solid, Angular and Lit**, as it does in React. Before, it was `false` there if the store had a storage that answers later or `skipHydration`, and the server rendered your placeholder instead of the page.

  In Vue, Solid, Angular and Lit, the first render in the browser now says the same as the server, and the real value comes right after it. Before, Vue warned of a difference, Solid didn't show the placeholder, and Angular kept the page next to the placeholder while a request was running. An app without a server waits from the start, as before.

  A test of yours that runs without a DOM (such as Vitest with `environment: "node"`) and expects `false` at first gets `true` now in Svelte and Lit, because it looks like a server.

  Preact stays as it is, since it gives a hook no way to do this. [The page about Preact](https://stainless-code.com/persist/frameworks/preact#with-a-server) says what that means for a page from a server.

- [#152](https://github.com/stainless-code/persist/pull/152) [`3052776`](https://github.com/stainless-code/persist/commit/3052776b645049b5749c8ac8da66ebb6a78dbf55) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - **With Valtio, a change counts from the moment you make it,** as with the other stores. Valtio tells others of it a moment later, so what you called on the next line came first:

  - a change, then `destroy()`: the change was lost. Now it is saved. So let go of the store before you empty it: `state.items = []` and then `destroy()` saves the empty list now, as with Zustand.
  - a change, then `clearStorage()`: the change was saved after the clear. Now nothing is.
  - a change, then `rehydrate()`: the change was lost. Now it is saved, and then loaded. With `throttleMs`, what is saved still wins over a change that waits, as with every store.
  - `clearStorage()` in `onFinishHydration`: the old entry came back. Now it stays gone.

  Pinia tells later as well, and can't be asked, so the first three are still so there: call `await saved.flush()` before.

  **With `throttleMs`, an error in your `skipPersist` or `partialize` goes to `onError`,** with every store. Before, it was thrown at the line that changed the store, and nobody else heard of it. In production, an app without `onError` hears nothing of it now, so pass one. `clearStorage()` and `destroy()` always finish, whatever your code throws.

  **After `destroy()`, a tab no longer hears that a newer version has saved.** That could happen when a store was let go of right after it had loaded from an empty storage that answers later.

  If you have connected a store of your own that calls its listeners later, `subscribe` can now give back `tellNow` next to `unsubscribe`. You don't have to.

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
