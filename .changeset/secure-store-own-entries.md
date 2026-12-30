---
"@stainless-code/persist": patch
---

**If you use Secure Store with the name of a user in `name`, please update.** Two names could share one entry, so one person could load the token of another on the same phone. Every sign that Secure Store doesn't allow became `_`: `auth:王伟` and `auth:李娜` were both `auth___`, and `jo+work@x` was the same as `jo_work@x`. Now each name has an entry of its own.

What your users have saved:

| `name`                                                                            | After the update                                                    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Letters, digits, `.`, `-` and `_`, such as `auth_token` or `user-42`              | Nothing changes                                                     |
| Letters, digits, `.` and `-`, with `:` between the parts, such as `auth:token:v1` | The old entry is found, and moves with the next save                |
| Any other one, such as `auth:jo@x.com`, `auth_jo+work` or `app:user_prefs`        | **Starts empty once**, since nobody can tell whose the old entry is |

If you know that an old entry belongs to a name of the last kind, bring it over before you attach the store:

```ts
import * as SecureStore from "expo-secure-store";
import { secureStoreStateStorage } from "@stainless-code/persist/backends/secure-store";

const name = "app:user_prefs";
const oldKey = "app_user_prefs";

const storage = secureStoreStateStorage();
const old = await SecureStore.getItemAsync(oldKey);
if (old && !(await storage.getItem(name))) await storage.setItem(name, old);
await SecureStore.deleteItemAsync(oldKey);
```

The old key is the name with `_` in place of each sign other than letters, digits, `_`, `.` and `-`. Don't do this for a name with a user in it.
