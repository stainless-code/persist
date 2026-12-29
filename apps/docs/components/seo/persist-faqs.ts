/** The questions of the help page, there and as FAQ data for search engines. */
export const PERSIST_FAQS = [
  {
    question: "Why is nothing saved?",
    answer:
      "Look at `onError` first. A `DataCloneError` means that your state has functions in it and goes into IndexedDB: [name the fields to save](/guides/save-a-part). With MobX, a `push` into a list isn’t a change of a field: [replace the list](/stores/mobx#replace-a-list-dont-push).",
  },
  {
    question: "Why isn’t my saved state loaded?",
    answer:
      "Often the `version` changed and there is no `migrate`: [Bring saved data along](/guides/change-the-shape). Or the `name` changed, and Persist looks in another place. Data that doesn’t fit [your schema](/guides/check-saved-data) isn’t loaded either.",
  },
  {
    question: "Why does my page show the defaults for a moment?",
    answer:
      "Your storage answers after the first paint. IndexedDB, AsyncStorage, Secure Store and files always do, and so does everything encrypted or compressed. Show a placeholder until the state is in: [Wait for the saved state](/frameworks). With localStorage, it is often a page that was built in advance and has the default theme in it: [Read the theme in the head](/guides/theme-without-flash).",
  },
  {
    question: "Why is a new field undefined for some users?",
    answer:
      "It is inside an object, and the saved object replaces the whole one in your store. [Add a step for it](/guides/change-the-shape#do-i-need-this-for-a-new-field).",
  },
  {
    question: "Why don’t my other tabs follow?",
    answer:
      "With localStorage, set `crossTab: true`. IndexedDB doesn’t tell other tabs about a change, so it needs [a few more lines](/guides/several-tabs#indexeddb).",
  },
  {
    question: "Why is my Set, Map or Date gone?",
    answer:
      "JSON can’t hold them. IndexedDB can, and for localStorage there is [another format](/guides/set-map-date).",
  },
  {
    question: "What happens when storage is full?",
    answer:
      "Your store keeps working, and `onError` gets the error. You can also [save a smaller state](/guides/full-storage).",
  },
  {
    question: "What if the browser blocks storage?",
    answer:
      "Some people block all site data. Your app still works, nothing is saved, and `onError` hears about it. This needs Persist 0.4.2 or newer: before, creating the store threw an error.",
  },
  {
    question: "Do I have to clean up?",
    answer:
      "Not for a store that lives as long as your app. If it goes away before that, call `destroy()`: [A store that belongs to one component](/frameworks/react#a-store-that-belongs-to-one-component).",
  },
] as const;
