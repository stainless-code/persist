/**
 * The rings on /roadmap, from left to right. They are in the order of their state: what
 * works, what is being made, and ideas at the end of the axle.
 */
export type State = "today" | "made" | "idea";

export interface Part {
  id: string;
  /** On the ring, and in its holes: eight letters at most. */
  name: string;
  state: State;
  question: string;
  text: string;
  /** A page of the docs, for what works today. */
  page?: string;
  /** The pull request, while it is being made. */
  work?: number;
}

export const STATES: Record<
  State,
  { label: string; group: string; link: string }
> = {
  today: { label: "Works today", group: "Works today", link: "Read how" },
  made: { label: "Being made", group: "Being made", link: "Follow the work" },
  idea: { label: "An idea", group: "Ideas", link: "Ask for it on GitHub" },
};

export const parts: Part[] = [
  {
    id: "stores",
    name: "Stores",
    state: "today",
    question: "Does it work with my store?",
    text: "With Zustand, Redux, Pinia, Jotai, Valtio, MobX and TanStack Store. Or with your own, if it can tell when it changed.",
    page: "/stores",
  },
  {
    id: "browser",
    name: "Browser",
    state: "today",
    question: "Where does it save?",
    text: "In localStorage for small things, or in IndexedDB for a lot of data.",
    page: "/storage",
  },
  {
    id: "phones",
    name: "Phones",
    state: "today",
    question: "Does it work in my mobile app?",
    text: "In React Native, with MMKV, AsyncStorage or SecureStore.",
    page: "/storage/react-native",
  },
  {
    id: "tabs",
    name: "Tabs",
    state: "today",
    question: "What if two tabs are open?",
    text: "Change something in one tab, and the others can follow.",
    page: "/guides/several-tabs",
  },
  {
    id: "versions",
    name: "Versions",
    state: "today",
    question: "What if my state looks different tomorrow?",
    text: "You say how the old shape becomes the new one. What people saved stays theirs.",
    page: "/guides/change-the-shape",
  },
  {
    id: "save-now",
    name: "Save now",
    state: "today",
    question: "Is it saved yet?",
    text: "Save at once before someone leaves the page, and know when it is done. Good for a small “Saved” next to a field.",
    page: "/guides/save-less-often",
  },
  {
    id: "drafts",
    name: "Drafts",
    state: "today",
    question: "What if someone closes a half-written form?",
    text: "The text is there when they come back, and gone once it was sent. With React Hook Form and TanStack Form.",
    page: "/guides/drafts",
  },
  {
    id: "inspect",
    name: "Inspect",
    state: "today",
    question: "What is saved right now?",
    text: "A panel for TanStack Devtools shows what a reload would bring back. And it lets you try what your app does when the storage is full.",
    page: "/guides/inspect",
  },
  {
    id: "old-tabs",
    name: "Old tabs",
    state: "today",
    question: "What if an old tab is still open?",
    text: "It can’t overwrite what a newer version of your app has saved. It stops, and you can ask for a reload.",
    page: "/guides/change-the-shape",
  },
  {
    id: "wake-up",
    name: "Wake up",
    state: "today",
    question: "What if the browser lost its IndexedDB?",
    text: "After a long sleep, a browser can close the connection without a word. Persist opens it again and goes on saving.",
    page: "/storage/indexeddb",
  },
  {
    id: "next-user",
    name: "Users",
    state: "today",
    question: "What if someone else logs in?",
    text: "They start with their own state, and never with what the last one left. A guide shows how, also with two tabs and a guest's cart.",
    page: "/guides/several-users",
  },
];
