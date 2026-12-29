/** The one list of pages: the header, the sidebar, and the previous and next links read it. */
export const header = [
  { label: "Docs", path: "/", href: "/guides/getting-started" },
  { label: "Compare", path: "/concepts/comparison" },
  { label: "Changelog", path: "/changelog" },
];

export const sidebar = [
  {
    label: "Start",
    items: [
      "/guides/getting-started",
      "/guides/hydration",
      "/guides/migrating",
    ],
  },
  {
    label: "Stores and storage",
    items: [
      "/recipes/wrapping-stores",
      "/concepts/choosing-storage",
      "/concepts/choosing-codec",
      "/guides/idb-react",
      "/recipes/react-native",
      "/recipes/node-fs",
    ],
  },
  {
    label: "Guides",
    items: [
      "/recipes/options",
      "/recipes/crosstab",
      "/recipes/standard-schema",
      "/recipes/composition",
      "/guides/faq",
    ],
  },
  {
    label: "How it works",
    items: ["/concepts/three-seams", "/concepts/lifecycle"],
  },
  {
    label: "Reference",
    items: [
      "/concepts/entry-points",
      "/adapters/framework-adapter",
      "/reference/api",
    ],
  },
];
