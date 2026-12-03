/**
 * fallow's findings on a PR, for the Context margin beside CodeRabbit's comments. Runs only
 * when the repo uses fallow (a config file, or fallow in package.json) and its binary is
 * installed. `fallow audit` needs the PR's code on disk, so it runs in a worktree of the PR's
 * head under `.git/changestack/`, never in the user's checkout. Only findings the PR
 * introduces are kept: inherited ones are fallow's business, not this review's.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CodeRabbitComment } from "@changestack/schema";
import { ensurePrCommits, type PullRequest } from "./gh";
import { gitStateDir } from "./paths";

const CONFIGS = [".fallowrc.json", ".fallowrc.jsonc", "fallow.toml", ".fallow.toml"];
/** A big repo's first run builds fallow's cache; past this, the review goes on without it. */
const TIMEOUT_MS = 90_000;

/** The repo's fallow binary, or null when the repo doesn't use fallow or it isn't installed. */
export function fallowBin(root: string): string | null {
  const pkg = join(root, "package.json");
  const uses =
    CONFIGS.some((c) => existsSync(join(root, c))) ||
    (existsSync(pkg) && /"fallow"\s*:/.test(readFileSync(pkg, "utf8")));
  if (!uses) return null;
  const local = join(root, "node_modules", ".bin", "fallow");
  return existsSync(local) ? local : Bun.which("fallow");
}

/** One entry of `fallow report --format codeclimate`. */
export interface ClimateIssue {
  check_name: string;
  description: string;
  categories?: string[];
  severity?: string;
  fingerprint: string;
  location: { path: string; lines?: { begin: number; end?: number } };
  other_locations?: { path: string; lines?: { begin: number; end?: number } }[];
}

/**
 * What the audit says the PR introduced: `path:line` and bare `path` keys for findings marked
 * `introduced: true` (each instance of a clone group too), and clone fingerprints (`dup:…`),
 * which CodeClimate quotes in the issue's description. Walks the whole report, so the dozens
 * of dead-code categories need no list of their own.
 */
export function introducedKeys(audit: unknown): { at: Set<string>; clones: string[] } {
  const at = new Set<string>();
  const clones: string[] = [];
  const add = (o: Record<string, unknown>) => {
    const path = o.path ?? o.file;
    const line = o.line ?? o.start_line;
    if (typeof path !== "string") return;
    at.add(typeof line === "number" ? `${path}:${line}` : path);
  };
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (o.introduced === true) {
      add(o);
      if (Array.isArray(o.instances)) for (const i of o.instances) if (i && typeof i === "object") add(i as Record<string, unknown>);
      if (typeof o.fingerprint === "string" && o.fingerprint.startsWith("dup:")) clones.push(o.fingerprint);
    }
    for (const x of Object.values(o)) walk(x);
  };
  walk(audit);
  return { at, clones };
}

/** What a rule means and what to do, for the common ones; fallow's description says the rest. */
const HINTS: Record<string, string> = {
  "high-crap-score": "CRAP grows with branches and shrinks with test coverage: split the branches or test the risky path.",
  "high-complexity": "Too many branches to follow in one read: split it up.",
  "code-duplication": "Extract the repeated block, or share the logic it repeats.",
  "unused-export": "Nothing imports this: remove the export, or the code.",
  "unused-file": "Nothing reaches this file from an entry point.",
};

/** CodeClimate's description, readable: clone fingerprints (`dup:c77b…-r4`) mean nothing to a reviewer. */
const titleOf = (d: string) => d.replace(/^Code clone dup:\S+ /, "Duplicated code ");

const span = (l?: { begin: number; end?: number }) => (!l ? "" : l.end && l.end > l.begin ? `:${l.begin}-${l.end}` : `:${l.begin}`);

