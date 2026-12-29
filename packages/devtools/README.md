# @stainless-code/persist-devtools

**Will it survive a reload?** A panel for [TanStack Devtools](https://tanstack.com/devtools) that shows what [Persist](https://stainless-code.com/persist) saves right now, and what your app does when the storage is full or blocked.

```bash
npm install -D @stainless-code/persist-devtools @tanstack/react-devtools
```

```tsx
import { persistDevtools } from "@stainless-code/persist-devtools";
import { TanStackDevtools } from "@tanstack/react-devtools";

<TanStackDevtools plugins={[persistDevtools()]} />;
```

Your stores show up by themselves. It needs `@stainless-code/persist` 0.7 or newer.

| Framework                                    | Import                                     |
| -------------------------------------------- | ------------------------------------------ |
| React, Preact, Solid, or without a framework | `@stainless-code/persist-devtools`         |
| Vue                                          | `@stainless-code/persist-devtools/vue`     |
| Svelte                                       | `@stainless-code/persist-devtools/svelte`  |
| Angular                                      | `@stainless-code/persist-devtools/angular` |

It works in development only. A production bundle has nothing of the panel.

**Docs:** [See what is saved](https://stainless-code.com/persist/guides/inspect)
