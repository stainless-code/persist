import { defineConfig } from "blume";
import { orama } from "blume/search";
import { filesystem, githubReleases } from "blume/sources";

import { CURATED_POPULAR } from "./components/curated-popular";
import { header, sidebar } from "./navigation";

const title = "Persist";
const description =
  "Save Zustand, Redux, Pinia, Jotai or any other store to localStorage, IndexedDB or React Native storage. Your UI knows when the saved state is back. Free, MIT.";
const site = "https://stainless-code.com";
const owner = "stainless-code";
const repo = "persist";
const repository = `https://github.com/${owner}/${repo}`;

export default defineConfig({
  title,
  description,

  logo: { image: "/logo.svg", text: title },

  github: { owner, repo, branch: "main", dir: "apps/docs" },

  lastModified: "git",

  // Lists of pages that the sidebar replaces.
  redirects: [
    { from: "/guides", to: "/guides/getting-started", status: 301 },
    { from: "/recipes", to: "/recipes/options", status: 301 },
    { from: "/concepts", to: "/concepts/three-seams", status: 301 },
    { from: "/adapters", to: "/concepts/entry-points", status: 301 },
    { from: "/reference", to: "/reference/api", status: 301 },
  ],

  variables: {
    pkg: "@stainless-code/persist",
  },

  content: {
    sources: [
      filesystem({ root: "content" }),
      githubReleases({ prefix: "changelog", owner, repo, limit: 100 }),
    ],
  },

  changelog: {
    description:
      "Every Persist release, newest first: what is new, and what to look at before you update.",
  },

  navigation: {
    tabs: header,
    sidebar: { display: "flat", items: sidebar },
  },

  // The full list of colors is in theme.css.
  theme: {
    accent: { light: "#7d5400", dark: "#f2ba1c" },
    background: { light: "#ededea", dark: "#111110" },
    radius: "md",
    mode: "system",
    fonts: {
      display: { name: "Inter Tight", weights: ["400..900"] },
      body: { name: "Inter Tight", weights: ["400..900"] },
      mono: "jetbrains-mono",
    },
  },
  search: {
    provider: orama(),
    // Cmd+K empty-state + shared with 404 via CURATED_POPULAR.
    popular: CURATED_POPULAR.map(({ route, label }) => ({
      href: route,
      label,
    })),
  },

  markdown: {
    externalLinks: true,
    code: {
      icons: true,
      theme: {
        light: "github-light-high-contrast",
        dark: "github-dark-default",
      },
    },
  },

  toc: { minHeadingLevel: 2, maxHeadingLevel: 3 },

  export: { epub: true, pdf: true },

  agents: {
    llmsTxt: true,
    agentReadability: true,
  },

  seo: {
    og: {
      enabled: true,
      fonts: [
        { name: "Inter Tight", weight: [400, 600] },
        { name: "JetBrains Mono", weight: 400 },
      ],
      palette: {
        accent: "#eba900",
        background: "#0b0b0a",
        border: "#333331",
        foreground: "#ededea",
        muted: "#a3a39e",
      },
      titles: { "/404": "Page not found" },
    },
    rss: { enabled: true, types: ["changelog"] },
    sitemap: true,
    robots: true,
    structuredData: true,
    software: {
      license: "https://opensource.org/license/mit",
      price: 0,
      sameAs: [
        repository,
        "https://www.npmjs.com/package/@stainless-code/persist",
      ],
    },
  },

  deployment: {
    site,
    base: "/persist",
  },
});
