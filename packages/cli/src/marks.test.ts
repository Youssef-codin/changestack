import { expect, test } from "bun:test";
import { parseDiff } from "../../viewer/src/diff";
import { addedSince, linesSince, markOf } from "../../viewer/src/marks";
import { applyMarks } from "./marks";

const diff = (hunk: string) => parseDiff(`diff --git a/a.ts b/a.ts\nindex 1..2 100644\n--- a/a.ts\n+++ b/a.ts\n${hunk}\n`)[0]!;
const before = diff("@@ -1,2 +1,3 @@\n const a = 1;\n+const b = 2;\n const c = 3;");

test("a mark holds when the change only moved", () => {
  const moved = diff("@@ -10,2 +12,3 @@\n const a = 1;\n+const b = 2;\n const c = 3;");
  expect(markOf(moved).sig).toBe(markOf(before).sig);
});

test("a changed file loses its mark and names the new lines", () => {
  const after = diff("@@ -1,2 +1,4 @@\n const a = 1;\n+const b = 2;\n+const b = 2;\n const c = 3;");
  expect(markOf(after).sig).not.toBe(markOf(before).sig);
  expect([...linesSince(after, markOf(before))].map((l) => l.newNo)).toEqual([3]);
});

test("files added by a push stay new after marking on the new head", () => {
  const empty = { version: 1 as const, files: {}, seen: null, before: null };
  const first = applyMarks(empty, { set: {}, unset: [], seen: { head: "h1", files: ["a"] } });
  expect([...addedSince(first, "h1", ["a"])]).toEqual([]);
  expect([...addedSince(first, "h2", ["a", "b"])]).toEqual(["b"]);
  const second = applyMarks(first, { set: {}, unset: [], seen: { head: "h2", files: ["a", "b"] } });
  expect([...addedSince(second, "h2", ["a", "b"])]).toEqual(["b"]);
});
