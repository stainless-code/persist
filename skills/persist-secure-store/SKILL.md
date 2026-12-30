---
name: persist-secure-store
description: Persist small secrets with Expo SecureStore via @stainless-code/persist/backends/secure-store. ~2KB/key — use partialize; async → useHydrated.
license: MIT
metadata:
  type: composition
  library: "@stainless-code/persist"
  library_version: "0.8.0"
  framework: "expo-secure-store"
requires:
  - persist
sources:
  - stainless-code/persist:src/adapters/backends/secure-store.ts
---

# SecureStore backend

For **tokens / small secrets**, not full app state (~**2KB/key**). Async → gate UI. Letters, digits, `.` and `-` of a name stay in the key; each other character becomes its code (`auth:token` → `auth_.3a_token`), so names never share an entry.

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
const storage = createSecureStoreStorage<string>()!;
persistStore(useAuth, {
  name: "auth:token:v1",
  storage,
  partialize: (s) => s.token,
});
```

## Common mistakes

- **Storing large documents** — wrong backend.
- **Skipping `partialize`.**
- **Assuming colon keys are stored literally.**
- **Updating from 0.8.0 or older with a `_` or another sign in the name** (`auth_token`, `auth:jo@x.com`) — the old entry isn't read, since it could be another name's. Names with only `:` between the parts (`auth:token:v1`) are.

## API surface

- `createSecureStoreStorage()` · `secureStoreStateStorage()`

See also: `persist-mmkv`; `persist-encrypted`.
