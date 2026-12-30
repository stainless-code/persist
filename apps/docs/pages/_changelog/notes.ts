/**
 * What a release means for the person who updates, in a few words. A release without an
 * entry here takes the first sentence of its own notes, so a new one is never missing.
 */
export interface Note {
  headline: string;
  points?: readonly string[];
  /** What to change in your code, or to look at, when you come from an older version. */
  before?: readonly string[];
}

export const NOTES: Readonly<Record<string, Note>> = {
  "0.9.1": {
    headline: "What you just typed stays when another tab saves nothing new",
    points: [
      "With `crossTab` and `throttleMs`, a change that still waits is no longer replaced when another tab only saves what this one knows already, such as the defaults on first use.",
      "Thanks to mbogdanov, who built the first version of this fix and its tests.",
    ],
  },
  "0.9.0": {
    headline: "Good data stays when the storage fails once",
    points: [
      "When the storage can’t be read for a moment, Persist reads it again before it saves. Before, the next change replaced what was saved.",
      "With `crossTab`, a page that waits for the saved state is no longer taken away while somebody types in another tab.",
      "A storage that you have chosen is never swapped for localStorage. If it can’t be made, nothing is saved, and `onError` hears of it.",
      "A form keeps the draft of a field that appears later.",
      "`require()` and Jest find the packages. Jest needs a few lines of setup, which the README shows.",
    ],
    before: [
      "If you pass `storage: undefined` on purpose to get localStorage, leave the option out, also in a condition such as `isNative ? storage : undefined`. Otherwise that store saves nothing any more.",
      "If your storage can’t be made in some browsers, such as an encrypted one on a page over plain `http`, your app saved to localStorage there until now, as plain text. Now it saves nothing there. The old entry stays, so remove it.",
      "`hydrated` and `hasHydrated()` stay `true` after the first load. For a placeholder at each later load, use `onHydrate` and `onFinishHydration`. To run something after each load, listen to your store. To wait for `rehydrate()`, await the promise it returns.",
    ],
  },
  "0.8.1": {
    headline:
      "A store whose whole state is a list, a number or a text comes back as it was saved",
    points: [
      "What you clear while a store still loads stays gone. Before, a logout in that moment could bring back the data of the last user.",
      "If you save to files in Node, please update: two quick changes or a full disk could destroy the saved state.",
      "`onError` hears of a broken entry, and `onFinishHydration` also calls you when the browser blocks the storage.",
      "`useHydrated` works in Solid 2.",
    ],
    before: [
      "With Valtio, call `destroy()` before you empty the state. The other way round, the empty state is saved now.",
      "With Secure Store, a name with a sign other than letters, digits, `_`, `.`, `-` and `:` has an entry of its own now, for example `jo+work@x`. It starts empty once, so these people log in again.",
      "If your `partialize` returns another kind of value than the state, for example only a token, add a `merge`.",
    ],
  },
  "0.8.0": {
    headline: "Two traps less",
    points: [
      "`setOptions` no longer takes another name or storage, so nobody’s state is saved under someone else’s name.",
      "There is one way to hear that loading is over: `useHydrated` for your UI, and `onFinishHydration` for your code.",
    ],
    before: [
      "If you change `name` or `storage` with `setOptions`, call `destroy()` and attach the store again. The guide about several users shows it.",
      "`onRehydrateStorage` is gone. Use `saved.onFinishHydration(listener)`, and `onError` for errors. It also calls you when loading failed.",
    ],
  },
  "0.7.3": {
    headline: "What you delete is gone, also when it is encrypted",
    points: [
      "With an encrypted or compressed storage, a logout right after a change left the entry on the device. Please update if you use one.",
      "An older save can no longer replace a newer one there.",
      "`flush()` waits for the last change with Valtio and Pinia, too.",
      "Attaching a store inside a Vue or MobX effect no longer hangs the app during development.",
    ],
  },
  "0.7.2": {
    headline: "Persist writes only when what you save has changed",
    points: [
      "An open menu no longer saves your theme again, and neither does a page load.",
      "If you save one store in two parts, loading one part no longer overwrites the other.",
      "With `crossTab`, two open tabs no longer save in turn without end.",
      "Opening a page no longer starts `maxAge` again.",
    ],
  },
  "0.7.1": {
    headline:
      "Saving goes on after a lost connection, and with Pinia in IndexedDB",
    points: [
      "When a browser closes IndexedDB, for example after a long sleep, Persist opens it again.",
      "A Pinia store can be saved in IndexedDB.",
      "A MobX store keeps the other stores it refers to when it loads.",
    ],
  },
  "0.7.0": {
    headline: "See what is saved, in TanStack Devtools",
    points: [
      "The new package `@stainless-code/persist-devtools` answers one question first: will it survive a reload?",
      "Try what your app does when the storage is full or blocked.",
      "Every store shows up by itself, in development only.",
      "A tab that is still open after a release doesn't overwrite what the newer version of your app has saved.",
    ],
  },
  "0.6.0": {
    headline: "Keep a half-written form",
    points: [
      "`persistForm` saves a draft with React Hook Form and TanStack Form, and forgets it once it was sent.",
      "Only the fields you name are saved, so a password never gets into the storage by accident.",
    ],
  },
  "0.5.0": {
    headline: "Save at once, and know when it is done",
    points: [
      "`flush()` writes a waiting change now, for example before someone leaves the page.",
      "`getSaveStatus()` and `onSaveStatus()` say `saved`, `saving` or `failed`, for a small “Saved” next to a field.",
    ],
  },
  "0.4.2": {
    headline: "Your app starts, even when the browser blocks storage",
  },
  "0.4.1": {
    headline: "Skills for your agent, for every part of Persist",
    before: [
      "If your agent uses the skill `tanstack-store`, run `npx @tanstack/intent@latest install` again.",
    ],
  },
  "0.4.0": {
    headline: "Check saved data with the schema library you use",
    points: [
      "Any library that follows Standard Schema works, for example Zod.",
    ],
    before: [
      "`codecs/zod` is gone. Use `createStandardSchemaStorage` from `codecs/standard-schema`, with Zod 3.24 or newer.",
    ],
  },
  "0.3.0": {
    headline: "Redux, Pinia, Lit and Alpine",
    points: [
      "Save a Redux or a Pinia store.",
      "Wait for the saved state in Lit and in Alpine.",
    ],
  },
  "0.2.1": { headline: "The docs you are reading" },
  "0.2.0": {
    headline: "Stores, storages and frameworks to choose from",
    points: [
      "Stores: Zustand, Jotai, Valtio and MobX.",
      "Storages: React Native, files in Node, and a layer that encrypts or compresses.",
      "Frameworks: Vue, Svelte, Solid, Angular and Preact.",
      "Bring saved data along when its shape changes, and keep tabs in step with IndexedDB.",
    ],
    before: [
      "Four imports have a new path: `idb` is `backends/idb`, `seroval` is `codecs/seroval`, `react` is `frameworks/react` and `tanstack-store` is `sources/tanstack-store`.",
    ],
  },
  "0.1.1": { headline: "No more crash on a server with Node 22" },
  "0.1.0": { headline: "The first release, with a skill for your agent" },
};
