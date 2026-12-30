---
"@stainless-code/persist": patch
---

**If you use `createBroadcastCrossTab` with an encrypted or compressed storage, please update.** The other tabs heard of a removal only after `clearStorage()` or `clearAll()` was over. If the page was left right then, as at a logout, they never heard of it. They kept the data of the user who had logged out, and could save it again.

Now the message is sent before the call is over, with every storage.
