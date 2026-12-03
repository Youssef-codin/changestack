import { describe, expect, test } from "bun:test";
import { type ClimateIssue, introducedKeys, toComments } from "./fallow";

const audit = {
  complexity: {
    findings: [
      { path: "src/a.ts", line: 10, name: "big", introduced: true },
      { path: "src/a.ts", line: 40, name: "old", introduced: false },
    ],
  },
  duplication: {
    clone_groups: [
      { fingerprint: "dup:new1", introduced: true, instances: [{ file: "src/a.ts", start_line: 60 }, { file: "src/b.ts", start_line: 5 }] },
      { fingerprint: "dup:old1", introduced: false, instances: [{ file: "src/a.ts", start_line: 80 }] },
    ],
  },
  dead_code: { unused_files: [{ path: "src/gone.ts", introduced: true }] },
};

const issue = (path: string, begin: number, end: number, check: string, description: string, fingerprint: string): ClimateIssue => ({
  check_name: `fallow/${check}`,
  description,
  severity: "minor",
  fingerprint,
  location: { path, lines: { begin, end } },
});

describe("introducedKeys", () => {
  test("collects introduced locations, clone instances and clone fingerprints", () => {
    const k = introducedKeys(audit);
    expect([...k.at].sort()).toEqual(["src/a.ts:10", "src/a.ts:60", "src/b.ts:5", "src/gone.ts"]);
    expect(k.clones).toEqual(["dup:new1"]);
  });
});

describe("toComments", () => {
  const issues = [
    issue("src/a.ts", 10, 10, "high-crap-score", "'big' has CRAP score 42", "c1"),
    issue("src/a.ts", 40, 40, "high-crap-score", "'old' has CRAP score 99", "c2"),
    { ...issue("src/a.ts", 60, 70, "code-duplication", "Code clone dup:new1 (11 lines, 2 instances)", "d1"), other_locations: [{ path: "src/b.ts", lines: { begin: 5, end: 15 } }] },
    issue("src/a.ts", 80, 90, "code-duplication", "Code clone dup:old1 (11 lines, 2 instances)", "d2"),
    issue("src/b.ts", 5, 15, "code-duplication", "Code clone dup:new1 (11 lines, 2 instances)", "d3"),
    issue("src/gone.ts", 1, 1, "unused-file", "File is not reachable", "u1"),
  ];

  test("keeps only what the PR introduced, on files in its diff", () => {
    const out = toComments(issues, audit, new Set(["src/a.ts", "src/gone.ts"]), "2026-01-01T00:00:00Z");
    expect(out.map((c) => c.id)).toEqual(["fc1", "fd1", "fu1"]);
  });

  test("maps a range to line and startLine, and lists the clone's other places", () => {
    const [, clone] = toComments(issues, audit, new Set(["src/a.ts"]));
    expect(clone).toMatchObject({ source: "fallow", file: "src/a.ts", side: "new", line: 70, startLine: 60, severity: "Minor", tags: ["code-duplication"], url: null });
    expect(clone!.body).toContain("`src/b.ts:5-15`");
    expect(clone!.title).toBe("Duplicated code (11 lines, 2 instances)");
  });
});
