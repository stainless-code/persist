/**
 * The one list of pages: the header, the sidebar, and the previous and next links read it.
 * It follows what a reader chooses: a store, a storage and a framework.
 */
export const header = [
  { label: "Docs", path: "/", href: "/start/introduction" },
  { label: "Compare", path: "/compare" },
  { label: "Roadmap", path: "/roadmap" },
  { label: "Changelog", path: "/changelog" },
];

export const sidebar = [
  {
    label: "Start",
    items: ["/start/introduction", "/start/quickstart", "/start/move", "/help"],
  },
  {
    label: "Your store",
    items: [
      "/stores",
      "/stores/zustand",
      "/stores/redux",
      "/stores/pinia",
      "/stores/jotai",
      "/stores/valtio",
      "/stores/mobx",
      "/stores/tanstack-store",
      "/stores/your-own",
    ],
  },
  {
    label: "Where it is saved",
    items: [
      "/storage",
      "/storage/localstorage",
      "/storage/indexeddb",
      "/storage/react-native",
      "/storage/files",
      "/storage/your-own",
    ],
  },
  {
    label: "Your framework",
    items: [
      "/frameworks",
      "/frameworks/react",
      "/frameworks/vue",
      "/frameworks/svelte",
      "/frameworks/solid",
      "/frameworks/angular",
      "/frameworks/preact",
      "/frameworks/lit",
      "/frameworks/alpine",
      "/frameworks/your-own",
    ],
  },
  {
    label: "Guides",
    items: [
      "/guides/save-a-part",
      "/guides/two-storages",
      "/guides/drafts",
      "/guides/inspect",
      "/guides/change-the-shape",
      "/guides/check-saved-data",
      "/guides/old-data",
      "/guides/several-tabs",
      "/guides/several-users",
      "/guides/theme-without-flash",
      "/guides/server",
      "/guides/set-map-date",
      "/guides/encrypt",
      "/guides/save-less-often",
      "/guides/full-storage",
    ],
  },
  {
    label: "How it works",
    items: [
      "/concepts/how-it-fits",
      "/concepts/load-and-save",
      "/concepts/principles",
    ],
  },
  {
    label: "Reference",
    items: ["/reference/options", "/reference/imports", "/reference/api"],
  },
];
