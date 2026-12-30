---
"@stainless-code/persist": patch
"@stainless-code/persist-devtools": patch
---

`require()` and Jest find the packages. They get the same file as `import`. Jest has to compile ES modules in `node_modules`; the README shows the setting, and what helps with Valtio, Preact, Solid and Seroval in CommonJS code.
