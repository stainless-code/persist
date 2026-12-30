---
"@stainless-code/persist": patch
---

**If you use Secure Store with the name of a user in `name`, please update.** Two names could share one entry, so one person could load the token of another on the same phone. Every sign that Secure Store doesn't allow became `_`: `auth:王伟` and `auth:李娜` were both `auth___`, and `jo+work@x` was the same as `jo_work@x`. Now each name has an entry of its own.

**Who starts empty once:** names with a sign other than letters, digits, `_`, `.`, `-` and `:`, such as `auth:jo@x.com`. Nobody can tell whose the old entry is. All others keep what they have, such as `auth_token`, `auth:token:v1` and `app:user_prefs`. The only exception is a name that looks like one of the new keys, such as `auth_.3a_token`.

If you know that such an old entry belongs to one name only, bring it over before you attach the store:

```ts
import * as SecureStore from "expo-secure-store";
import { secureStoreStateStorage } from "@stainless-code/persist/backends/secure-store";

const name = "app/prefs";
const oldKey = "app_prefs"; // with `_` in place of each sign that isn't allowed

const storage = secureStoreStateStorage();
const old = await SecureStore.getItemAsync(oldKey);
if (old && !(await storage.getItem(name))) await storage.setItem(name, old);
await SecureStore.deleteItemAsync(oldKey);
```

Don't do this for a name with a user in it.
