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
    id: "queries",
    name: "Queries",
    state: "idea",
    question: "Can it keep what my app has loaded?",
    text: "The answers from your server, back after a reload. TanStack Query would be the first.",
  },
  {
    id: "try-it",
    name: "Try it",
    state: "idea",
    question: "Can I try it without an install?",
    text: "A page to change the code on, reload, and see what is still there.",
  },
  {
    id: "files",
    name: "Files",
    state: "idea",
    question: "What about really big data?",
    text: "Browsers have a private folder for each site. Persist could write there.",
  },
  {
    id: "servers",
    name: "Servers",
    state: "idea",
    question: "Can it save on Cloudflare?",
    text: "In KV or a Durable Object, with the same options as in the browser.",
  },
];
