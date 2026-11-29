import { describe, expect, test } from "bun:test";
import { applyRules } from "./rules";

describe("applyRules", () => {
  test("sensitive names raise source files", () => {
    expect(applyRules("src/auth/tokens.ts", "glue")).toEqual({ tier: "core", rule: "auth" });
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
