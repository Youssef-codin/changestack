import type { Flag, Tier } from "@changestack/schema";
import { TIER_ORDER } from "@changestack/schema";
import type { FileDiff } from "./git";

/**
 * Deterministic overrides: anything matching is at least `minTier`, no matter
 * what the model said. The model can promote, never demote past these.
 * Test files are the exception: they skip these and are always `tests`.
 * No rule makes a file core: that's where the business logic is, which a path
 * can't show (`auth/index.ts` may only re-export).
 */
export interface Rule {
  name: string;
  pattern: RegExp;
  minTier: Tier;
}

/** Test files by name: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.go`, or anything under a tests dir. */
export const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$/i;

export const DEFAULT_RULES: Rule[] = [
  { name: "config", pattern: /(\.env|config\/|settings\.|dockerfile|\.github\/workflows\/|wrangler\.toml)/i, minTier: "glue" },
];

const rank = (t: Tier) => TIER_ORDER.indexOf(t);

/** Returns the tier after applying rules, plus the rule that fired (if any). */
export function applyRules(file: string, tier: Tier, rules = DEFAULT_RULES): { tier: Tier; rule?: string } {
  // A test is named after what it covers, so `tokens.test.ts` is not auth code.
  // Docs and generated files (snapshots) in a tests dir keep their lower tier.
  if (TEST_FILE.test(file)) {
    return rank(tier) < rank("tests") ? { tier: "tests", rule: "test" } : { tier };
  }
  let best: { tier: Tier; rule?: string } = { tier };
  for (const r of rules) {
    if (r.pattern.test(file) && rank(r.minTier) < rank(best.tier)) best = { tier: r.minTier, rule: r.name };
  }
  return best;
}

/** What an added line does that makes it `risky`. Read from the line, never from the file's path. */
const CONTENT_RULES: { note: string; pattern: RegExp }[] = [
  {
    note: "Writes to the database.",
    // Upper case may break across lines; lower case needs more of the statement, so prose doesn't match.
    pattern: /\b(INSERT INTO|DELETE FROM|UPDATE [\w."]+ SET|(CREATE|ALTER|DROP|TRUNCATE) TABLE)\b|\bUPDATE [\w."]+\s*$|\b([Ii]nsert into [\w."]+ ?(\(|values|select)|[Uu]pdate [\w."]+ set [\w."]+ ?=|[Dd]elete from [\w."]+ where)\b/,
  },
  {
    note: "Controls a transaction or row lock.",
    pattern: /\b(BEGIN|COMMIT|ROLLBACK)(?=\s*(;|["'`]|TRANSACTION\b))|\bFOR UPDATE\b|\.(Begin|BeginTx|Commit|Rollback)\(|\$transaction\(|\.transaction\(/,
  },
  {
    note: "Calls JWT, password hashing or crypto.",
    pattern: /\b(jwt|bcrypt|argon2)\.\w+\(|\bcrypto\.(?!randomUUID\b)(subtle\.)?\w+\(|\bcreate(Hash|Hmac|Cipheriv|Decipheriv)\(|\bhmac\.New\(/,
  },
  { note: "Reads environment variables.", pattern: /\bprocess\.env\b|\bos\.(Getenv|LookupEnv)\(|\bos\.(environ|getenv)\b/ },
  // A bare `exec(`: `regex.exec(…)` isn't a command.
  { note: "Runs a command.", pattern: /(?<![.\w])exec(File)?(Sync)?\(|\b(child_process|cp)\.exec|\bexec\.Command(Context)?\(/ },
  { note: "Renders raw HTML.", pattern: /\bdangerouslySetInnerHTML\b/ },
];

/** Content rules read code only: a README that mentions `process.env` does nothing. */
const CODE_FILE = /\.([cm]?[jt]sx?|go|py|rb|php|rs|java|kt|cs|swift|sql|vue|svelte)$/i;
const COMMENT_LINE = /^(\/\/|\/\*|\*|#|--)/;

/** Added lines of one file's diff, with their new-file line numbers. */
function addedLines(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let n = 0;
  let inHunk = false;
  for (const raw of text.split("\n")) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      n = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("-") || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) out.push({ line: n, text: raw.slice(1).trim() });
    n++;
  }
  return out;
}

/**
 * The `risky` flags code can raise by itself: one per content rule a file's added lines
 * match, on the first such line. Test files get none.
 */
export function riskyFlags(files: FileDiff[]): Flag[] {
  const out: Flag[] = [];
  for (const { file, text } of files) {
    if (TEST_FILE.test(file) || !CODE_FILE.test(file)) continue;
    const added = addedLines(text).filter((l) => !COMMENT_LINE.test(l.text));
    for (const { note, pattern } of CONTENT_RULES) {
      const hit = added.find((l) => pattern.test(l.text));
      if (hit) out.push({ file, symbol: null, kind: "risky", note, line: hit.line });
    }
  }
  return out;
}
