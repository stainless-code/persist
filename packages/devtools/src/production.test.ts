import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

const bundle = async (path: string, nodeEnv: string) => {
  const { outputs } = await Bun.build({
    entrypoints: [fileURLToPath(new URL(path, import.meta.url))],
    define: { "process.env.NODE_ENV": JSON.stringify(nodeEnv) },
    external: ["vue", "@angular/core"],
    minify: true,
    target: "browser",
  });
  const texts = await Promise.all(outputs.map((output) => output.text()));
  return texts.join("\n");
};

describe("a production bundle", () => {
  for (const entry of ["./index.ts", "./vue.ts", "./angular.ts"]) {
    it(`has nothing of the panel with ${entry}`, async () => {
      expect(await bundle(entry, "development")).toContain("survive a reload");
      const production = await bundle(entry, "production");
      expect(production).not.toContain("survive a reload");
      expect(production.length).toBeLessThan(1000);
    });
  }

  it("has nothing of the core that looks for the devtools", async () => {
    const core = "../../../src/core/index.ts";
    expect(await bundle(core, "development")).toContain("persist/inspect");
    expect(await bundle(core, "production")).not.toContain("persist/inspect");
  });
});
