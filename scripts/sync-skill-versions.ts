#!/usr/bin/env bun
// Stamp `library_version` in every skills/**/SKILL.md frontmatter to the
// current version of the package it ships with. Wired into the `version` script so the changesets
// "Version packages" PR carries the skill bump alongside the package bump —
// keeps `intent stale` quiet without a manual review PR per release.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FIELD = /^( *library_version:\s*")([^"]*)(")/m;

function* walkSkillFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const nested = join(dir, entry.name);
    const skill = join(nested, "SKILL.md");
    if (existsSync(skill)) yield skill;
    yield* walkSkillFiles(nested);
  }
}

for (const home of [".", "packages/devtools"]) {
  const manifest = readFileSync(join(home, "package.json"), "utf8");
  const { version } = JSON.parse(manifest) as { version: string };
  let touched = 0;
  for (const file of walkSkillFiles(join(home, "skills"))) {
    const before = readFileSync(file, "utf8");
    const after = before.replace(FIELD, `$1${version}$3`);
    if (after !== before) {
      writeFileSync(file, after);
      touched++;
    }
  }
  console.log(`sync-skill-versions: ${touched} skill(s) → ${home} ${version}`);
}
