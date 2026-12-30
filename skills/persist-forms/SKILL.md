---
name: persist-forms
description: Keep half-written forms with @stainless-code/persist (persistForm) for React Hook Form and TanStack Form. Use when a form should survive a reload or a closed tab, for autosaved drafts, "unsaved changes", or to replace a hand-written localStorage effect around a form.
license: MIT
metadata:
  type: composition
  library: "@stainless-code/persist"
  library_version: "0.8.1"
sources:
  - stainless-code/persist:docs/architecture.md
  - stainless-code/persist:src/adapters/sources/react-hook-form.ts
  - stainless-code/persist:src/adapters/sources/tanstack-form.ts
---

# Form drafts

`persistForm` saves a form while it differs from its default values, and forgets it once it was sent or reset. The form library stays the owner of the values.

| Form library                                 | Import                                            |
| -------------------------------------------- | ------------------------------------------------- |
| React Hook Form 7.61 or newer                | `@stainless-code/persist/sources/react-hook-form` |
| TanStack Form 1 or newer, with any framework | `@stainless-code/persist/sources/tanstack-form`   |

## Minimal wiring

```tsx
import { persistForm } from "@stainless-code/persist/sources/react-hook-form";

const form = useForm({ defaultValues: { name: "", letter: "", password: "" } });

useEffect(
  () =>
    persistForm(form, { name: "application", fields: ["name", "letter"] })
      .destroy,
  [form],
);
```

The storage is `localStorage` unless you pass `storage`.

## Rules

- **`fields` is required.** Name only what may be stored on the device. Never a password, a card number, a token or a file.
- **Don't clear the draft after sending.** That happens by itself when the submit function succeeds. When the request fails, the function has to throw or reject, or the draft is lost.
- **"Start over" is `form.reset()`.** It deletes the draft too. With an async storage, offer it only once the draft is in (`draft.onFinishHydration(() => setIsLoaded(true))` in the effect): a reset before that lets the saved text come in after it.
- **One draft for each record:** put the id into `name` and into the dependencies of the effect, and give the form component `key={record.id}`.
- **Every field needs a default value**, also a `<select>`.
- **The record is the default values of the form**, not something set with `setValue`. A draft is what differs from them.
- **Saving outside the submit function** (autosave): afterwards `form.reset(form.getValues())`. If the server changed the text and you reset to its answer, also call `draft.clearStorage()`.
- `partialize`, `merge`, `skipPersist` and `crossTab` aren't options here. The draft decides them. The rest is the same as for every store: `storage`, `throttleMs`, `maxAge`, `version`, `migrate`, `onError`.

## Common mistakes

- TanStack Form in React without any `<form.Field>` on the page: nothing is saved until there is one.
- A `catch` in the submit function that swallows the error: the form counts as sent, and the draft is deleted.
- A `Date` in the draft with the default storage: it comes back as text. Use a storage from `codecs/seroval`, or IndexedDB.
- `watch()` with an effect that writes to `localStorage` next to `persistForm`: remove it.
- The same `name` for two forms on one page: they overwrite each other.
