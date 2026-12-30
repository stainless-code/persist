---
name: solid-persist
description: Gate Solid UI on Persist hydration with useHydrated (Accessor). Use when avoiding flash of default state on async backends; read hydrated() in reactive scopes.
license: MIT
metadata:
  type: framework
  library: "@stainless-code/persist"
  library_version: "0.9.1"
  framework: "solid"
requires:
  - persist
sources:
  - stainless-code/persist:src/adapters/frameworks/solid.ts
---

# Solid hydration gate

`@stainless-code/persist/frameworks/solid` returns an `Accessor<boolean>` — call `hydrated()` inside tracking scopes (JSX, `createMemo`, `createEffect`, …). In Solid 2, `createEffect` takes two functions: read `hydrated()` in the first.

## Install

```bash
bun add @stainless-code/persist solid-js
```

Peer: `solid-js` `>=1.6.0`. The same code runs in Solid 1 (from 1.6) and Solid 2.

## Minimal wiring

```tsx
import { Show } from "solid-js";
import { useHydrated } from "@stainless-code/persist/frameworks/solid";

const hydrated = useHydrated(prefsHydration); // in a component, or another place with an owner
// <Show when={hydrated()} fallback={<Skeleton />}>…</Show>
```

## Contracts

Null/undefined signal → hydrated `true`. In a component, also `true` on the server, and in the browser while Solid takes over a page from there; then the real value.

## Common mistakes

- **Using `hydrated` as a boolean** — it's an accessor; call it.
- **Reading outside a reactive scope** — won't update.
- **Null signal ≠ loading** → hydrated true.

## API surface

- `useHydrated(signal) → Accessor<boolean>`
