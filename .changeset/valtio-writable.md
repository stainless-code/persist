---
"@stainless-code/persist": patch
---

Valtio: after a load, parts of the state that weren't saved could stay as they were when your app changed them. They can be changed now, and whoever holds a part of the proxy keeps it.
