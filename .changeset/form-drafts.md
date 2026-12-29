---
"@stainless-code/persist": minor
---

Keep half-written forms, with React Hook Form and TanStack Form.

- **`persistForm(form, { name, fields })`** saves a form while it differs from its default values. After a reload or a closed tab, the text is there again.
- **A draft ends by itself**, when the form was sent or reset. It stays when sending fails.
- **You name the fields.** A password is never saved because somebody forgot about it.

The imports are `sources/react-hook-form` (7.61 or newer) and `sources/tanstack-form`.
