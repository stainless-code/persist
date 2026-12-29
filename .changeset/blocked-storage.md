---
"@stainless-code/persist": patch
---

An app no longer crashes at startup when the browser blocks `localStorage` or `sessionStorage`, for example because the user blocks all site data. The store now works without saving, and `onError` gets the reason, as on a server.
