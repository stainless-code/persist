---
"@stainless-code/persist": minor
---

Change the user without a reload of the page:

```ts
await saved.switchTo("app:prefs:42");
```

It behaves like a reload. First it saves what still waits, for the last user. Then the state goes back to the one that your app started with, and what is saved for the next user is loaded. Nothing of the last user is left, also not in fields that `partialize` leaves out. Nothing is saved until the next user changes something.

It works with all stores, with `persistForm`, and without a storage. A source of your own whose `setState` keeps fields that are missing in the new state needs one more function, `replaceState`.
