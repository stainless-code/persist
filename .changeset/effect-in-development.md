---
"@stainless-code/persist": patch
"@stainless-code/persist-devtools": patch
---

Attaching Persist inside an effect no longer hangs the app during development. In a Vue `watchEffect` or a MobX `autorun`, the effect ran again with each change of the store, and with Pinia it never ended.
