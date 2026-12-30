---
"@stainless-code/persist": patch
---

The default `merge` spreads only when both the saved state and the current state are plain objects. A saved list, number or text comes back as it was saved, instead of an object with numbered keys or `{}`. A `partialize` that returns something else than an object works the same way.
