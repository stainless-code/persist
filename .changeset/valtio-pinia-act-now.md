---
"@stainless-code/persist": patch
---

Valtio and Pinia now tell Persist of a change in the same moment, as the other stores do. A `clearStorage()` right after a change clears it, a `destroy()` right after a change still saves it, and `clearStorage()` in `onFinishHydration` keeps the old entry gone.
