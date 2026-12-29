import { describe, expect, it } from "bun:test";

import type { Exception } from "./check-audit";
import { findProblems as check, readReport } from "./check-audit";

const TODAY = "2026-12-29";
const findProblems = (...args: Parameters<typeof check>) =>
  check(...args).problems;
const advisory = (id: string, severity: string) => ({
  url: `https://github.com/advisories/${id}`,
  severity,
  title: "A title",
});
const exception = (changes: Partial<Exception> = {}): Exception => ({
  id: "GHSA-aaaa-aaaa-aaaa",
  package: "tool",
  reason: "Only builds the website.",
  expires: "2027-03-02",
  ...changes,
});
const report = { tool: [advisory("GHSA-aaaa-aaaa-aaaa", "high")] };

describe("findProblems", () => {
  it("lets low and moderate pass, and stops at high, critical and unknown", () => {
    const of = (severity: string) =>
      findProblems({ tool: [advisory("GHSA-x", severity)] }, [], TODAY);
    expect(["info", "low", "moderate"].flatMap(of)).toEqual([]);
    expect(
      ["high", "critical", "new-level"].map((it) => of(it).length),
    ).toEqual([1, 1, 1]);
  });

  it("accepts an exception until its last day", () => {
    expect(findProblems(report, [exception()], TODAY)).toEqual([]);
    expect(
      findProblems(report, [exception({ expires: TODAY })], TODAY),
    ).toEqual([]);
    expect(
      findProblems(report, [exception({ expires: "2026-12-28" })], TODAY),
    ).toHaveLength(1);
  });

  it("stops at an exception for another package, without a reason, or without a real date", () => {
    expect(
      findProblems(report, [exception({ package: "other" })], TODAY).join("\n"),
    ).toContain("tool: high");
    expect(
      findProblems(report, [exception({ reason: " " })], TODAY),
    ).toHaveLength(1);
    expect(
      findProblems(report, [exception({ expires: "never" })], TODAY),
    ).toHaveLength(1);
  });

  it("names an exception that nothing needs, and doesn't stop", () => {
    const { problems, unused } = check({}, [exception()], TODAY);
    expect(problems).toEqual([]);
    expect(unused).toHaveLength(1);
  });
});

describe("readReport", () => {
  it("throws when the audit didn't run, instead of finding nothing", () => {
    expect(() => readReport("")).toThrow();
    expect(() => readReport("[]")).toThrow("no object");
    expect(() => readReport('{"tool":{}}')).toThrow("no list");
    expect(readReport("{}")).toEqual({});
  });
});
