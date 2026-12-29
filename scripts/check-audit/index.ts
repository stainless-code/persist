#!/usr/bin/env bun
/**
 * Fails on a high or critical advisory that has no exception in
 * `.github/audit-exceptions.json`. An exception needs a reason and an end date, and is
 * only for tools: the package installs nothing for its users, and this keeps it so.
 */
import { spawnSync } from "node:child_process";

import exceptions from "../../.github/audit-exceptions.json";
import manifest from "../../package.json";
import { findProblems, readReport } from "./check-audit";

const { status, stdout, stderr } = spawnSync("bun", ["audit", "--json"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
if (status !== 0 && status !== 1)
  throw new Error(`\`bun audit\` failed (${status}): ${stderr}`);

const { problems, unused } = findProblems(
  readReport(stdout),
  exceptions,
  new Date().toISOString().slice(0, 10),
);
if (Object.keys(manifest).includes("dependencies"))
  problems.push(
    "package.json has dependencies now. This check can't tell them from tools: teach it first",
  );

for (const line of unused) console.log(`::warning::${line}`);
for (const problem of problems) console.error(`::error::${problem}`);
if (problems.length > 0) process.exit(1);
console.log(
  `No high or critical advisory without an exception. Exceptions: ${exceptions.length}`,
);
