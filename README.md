# @stainless-code/persist

**Any store, any storage, one middleware — no flash.**

Hydration-aware persistence for any reactive store — no hydrate flash, no SSR mismatch. Store-agnostic via a structural `PersistableSource` (TanStack Store, zustand, jotai, valtio, mobx, pinia, redux, or a hand-rolled atom); three composable seams (backend × codec × source) so you swap storage, serialization, or framework without rewriting. A first-class hydration signal gates UI on async backends; opt-in cross-tab sync, versioned migrations, encrypted/compressed backends, and retry-on-quota. Framework adapters for React, Preact, Solid, Angular, Vue, Lit, Alpine, and Svelte.

[![bundle size](https://deno.bundlejs.com/?q=@stainless-code/persist&badge=detailed)](https://bundlejs.com/?q=@stainless-code/persist)

**Docs:** [https://stainless-code.com/persist](https://stainless-code.com/persist)

## Install

```bash
bun add @stainless-code/persist
```

## Quick start

```ts
import { Store } from "@tanstack/store";
import { createSerovalStorage } from "@stainless-code/persist/codecs/seroval";
import { persistStore } from "@stainless-code/persist/sources/tanstack-store";
import { toHydrationSignal } from "@stainless-code/persist";
import { useHydrated } from "@stainless-code/persist/frameworks/react";

const store = new Store({ theme: "light" });
const persist = persistStore(store, {
  name: "app:prefs:v1",
  storage: createSerovalStorage(() => localStorage),
});
export const prefsHydration = toHydrationSignal(persist);

// in a component:
const { hydrated } = useHydrated(prefsHydration);
```

## Troubleshooting

**Jest: "Must use import to load ES Module", "Cannot use import statement outside a module" or "Unexpected token 'export'".** Persist is made of ES modules, and Jest has to compile them. Without React Native, it needs a `babel.config.js` with `@babel/preset-env`, and these two lines:

```js
// jest.config.js
module.exports = {
  transform: { "\\.[mc]?[jt]sx?$": "babel-jest" },
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm|\\.bun|@stainless-code)/)",
  ],
};
```

Angular and Svelte need more than these lines: Angular itself is made of ES modules, and Svelte has a compiler. Use the Jest setup of your framework, and let it compile `@stainless-code` too.

With React Native, it is this. With pnpm or Bun's isolated folders, install `babel-jest` too.

```js
// jest.config.js
module.exports = {
  preset: "@react-native/jest-preset", // up to React Native 0.84: "react-native"
  transform: { "\\.mjs$": "babel-jest" },
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm|\\.bun|(jest-)?react-native|@react-native(-community)?|@stainless-code)/)",
  ],
};
```

**Errors with Valtio, Preact, Solid or Seroval in CommonJS code.** These libraries have one copy for `require()` and another one for `import`, and Persist uses the one for `import`. Load the same one:

| What you see                                                                           | What helps                                                                          |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Valtio: `Please use proxy object`, `Cannot read properties of undefined (reading '2')` | `await import("valtio")`                                                            |
| Preact: `Cannot read properties of undefined (reading '__H')`                          | `await import("preact")`, the same for `preact/hooks` and `preact-render-to-string` |
| Seroval, with `createReference`: `Seroval Error (step: 1)`                             | `await import("seroval")`                                                           |
| Solid: no error, but the placeholder never goes away                                   | `await import("solid-js")`, the same for `solid-js/web`                             |

`await` needs an `async` function around it. If TypeScript or Babel turn `import()` into `require()` as well, nothing changes. Keep it with `"module": "nodenext"` in `tsconfig.json`, or with `exclude: ["transform-dynamic-import"]` for Babel's `preset-env`.

## Documentation

|                                                                              |                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------- |
| [Getting started](https://stainless-code.com/persist/guides/getting-started) | Install, peers, quick start                     |
| [Guides](https://stainless-code.com/persist/guides)                          | Hydration, IndexedDB + React, migrations, FAQ   |
| [Recipes](https://stainless-code.com/persist/recipes)                        | Encrypt, options, wrapping stores, cross-tab    |
| [Concepts](https://stainless-code.com/persist/concepts)                      | Three seams, storage/codec choice, entry points |
| [Devtools](https://stainless-code.com/persist/guides/inspect)                | A panel for TanStack Devtools: what is saved    |
| [Reference](https://stainless-code.com/persist/reference/api)                | Generated API (TypeDoc)                         |
| [Changelog](https://stainless-code.com/persist/changelog)                    | GitHub Releases                                 |
