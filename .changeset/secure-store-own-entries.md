---
"@stainless-code/persist": patch
---

**If you use Secure Store with the name of a user in `name`, please update.** Two names could share one entry, so one person could load the token of another on the same phone. Every sign that Secure Store doesn't allow became `_`: `auth:王伟` and `auth:李娜` were both `auth___`, and `jo+work@x` was the same as `jo_work@x`. Now each name has an entry of its own.

What your users have saved:

| `name`                                                            | After the update                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| Letters, digits, `.` and `-`, such as `token` or `user-42`        | Nothing changes                                                     |
| The same with `:`, such as `auth:token:v1`                        | The old entry is found, and moves with the next save                |
| With `_` or another sign, such as `auth_token` or `auth:jo@x.com` | **Starts empty once**, since nobody can tell whose the old entry is |

If you know that an old entry belongs to a name of the last kind, bring it over before you attach the store:

```ts
import * as SecureStore from "expo-secure-store";
import { secureStoreStateStorage } from "@stainless-code/persist/backends/secure-store";

const storage = secureStoreStateStorage();
const old = await SecureStore.getItemAsync("auth_token");
if (old && !(await storage.getItem("auth_token"))) {
  await storage.setItem("auth_token", old);
}
await SecureStore.deleteItemAsync("auth_token");
```

The old key is the name with `_` in place of each sign other than letters, digits, `_`, `.` and `-`. Don't do this for a name with a user in it.
