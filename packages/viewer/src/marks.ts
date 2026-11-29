import type { MarkSet, MarksPatch, ReviewMark } from "@changestack/schema";
import { type DiffLine, type ParsedFile } from "./diff";

/** A short, stable hash (cyrb53); only compared with itself across runs. */
export function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const changed = (l: DiffLine) => l.kind === "add" || l.kind === "del";
const lineKey = (l: DiffLine) => hash(`${l.kind}\0${l.text}`);

/**
 * What a reviewed mark remembers about a file. Line numbers are left out, so a file whose
 * changes only moved up or down keeps its mark. A file with no text lines (binary, rename only)
 * is compared by its whole diff, which names the blobs.
 */
export function markOf(file: ParsedFile): ReviewMark {
  const body = file.lines.length ? file.lines.map((l) => (l.kind === "hunk" ? "@@" : `${l.kind[0]}${l.text}`)).join("\n") : file.raw;
  return { sig: hash(`${file.status}\n${body}`), lines: file.lines.filter(changed).map(lineKey) };
}

/** Added and removed lines that weren't in the diff when the file was marked. */
export function linesSince(file: ParsedFile, mark: ReviewMark): Set<DiffLine> {
  // Counted, so a second copy of an already reviewed line still reads as new.
  const left = new Map<string, number>();
  for (const k of mark.lines) left.set(k, (left.get(k) ?? 0) + 1);
  const out = new Set<DiffLine>();
  for (const l of file.lines.filter(changed)) {
    const k = lineKey(l);
    const n = left.get(k) ?? 0;
    if (n) left.set(k, n - 1);
    else out.add(l);
  }
  return out;
}

/** Files that joined the diff after the head the reviewer last marked something on. */
export function addedSince(marks: MarkSet, head: string, files: string[]): Set<string> {
  const then = marks.seen?.head === head ? marks.before : marks.seen?.files;
  if (!then) return new Set();
  const had = new Set(then);
  return new Set(files.filter((f) => !had.has(f)));
}

async function call(method: "GET" | "PUT", body?: MarksPatch): Promise<MarkSet> {
  const res = await fetch("/api/marks", {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} /api/marks → ${res.status}`);
  return res.json();
}
export const fetchMarks = () => call("GET");
export const putMarks = (patch: MarksPatch) => call("PUT", patch);
