import { describe, expect, it } from "vitest";
import { assertTestDatabase } from "./test-db.js";

describe("assertTestDatabase", () => {
  it("allows a database whose name ends in _test", () => {
    expect(() => assertTestDatabase("postgres://u:p@127.0.0.1:5432/pickynotes_test")).not.toThrow();
  });

  it("refuses a production database", () => {
    expect(() => assertTestDatabase("postgresql://u:p@127.0.0.1:5434/claude_ops")).toThrow(/claude_ops.*_test/);
  });

  it("refuses a URL without a database name", () => {
    expect(() => assertTestDatabase("postgres://u:p@127.0.0.1:5432")).toThrow(/_test/);
  });

  it("refuses a name that only contains _test", () => {
    expect(() => assertTestDatabase("postgres://127.0.0.1/my_test_prod")).toThrow(/my_test_prod/);
  });

  it("refuses an unparsable URL", () => {
    expect(() => assertTestDatabase("not a url")).toThrow(/gültige/);
  });
});
