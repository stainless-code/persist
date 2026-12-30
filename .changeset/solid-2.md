---
"@stainless-code/persist": patch
---

`useHydrated` works in Solid 2. Before, the page stayed empty there, with `[REACTIVITY_HALTED]` in the console, because Solid 2 changed a function that Persist used. The same code now runs in Solid 1, from 1.6 on, and in Solid 2, and you have nothing to change.
