import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type MarksPatch, MarkSet } from "@changestack/schema";
import { marksPath } from "./paths";

const empty = (): MarkSet => ({ version: 1, files: {}, seen: null, before: null });

export function loadMarks(root: string, pr: number): MarkSet {
  const path = marksPath(root, pr);
  if (!existsSync(path)) return empty();
  try {
    return MarkSet.safeParse(JSON.parse(readFileSync(path, "utf8"))).data ?? empty();
  } catch {
    return empty();
  }
}

/**
 * Apply one change to the marks. `head` and `files` are what the reviewer was looking at; the
 * list from the head before it is kept, so files a push added can still be told apart.
 */
export function applyMarks(set: MarkSet, patch: MarksPatch): MarkSet {
  const files = { ...set.files, ...patch.set };
  for (const f of patch.unset) delete files[f];
  const moved = set.seen !== null && set.seen.head !== patch.seen.head;
  return { version: 1, files, seen: patch.seen, before: moved ? set.seen!.files : set.before };
}

export function saveMarks(root: string, pr: number, patch: MarksPatch): MarkSet {
  const next = applyMarks(loadMarks(root, pr), patch);
  const path = marksPath(root, pr);
  // Write then rename so a crash never leaves a half-written file.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next));
  renameSync(tmp, path);
  return next;
}
