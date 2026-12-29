/** The questions of `guides/faq`, on the page and as FAQ data for search engines. */
export const PERSIST_FAQS = [
  {
    question: "Why does my page show the defaults for a moment?",
    answer:
      "Your storage answers after the first paint. IndexedDB, AsyncStorage, Secure Store and files always do, and so does everything encrypted or compressed. Show a placeholder until `useHydrated` says that the state is in: [Wait for the saved state](/guides/hydration).",
  },
  {
    question: "Why don’t my other tabs follow?",
    answer:
      "With localStorage, set `crossTab: true`. IndexedDB doesn’t tell other tabs about a change, so it needs `createBroadcastCrossTab` too: [Several tabs](/recipes/crosstab).",
  },
  {
    question: "Why is my Set, Map or Date gone?",
    answer:
      "JSON can’t hold them. Use `createSerovalStorage`, or IndexedDB with `createIdbStorage`, which keeps them as they are: [Choose a format](/concepts/choosing-codec).",
  },
  {
    question: "What happens when storage is full?",
    answer:
      "Your store keeps working, and `onError` gets the error. With `retryWrite` you can save a smaller state instead: [React to a full storage](/recipes/options#react-to-a-full-storage).",
  },
  {
    question: "Why was my saved state not loaded?",
    answer:
      "Set `onError`, because without it production stays silent. Often the `version` changed and there is no `migrate`: [Bring old data up to date](/recipes/options#bring-old-data-up-to-date).",
  },
  {
    question: "How do I clear everything at logout?",
    answer:
      "Put your stores into one registry and call `clearAll`: [Clear everything at logout](/recipes/options#clear-everything-at-logout).",
  },
  {
    question: "Can I encrypt what I save?",
    answer:
      "Yes, with `createEncryptedStorage` around any storage that keeps text. You bring the key: [Encrypt or compress](/recipes/composition).",
  },
  {
    question: "Do I have to clean up?",
    answer:
      "Not for a store that lives as long as your app. If it goes away before that, call `destroy()`: [A store that belongs to one component](/guides/idb-react#a-store-that-belongs-to-one-component).",
  },
] as const;
