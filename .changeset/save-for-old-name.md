---
"@stainless-code/persist": patch
---

`setOptions({ name })` leaves a save that still waits or retries to the old name. Before, it was saved under the new one, and the old one never got it. The same goes for the result of `migrate`, and for an entry that is deleted because of `maxAge` or `buster`. The state stays as it is, so that a guest who logs in keeps the cart.
