---
"@stainless-code/persist": patch
---

**On a server, `useHydrated` now says `true` in Vue, Svelte, Solid, Angular and Lit**, as it does in React. Before, it was `false` there if the store had a storage that answers later or `skipHydration`, and the server rendered your placeholder instead of the page.

In Vue, Solid, Angular and Lit, the first render in the browser now says the same as the server, and the real value comes right after it. Before, Vue warned of a difference, Solid didn't show the placeholder, and Angular kept the page next to the placeholder while a request was running. An app without a server waits from the start, as before.

A test of yours that runs without a DOM (such as Vitest with `environment: "node"`) and expects `false` at first gets `true` now in Svelte and Lit, because it looks like a server.

Preact stays as it is, since it gives a hook no way to do this. [The page about Preact](https://stainless-code.com/persist/frameworks/preact#with-a-server) says what that means for a page from a server.
