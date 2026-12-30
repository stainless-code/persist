---
name: persist-secure-store
description: Persist small secrets with Expo SecureStore via @stainless-code/persist/backends/secure-store. ~2KB/key — use partialize; async → useHydrated.
license: MIT
metadata:
  type: composition
  library: "@stainless-code/persist"
  library_version: "0.9.0"
  framework: "expo-secure-store"
requires:
  - persist
sources:
  - stainless-code/persist:src/adapters/backends/secure-store.ts
---

# SecureStore backend

For **tokens / small secrets**, not full app state (~**2KB/key**). Async → gate UI. In a name, `:` counts as `_` (`auth:token` → `auth_token`), so don't use two names that differ only in that. With any other character (`@`, a space, `é`), a name has a key of its own, so names of users don't collide.

## Install

```bash
bun add @stainless-code/persist expo-secure-store zustand
```

Peers: `expo-secure-store` `>=12.0.0`; example uses `zustand` (any `./sources/*` adapter works).

## Minimal wiring

```ts
import { create } from "zustand";
import { createSecureStoreStorage } from "@stainless-code/persist/backends/secure-store";
import { persistStore } from "@stainless-code/persist/sources/zustand";

type Auth = { token: string };
const useAuth = create<Auth>(() => ({ token: "" }));
const storage = createSecureStoreStorage<Pick<Auth, "token">>()!;
persistStore(useAuth, {
  name: "auth:token:v1",
  storage,
  partialize: ({ token }) => ({ token }),
});
```

## Common mistakes

- **Storing large documents** — wrong backend.
- **Skipping `partialize`.**
- **Assuming colon keys are stored literally.**
- **Updating from 0.8.0 or older with another character than letters, digits, `_`, `.`, `-` and `:` in `name`** (`auth:jo@x.com`) — it starts empty once, since the old entry could be another name's.

## API surface

- `createSecureStoreStorage()` · `secureStoreStateStorage()`

See also: `persist-mmkv`; `persist-encrypted`.
