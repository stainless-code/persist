import { defineConfig } from "vitest/config";

const SEROVAL_PLUGINS = "\0seroval-plugins";
const HERE = new URL(import.meta.url).pathname;
const FROM_A_SERVER = "tests-dom/from-a-server.test.ts";

// Framework-matrix tests that bun:test can't run — the React `useHydrated`
// reactivity path needs a DOM + a client renderer (`useSyncExternalStore`
// rerender + cleanup). Scoped to `tests-dom/**` so `bun test ./src` (the
// bun:test unit suite) and vitest NEVER both pick up the same files: bun:test
// is invoked as `bun test ./src` and never scans this top-level directory.
export default defineConfig({
  resolve: {
    alias: {
      "@stainless-code/persist": new URL("src/core/index.ts", import.meta.url)
        .pathname,
    },
  },
  test: {
    environment: "jsdom",
    projects: [
      {
        extends: true,
        test: {
          name: "dom",
          include: [
            "tests-dom/**/*.test.{ts,tsx}",
            "packages/*/tests-dom/**/*.test.{ts,tsx}",
          ],
          exclude: [FROM_A_SERVER],
        },
      },
      {
        // Here, the frameworks run in both places, so the test says which build it takes.
        extends: true,
        resolve: { conditions: ["browser", "development"] },
        ssr: { resolve: { conditions: ["browser", "development"] } },
        plugins: [
          {
            // `solid-js` is Solid 1 here, and `@solidjs/web` is for Solid 2. It also wants
            // a newer `seroval` than the one that is pinned, but no test sends data along.
            name: "solid-2",
            enforce: "pre",
            resolveId(id, importer) {
              if (!importer?.includes("/@solidjs/web/")) return;
              if (id === "seroval-plugins/web") return SEROVAL_PLUGINS;
              if (!/^solid-js(\/|$)/.test(id)) return;
              return this.resolve(id.replace("solid-js", "solid-js-2"), HERE);
            },
            load(id) {
              if (id !== SEROVAL_PLUGINS) return;
              return ["AbortSignal", "CustomEvent", "DOMException", "Event"]
                .concat(["FormData", "Headers", "ReadableStream", "Request"])
                .concat(["Response", "URLSearchParams", "URL"])
                .map((name) => `export const ${name}Plugin = undefined;`)
                .join("\n");
            },
          },
        ],
        test: {
          name: "from a server",
          include: [FROM_A_SERVER],
          server: { deps: { inline: [/svelte/, /esm-env/, /solid/] } },
        },
      },
    ],
    globals: false,
    // RTL auto-cleanup needs the test framework's afterEach; with globals off
    // we call cleanup() explicitly in the suite, so skip the auto setup.
    clearMocks: true,
    restoreMocks: true,
  },
});
