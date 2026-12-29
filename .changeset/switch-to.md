---
"@stainless-code/persist": minor
---

The next user, without a reload of the page: `await saved.switchTo(name, reset)`, for every store and for `persistForm`.

It saves what still waits for the last user, empties the store with your `reset`, and loads what is saved under the new name. Nothing of one user gets into the state or the entry of another, also with a slow storage, and when somebody types in between. `reset` is required, since only your app knows what an empty store looks like.

[Several users on one device](https://stainless-code.com/persist/guides/several-users#the-next-user)
