export type LineKind = "add" | "del" | "ctx" | "hunk";

export interface DiffLine {
  kind: LineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
  /** Hunk headers only: unchanged lines of the new file skipped before this hunk (not in the diff). */
  hidden?: number;
  /** Hunk headers only: the enclosing declaration git names after the `@@`, shortened (`run()`). */
  context?: string;
}

/**
 * The declaration git names after a hunk's `@@`, as just its name: `func (app *application) run(…`
 * → `run()`, `export class Store {` → `Store`. Undefined when it isn't one: outside code, git
 * names whatever line came before (`tmp/`, a sentence of a changelog), which only adds noise.
 */
function shortContext(raw: string): string | undefined {
  const t = raw.trim();
  if (/^(import|from|use|using|#include)\b/.test(t)) return undefined;
  const decl = t.match(/\b(?:class|struct|interface|type|enum|impl|trait|namespace|object)\s+([A-Za-z_$][\w$]*)/);
  if (decl) return decl[1];
  // The first name before a `(` that isn't a keyword: Go's `func (recv) name(` has two.
  for (const m of t.matchAll(/([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g)) {
    if (!/^(func|function|def|fn|if|for|while|switch|catch|return|async|import|require|await|new)$/.test(m[1]!)) return `${m[1]}()`;
  }
  return t.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/)?.[1];
}

export interface ParsedFile {
  file: string;
  status: "added" | "deleted" | "modified" | "renamed";
  lines: DiffLine[];
  additions: number;
  deletions: number;
  /** This file's part of the diff, as GitHub sent it. */
  raw: string;
}

/** Minimal unified-diff parser: enough for `git diff` output. */
export function parseDiff(diff: string): ParsedFile[] {
  const chunks = diff.split(/^(?=diff --git )/m).filter((c) => c.startsWith("diff --git "));
  return chunks.map((chunk) => {
    const plus = chunk.match(/^\+\+\+ (?:b\/)?(.+)$/m)?.[1];
    const minus = chunk.match(/^--- (?:a\/)?(.+)$/m)?.[1];
    const header = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    const file = plus && plus !== "/dev/null" ? plus : (minus ?? header?.[2] ?? "unknown");
    const status: ParsedFile["status"] =
      minus === "/dev/null" ? "added"
      : plus === "/dev/null" ? "deleted"
      : /^rename from /m.test(chunk) ? "renamed"
      : "modified";

    const lines: DiffLine[] = [];
    let oldNo = 0;
    let newNo = 0;
    let additions = 0;
    let deletions = 0;
    let inHunk = false;

    for (const raw of chunk.split("\n")) {
      const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      if (hunk) {
        const start = Number(hunk[2]);
        // Lines before the first hunk, or between this one and the last, that the diff leaves out.
        const hidden = Math.max(0, start - (inHunk ? newNo : 1));
        oldNo = Number(hunk[1]);
        newNo = start;
        inHunk = true;
        lines.push({ kind: "hunk", oldNo: null, newNo: null, text: raw, hidden, context: shortContext(hunk[3] ?? "") });
        continue;
      }
      if (!inHunk || raw.startsWith("\\")) continue;
      const body = raw.slice(1);
      if (raw.startsWith("+")) {
        lines.push({ kind: "add", oldNo: null, newNo: newNo++, text: body });
        additions++;
      } else if (raw.startsWith("-")) {
        lines.push({ kind: "del", oldNo: oldNo++, newNo: null, text: body });
        deletions++;
      } else if (raw.startsWith(" ")) {
        lines.push({ kind: "ctx", oldNo: oldNo++, newNo: newNo++, text: body });
      }
    }
    return { file, status, lines, additions, deletions, raw: chunk };
  });
}
