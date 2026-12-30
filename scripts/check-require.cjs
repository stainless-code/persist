// `require()` finds every entry of both packages, and gets the same file as `import`, so
// that Node loads one copy of the core for both. Run `bun run build` first. CI runs it
// in the oldest Node that the packages support.
const { createRequire } = require("node:module");
const { posix, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

// Plain Node can't load these with `import` either: native modules, and a Svelte file.
const NEEDS_MORE_THAN_NODE = new Set([
  "@stainless-code/persist/backends/async-storage",
  "@stainless-code/persist/backends/mmkv",
  "@stainless-code/persist/backends/secure-store",
  "@stainless-code/persist-devtools/svelte",
]);

async function main() {
  console.log(`Node ${process.version}`);
  for (const directory of [".", "packages/devtools"]) {
    const manifest = resolve(directory, "package.json");
    const { name, exports: entries } = require(manifest);
    // From inside a package, its own name leads through its `exports`.
    const requireFrom = createRequire(manifest);
    for (const [entry, target] of Object.entries(entries)) {
      if (entry === "./package.json") continue;
      const id = posix.join(name, entry);
      // The first condition that fits counts, so TypeScript must meet `types` first.
      const conditions = Object.keys(target);
      if (
        conditions.indexOf("types") > conditions.indexOf("import") ||
        conditions.at(-1) !== "default"
      )
        throw new Error(`${id}: wrong order, ${conditions.join(", ")}`);
      const file = requireFrom.resolve(id);
      if (file !== resolve(directory, target.import))
        throw new Error(`require("${id}") leads to ${file}`);
      if (NEEDS_MORE_THAN_NODE.has(id)) continue;
      const required = requireFrom(id);
      const imported = await import(pathToFileURL(file).href);
      for (const key of Object.keys(imported))
        if (required[key] !== imported[key])
          throw new Error(`${id}: two copies of ${key}`);
      console.log(`ok ${id} (${Object.keys(imported).length} names)`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
