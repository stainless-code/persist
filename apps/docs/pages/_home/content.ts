/** Texts and code of the home page. */
export const promises = [
  {
    title: "Your store stays as it is",
    text: "Persist listens to it from the outside and adds no fields to your state.",
  },
  {
    title: "Your UI knows when to wait",
    text: "One signal says whether the saved state is back, in the framework you use.",
  },
  {
    title: "Storage is one line",
    text: "Swap localStorage for IndexedDB, and the rest of your code stays the same.",
  },
];

export const problem = {
  before:
    "Saving is the easy half. After a reload, the app starts with its defaults, and IndexedDB answers a moment later. For that moment, your user sees an empty cart or the wrong theme.",
  after:
    "Persist loads the saved state and tells your UI when it is in. Until then you show a placeholder, and then the real cart. Nothing jumps.",
};

export const asks = [
  {
    question: "What if the shape of my state changes?",
    code: "migrate",
    text: "brings saved data from any older version up to date, step by step.",
    href: "/recipes/options#bring-old-data-up-to-date",
  },
  {
    question: "What if the saved data is broken?",
    code: "withStandardSchema",
    text: "checks it with Zod, Valibot or ArkType. What doesn’t fit is not loaded.",
    href: "/recipes/standard-schema",
  },
  {
    question: "What if it is too old?",
    code: "maxAge",
    text: "ignores and removes saved state that is older than you allow.",
    href: "/recipes/options#drop-what-is-too-old",
  },
  {
    question: "What if storage is full?",
    code: "retryWrite",
    text: "asks you for a smaller state and tries again.",
    href: "/recipes/options#react-to-a-full-storage",
  },
  {
    question: "Do my other tabs follow?",
    code: "crossTab",
    text: "loads the change in every open tab, with IndexedDB too.",
    href: "/recipes/crosstab",
  },
  {
    question: "Can I save only a part?",
    code: "partialize",
    text: "picks what is saved. The rest stays in memory.",
    href: "/recipes/options#save-only-a-part",
  },
  {
    question: "Can I encrypt it?",
    code: "createEncryptedStorage",
    text: "puts AES-GCM around any storage that keeps text. You bring the key.",
    href: "/recipes/composition",
  },
  {
    question: "How do I clear everything at logout?",
    code: "clearAll",
    text: "removes the saved state of every store in your registry.",
    href: "/recipes/options#clear-everything-at-logout",
  },
];

export const steps = [
  {
    title: "Connect",
    text: "Point your store at a storage and give it a name. Every change is saved from then on.",
    code: "persistStore(store, { name, storage })",
  },
  {
    title: "Wait",
    text: "Show a placeholder until the saved state is in. With localStorage there is nothing to wait for.",
    code: "const { hydrated } = useHydrated(signal)",
  },
  {
    title: "Change your mind",
    text: "Rename a field or add one. What people saved before comes along.",
    code: "{ version: 2, migrate }",
  },
];

export const works = [
  {
    title: "Stores",
    text: "Zustand, Redux, Pinia, Jotai, Valtio, MobX, TanStack Store, or your own.",
    href: "/recipes/wrapping-stores",
    link: "Connect your store",
  },
  {
    title: "Storage",
    text: "localStorage, IndexedDB, files in Node, and AsyncStorage, MMKV and Secure Store on phones. Or your own, with three functions.",
    href: "/concepts/choosing-storage",
    link: "Choose a storage",
  },
  {
    title: "Frameworks",
    text: "React, Vue, Svelte, Solid, Angular, Preact, Lit and Alpine.",
    href: "/guides/hydration",
    link: "Wait for the saved state",
  },
  {
    title: "Formats",
    text: "JSON as it comes, or seroval for Set, Map and Date. IndexedDB keeps those without any.",
    href: "/concepts/choosing-codec",
    link: "Choose a format",
  },
];

export const facts = [
  {
    title: "Only what you import",
    text: "The core has no dependencies. Each store, storage and framework is an import of its own.",
    href: "/concepts/entry-points",
    link: "All imports",
  },
  {
    title: "Free",
    text: "MIT licence, also at work. The source is on GitHub.",
    href: "https://github.com/stainless-code/persist",
    link: "Read the source",
  },
];

/** What the picker can put together. Each line of code comes from here. */
export const stores = [
  { name: "Zustand", from: "zustand", call: "persistStore(usePrefs, {" },
  { name: "Redux", from: "redux", call: "persistStore(store, {" },
  { name: "Pinia", from: "pinia", call: "persistStore(usePrefs(), {" },
  { name: "Jotai", from: "jotai", call: "persistAtom(store, prefsAtom, {" },
  { name: "Valtio", from: "valtio", call: "persistProxy(prefs, {" },
  { name: "MobX", from: "mobx", call: "persistObservable(prefs, {" },
  { name: "TanStack", from: "tanstack-store", call: "persistStore(store, {" },
] as const;

export const storages = [
  {
    name: "localStorage",
    make: "createJSONStorage",
    from: "",
    call: "createJSONStorage(() => localStorage)",
  },
  {
    name: "IndexedDB",
    make: "createIdbStorage",
    from: "/backends/idb",
    call: "createIdbStorage()",
  },
  {
    name: "MMKV",
    make: "createMmkvStorage",
    from: "/backends/mmkv",
    call: 'createMmkvStorage({ id: "app" })',
  },
  {
    name: "AsyncStorage",
    make: "createAsyncStorage",
    from: "/backends/async-storage",
    call: "createAsyncStorage()",
  },
] as const;
