---
"@stainless-code/persist": patch
---

`setOptions({ name })` leaves a save that still waits or retries to the old name. Before, it was saved under the new one, and the old one never got it. A load that is still on its way ends with the options it began with, so the `migrate` or `maxAge` of the next name can't change or delete the old entry. And `clearStorage()` clears the name it was called for, also when a listener sets another one. The state stays as it is, so that a guest who logs in keeps the cart.
