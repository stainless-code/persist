---
"@stainless-code/persist": patch
---

**If you use Secure Store with the name of a user in `name`, please update.** One person could load the token of another on the same phone, because every sign that Secure Store doesn't allow became `_`: `auth:王伟` and `auth:李娜` were both `auth___`, and `jo+work@x` was the same as `jo_work@x`. Now such names have an entry of their own.

They start empty once, so these people log in again. That is every name with a sign other than letters, digits, `_`, `.`, `-` and `:`. All others keep what they have, such as `auth_token` and `auth:token:v1`.
