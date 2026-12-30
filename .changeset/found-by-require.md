---
"@stainless-code/persist": patch
"@stainless-code/persist-devtools": patch
---

`require()` and Jest find the packages. They get the same file as `import`, so there is only one copy of the core. Jest has to compile ES modules in `node_modules`; the README shows the setting, and what to watch for with Valtio, Preact and Solid.
