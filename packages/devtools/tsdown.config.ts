import { defineConfig } from "tsdown";

// `index` is for the shells that take a function: React, Preact, Solid, and no
// framework. Preact, which draws the panel, is bundled: no app has to install it.
export default defineConfig({
  entry: {
    angular: "src/angular.ts",
    index: "src/index.ts",
    svelte: "src/svelte.ts",
    vue: "src/vue.ts",
  },
  format: "esm",
  dts: true,
  deps: { neverBundle: ["@angular/core", "svelte", "vue", /\.svelte$/] },
  copy: ["src/PersistPanel.svelte"],
  minify: "dce-only",
  clean: true,
});
