import { describe, expect, test } from "bun:test";
import type { FileDiff } from "./git";
import { applyRules, riskyFlags } from "./rules";

describe("applyRules", () => {
  test("a path never makes a file core", () => {
    for (const file of ["packages/auth-contract/src/index.ts", "payments/types.ts", "db/migrations/1.sql"]) {
      expect(applyRules(file, "boilerplate")).toEqual({ tier: "boilerplate" });
    }
  });

  test("config files are at least glue", () => {
    expect(applyRules("config/app.ts", "boilerplate")).toEqual({ tier: "glue", rule: "config" });
  });

  test("test files are tests, whatever they are named after", () => {
    for (const file of ["src/tokens.test.ts", "auth/sessions.test.ts", "tests/billing.ts", "test_login.py", "crypto_test.go"]) {
      expect(applyRules(file, "tests")).toEqual({ tier: "tests" });
      expect(applyRules(file, "core")).toEqual({ tier: "tests", rule: "test" });
    }
  });

  test("snapshots stay generated", () => {
    expect(applyRules("__tests__/__snapshots__/session.snap", "generated")).toEqual({ tier: "generated" });
  });
});

/** A file diff adding `lines` from line 10. */
const added = (file: string, ...lines: string[]): FileDiff => ({
  file,
  status: "modified",
  text: [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -9,0 +10,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n"),
});
const notes = (...files: FileDiff[]) => riskyFlags(files).map((f) => [f.note, f.line]);

describe("riskyFlags", () => {
  test("a path alone flags nothing", () => {
    expect(notes(added("auth/billing.ts", "export * from \"./tokens\";"))).toEqual([]);
  });

  test("flags point at the first matching line", () => {
    const go = added("internal/transfer/service.go", "tx, err := s.db.Begin(ctx)", "q := `", "  UPDATE wallets", "  SET balance = balance - $1`", "// DELETE FROM wallets");
    expect(notes(go)).toEqual([["Writes to the database.", 12], ["Controls a transaction or row lock.", 10]]);
  });

  test("each content rule", () => {
    const cases: [string, string][] = [
      ["await db.query(\"insert into users (id) values ($1)\")", "Writes to the database."],
      ["SELECT * FROM wallets WHERE id = $1 FOR UPDATE", "Controls a transaction or row lock."],
      ["const ok = await bcrypt.compare(pw, hash);", "Calls JWT, password hashing or crypto."],
      ["const url = process.env.DATABASE_URL;", "Reads environment variables."],
      ["execSync(`git log ${ref}`);", "Runs a command."],
      ["<div dangerouslySetInnerHTML={{ __html: body }} />", "Renders raw HTML."],
    ];
    for (const [line, note] of cases) expect(notes(added("src/a.tsx", line))).toEqual([[note, 10]]);
  });

  test("ordinary code, docs and tests are not flagged", () => {
    const quiet = ["const m = re.exec(text);", "const id = crypto.randomUUID();", "label = \"Delete from list\";", "// uses process.env", "await commit(draft);"];
    expect(notes(added("src/a.ts", ...quiet))).toEqual([]);
    expect(notes(added("README.md", "Set process.env.KEY"), added("src/tokens.test.ts", "process.env.KEY"))).toEqual([]);
  });
});
