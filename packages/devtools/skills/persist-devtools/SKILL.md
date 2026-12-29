---
name: persist-devtools
description: Add the @stainless-code/persist-devtools panel to TanStack Devtools (React, Preact, Solid, Vue, Svelte, Angular, or none) and debug what @stainless-code/persist saves. Use when saved state is missing, stale or changed after a reload, to test a full or blocked storage, or when the user pastes a report from "Copy for your agent".
license: MIT
metadata:
  type: composition
  library: "@stainless-code/persist-devtools"
  library_version: "0.1.0"
sources:
  - stainless-code/persist:packages/devtools/src/index.ts
  - stainless-code/persist:packages/devtools/src/desk.ts
---

# The Persist panel

It answers "Will it survive a reload?" for every store of the page, and it can pretend that the storage is full or blocked. Needs `@stainless-code/persist` 0.7 or newer.

| Framework            | TanStack package                 | Import `persistDevtools` from              |
| -------------------- | -------------------------------- | ------------------------------------------ |
| React, Preact, Solid | `@tanstack/<framework>-devtools` | `@stainless-code/persist-devtools`         |
| none                 | `@tanstack/devtools`             | `@stainless-code/persist-devtools`         |
| Vue                  | `@tanstack/vue-devtools`         | `@stainless-code/persist-devtools/vue`     |
| Svelte 5             | `@tanstack/svelte-devtools`      | `@stainless-code/persist-devtools/svelte`  |
| Angular 21 or newer  | `@tanstack/angular-devtools`     | `@stainless-code/persist-devtools/angular` |

```tsx
import { persistDevtools } from "@stainless-code/persist-devtools";
import { TanStackDevtools } from "@tanstack/react-devtools";

<TanStackDevtools plugins={[persistDevtools()]} />;
```

## Rules

- **Don't register stores.** Every store that Persist looks after shows up by itself, and leaves with `destroy()`.
- **Install both packages as dev dependencies.** If the app renders `<TanStackDevtools>` in production too, a tab without content is left: render it in development only.
- **It works only where `process.env.NODE_ENV` is `"development"`.** Not in tests, not on a server.
- **The pretended storage ends with the switch back to "works"**, and Persist saves what failed meanwhile. A reload ends it too, but what wasn't saved is gone, as in real life.

## Read a report

| It says                        | Look at                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `“x” comes back as text`       | The JSON codec can't keep dates, `Set` or `Map`. Use `codecs/seroval`, or IndexedDB (`backends/idb`).                                                           |
| `Not saved`                    | The storage is full or blocked. Save less with `partialize`, shrink with `retryWrite`, tell people with `getSaveStatus()`.                                      |
| `An old tab`                   | Another tab saved with a higher `version`. This one saves nothing until a reload: use `onOutdated` to ask for it.                                               |
| `Another version`              | `version` was raised without `migrate`. Old data is dropped.                                                                                                    |
| `Another buster`               | It was saved with another `buster`, so the next load drops it.                                                                                                  |
| `Couldn’t be migrated`         | `migrate` threw. The error is in the text and in the last events.                                                                                               |
| `Wasn’t loaded`                | The storage threw while loading. The error is in the last events.                                                                                               |
| `1 value comes back different` | A reload builds something else: `partialize` or `merge` changes it, a default comes back for a value that was removed, or the storage was changed from outside. |
| `Can’t be read`                | The entry isn't what this codec writes: another codec before, or another app with the same key.                                                                 |
| `Not loaded yet`               | `skipHydration` is set, and nobody called `rehydrate()`. Nothing is saved until then.                                                                           |
| `left out by partialize`       | Meant to be: `partialize` doesn't return this value.                                                                                                            |
| `2 stores have this name`      | Normal after a hot reload. Without one, two stores overwrite each other: give each its own `name`, and `destroy()` old ones.                                    |
