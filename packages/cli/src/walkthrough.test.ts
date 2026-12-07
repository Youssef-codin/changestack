import { describe, expect, test } from "bun:test";
import type { StepDraft } from "@changestack/schema";
import type { FileDiff } from "./git";
import { checkOverview, checkRefs, hunkRanges, numberDiff } from "./walkthrough";

const file: FileDiff = {
  file: "internal/topups/service.go",
  status: "modified",
  text: [
    "diff --git a/internal/topups/service.go b/internal/topups/service.go",
    "--- a/internal/topups/service.go",
    "+++ b/internal/topups/service.go",
    "@@ -10,3 +10,4 @@ func Create(",
    " a := 1",
    "-b := 2",
    "+b := 3",
    "+c := 4",
    " return a",
    "@@ -40,2 +41,2 @@ func credit(",
    " x := 1",
    "+y := 2",
  ].join("\n"),
};

const step = (refs: StepDraft["refs"], pseudo: StepDraft["refs"] = []): StepDraft => ({
  title: "Crediting",
  kind: "money",
  purpose: "Adds money.",
  refs,
  pseudocode: [{ indent: 0, text: "add it", refs: pseudo }],
  sequence: null,
  states: null,
  example: null,
  schema: null,
});

describe("numberDiff", () => {
  test("numbers added and context lines on the new side, leaves removed lines unnumbered", () => {
    expect(numberDiff(file).split("\n")).toEqual([
      "@@ func Create(",
      "  10   a := 1",
      "     - b := 2",
      "  11 + b := 3",
      "  12 + c := 4",
      "  13   return a",
      "@@ func credit(",
      "  41   x := 1",
      "  42 + y := 2",
    ]);
  });
});

describe("hunkRanges", () => {
  test("gives each hunk's new-side lines", () => {
    expect(hunkRanges(file)).toEqual([
      [10, 13],
      [41, 42],
    ]);
  });
});

describe("checkRefs", () => {
  test("keeps refs inside a hunk and resolves a short path that names one file", () => {
    const { steps, report } = checkRefs([step([{ file: "service.go", start: 11, end: 12 }])], [file]);
    expect(steps[0]!.refs).toEqual([{ file: "internal/topups/service.go", start: 11, end: 12 }]);
    expect(report).toEqual({ total: 1, exact: 1, clamped: 0, dropped: 0, stepsDropped: 0 });
  });

  test("clamps a range that runs past its hunk, drops one between hunks or in an unknown file", () => {
    const { steps, report } = checkRefs(
      [step([{ file: "internal/topups/service.go", start: 12, end: 20 }], [
        { file: "internal/topups/service.go", start: 20, end: 30 },
        { file: "other.go", start: 1, end: 2 },
      ])],
      [file],
    );
    expect(steps[0]!.refs).toEqual([{ file: "internal/topups/service.go", start: 12, end: 13 }]);
    expect(steps[0]!.pseudocode[0]!.refs).toEqual([]);
    expect(report).toMatchObject({ total: 3, exact: 0, clamped: 1, dropped: 2 });
  });

  test("drops a step with nothing left to show, and fills empty step refs from its pseudocode", () => {
    const { steps, report } = checkRefs(
      [step([{ file: "nope.go", start: 1, end: 1 }]), step([], [{ file: "internal/topups/service.go", start: 42, end: 42 }])],
      [file],
    );
    expect(steps).toHaveLength(1);
    expect(steps[0]!.refs).toEqual([{ file: "internal/topups/service.go", start: 42, end: 42 }]);
    expect(report.stepsDropped).toBe(1);
  });

  test("checks the overview's schema refs too, and drops a schema with no tables", () => {
    const table = (refs: StepDraft["refs"]) => ({ name: "topups", change: "added" as const, columns: [], rules: [], refs });
    const { overviewSchema, report } = checkRefs([], [file], { tables: [table([{ file: "service.go", start: 11, end: 11 }]), table([])], relations: [] });
    expect(overviewSchema!.tables.map((t) => t.refs)).toEqual([[{ file: "internal/topups/service.go", start: 11, end: 11 }], []]);
    expect(report).toMatchObject({ total: 1, exact: 1 });
    expect(checkRefs([], [file], { tables: [], relations: [] }).overviewSchema).toBeNull();
    expect(checkRefs([], [file]).overviewSchema).toBeNull();
  });

  test("drops refs to docs, which the model reads but can't cite", () => {
    const readme: FileDiff = { ...file, file: "README.md", text: "@@ -1,0 +1,2 @@\n+# Nexus\n+Who may call the API\n" };
    const { steps, report } = checkRefs([step([{ file: "README.md", start: 1, end: 2 }])], [file, readme]);
    expect(steps).toHaveLength(0);
    expect(report).toMatchObject({ dropped: 1, stepsDropped: 1 });
  });
});

describe("checkOverview", () => {
  test("resolves short paths, drops files outside the diff and connections to unknown pieces", () => {
    const o = checkOverview(
      {
        title: "t",
        takeaway: "k",
        summary: "s",
        before: "b",
        after: "a",
        components: [
          { name: "Top-ups", role: "r", tagline: "", note: "", kind: "code", focus: true, built: true, change: "changed", files: ["service.go", "internal/topups/service.go", "nope.go"] },
          { name: "Stripe", role: "r", tagline: "", note: "", kind: "external", focus: false, built: true, change: "unchanged", files: [] },
        ],
        connections: [
          { from: "Top-ups", to: "Stripe", label: "creates payment", critical: true },
          { from: "Top-ups", to: "Ledger", label: "writes", critical: false },
        ],
        concepts: [],
        schema: null,
      },
      [file],
    );
    expect(o.components[0]!.files).toEqual(["internal/topups/service.go"]);
    expect(o.connections.map((c) => c.to)).toEqual(["Stripe"]);
  });
});
