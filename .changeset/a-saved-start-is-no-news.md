---
"@stainless-code/persist": patch
---

pr: #148
author: @mbogdanov
author: @SutuSebastian

With `crossTab`, a change that waits for `throttleMs` stays when another tab only saves what this one knows already, such as the defaults of a part that nobody has changed. Until now, it was replaced by that.