/** CodeClimate issues → margin comments: the ones the PR introduced, on files in its diff. */
export function toComments(issues: ClimateIssue[], audit: unknown, files: Set<string>, at = new Date().toISOString()): CodeRabbitComment[] {
  const intro = introducedKeys(audit);
  const introduced = (i: ClimateIssue) => {
    const p = i.location.path;
    const b = i.location.lines?.begin;
    return intro.at.has(p) || (b !== undefined && intro.at.has(`${p}:${b}`)) || intro.clones.some((c) => i.description.includes(c));
  };
  const seen = new Set<string>();
  const out: CodeRabbitComment[] = [];
  for (const i of issues) {
    if (!files.has(i.location.path) || !introduced(i)) continue;
    const id = `f${i.fingerprint}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const l = i.location.lines;
    const line = l ? Math.max(l.begin, l.end ?? l.begin) : null;
    const rule = i.check_name.replace(/^fallow\//, "");
    const others = (i.other_locations ?? []).map((o) => `- \`${o.path}${span(o.lines)}\``);
    out.push({
      id,
      source: "fallow",
      file: i.location.path,
      side: "new",
      line,
      startLine: l && line !== null && l.begin < line ? l.begin : null,
      severity: i.severity ? i.severity[0]!.toUpperCase() + i.severity.slice(1) : null,
      tags: [rule],
      title: titleOf(i.description),
      body: [HINTS[rule], others.length ? `Also at:\n\n${others.join("\n")}` : ""].filter(Boolean).join("\n\n"),
      url: null,
      createdAt: at,
      resolved: false,
      outdated: false,
      replies: 0,
    });
  }
  return out.sort((a, b) => a.file!.localeCompare(b.file!) || (a.line ?? 0) - (b.line ?? 0));
}

function git(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const res = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { ok: res.exitCode === 0, stdout: res.stdout.toString().trim(), stderr: res.stderr.toString().trim() };
}

/** The shared worktree, moved to `head`. Made on first use; remade if git lost track of it. */
function worktreeAt(root: string, head: string): string {
  const dir = gitStateDir(root, "worktree");
  if (existsSync(join(dir, ".git")) && git(dir, ["checkout", "--quiet", "--detach", "--force", head]).ok) {
    git(dir, ["clean", "-fdq"]);
    return dir;
  }
  rmSync(dir, { recursive: true, force: true });
  git(root, ["worktree", "prune"]);
  const add = git(root, ["worktree", "add", "--quiet", "--detach", "--force", dir, head]);
  if (!add.ok) throw new Error(`git worktree add failed: ${add.stderr}`);
  return dir;
}

async function run(cmd: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
  const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one at a time: the PR head's worktree is shared. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * fallow's findings that `pr` introduces on `files`, cached by head and base. Empty when the
 * repo doesn't use fallow. Throws when fallow is there but fails, so the caller can say so.
 */
export function fallowFindings(root: string, pr: PullRequest, files: string[]): Promise<CodeRabbitComment[]> {
  const bin = fallowBin(root);
  if (!bin) return Promise.resolve([]);
  const cache = join(gitStateDir(root, "fallow"), `pr-${pr.number}-${pr.headRefOid.slice(0, 12)}-${pr.baseRefOid.slice(0, 12)}.json`);
  if (existsSync(cache)) {
    try {
      return Promise.resolve(JSON.parse(readFileSync(cache, "utf8")) as CodeRabbitComment[]);
    } catch {
      // Unreadable: run again.
    }
  }
  const job = queue.then(async () => {
    const err = ensurePrCommits(root, pr);
    if (err) throw new Error(err);
    const base = git(root, ["merge-base", pr.baseRefOid, pr.headRefOid]);
    if (!base.ok) throw new Error(`git merge-base failed: ${base.stderr}`);
    const dir = worktreeAt(root, pr.headRefOid);
    const audit = await run([bin, "audit", "--base", base.stdout, "--format", "json", "--quiet"], dir);
    // Exit 1 is a failing verdict, which still reports.
    if (audit.code > 1 || !audit.stdout.trim().startsWith("{")) {
      throw new Error(`fallow audit exited ${audit.code}: ${audit.stderr.split("\n").filter(Boolean).at(-1) ?? "no output"}`);
    }
    const saved = join(gitStateDir(root, "fallow"), "audit.json");
    writeFileSync(saved, audit.stdout);
    const climate = await run([bin, "report", "--from", saved, "--format", "codeclimate", "--quiet"], dir);
    if (climate.code !== 0) throw new Error(`fallow report exited ${climate.code}: ${climate.stderr.trim() || "no output"}`);
    const comments = toComments(JSON.parse(climate.stdout) as ClimateIssue[], JSON.parse(audit.stdout), new Set(files));
    writeFileSync(cache, JSON.stringify(comments));
    return comments;
  });
  queue = job.catch(() => {});
  return job;
}
