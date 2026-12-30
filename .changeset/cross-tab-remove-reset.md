---
"@stainless-code/persist": patch
---

The reset that `onCrossTabRemove` makes no longer removes or saves anything by itself. With `skipPersist` and the recipe from [the several-tabs guide](https://stainless-code.com/persist/guides/several-tabs#when-another-tab-clears-it), new filters that another tab set at the same moment stay.
