import { describe, expect, it } from "vitest";

import { compareValue } from "../support/semantic-comparator.js";

describe("compareValue", () => {
  it("ignores mapping order", () => {
    expect(compareValue("", { first: 1, second: 2 }, { second: 2, first: 1 })).toEqual([]);
  });

  it("preserves list order", () => {
    const differences = compareValue(
      "",
      { trace: [{ name: "first" }, { name: "second" }] },
      { trace: [{ name: "second" }, { name: "first" }] },
    );

    expect(differences[0]).toEqual({
      candidate: "second",
      pointer: "/trace/0/name",
      reason: "values differ",
      reference: "first",
    });
  });

  it("escapes JSON Pointer path segments", () => {
    const differences = compareValue("", { "a/b~c": 1 }, { "a/b~c": 2 });

    expect(differences).toEqual([
      {
        candidate: 2,
        pointer: "/a~1b~0c",
        reason: "values differ",
        reference: 1,
      },
    ]);
  });

  it("reports missing and unexpected keys without an allowlist", () => {
    expect(compareValue("", { expected: true }, { unexpected: true })).toEqual([
      {
        candidate: null,
        pointer: "/expected",
        reason: "missing key",
        reference: true,
      },
      {
        candidate: true,
        pointer: "/unexpected",
        reason: "unexpected key",
        reference: null,
      },
    ]);
  });

  it("does not tolerate numeric differences or treat booleans as numbers", () => {
    expect(compareValue("", { duration: 1 }, { duration: 1.000_001 })).toEqual([
      {
        candidate: 1.000_001,
        pointer: "/duration",
        reason: "values differ",
        reference: 1,
      },
    ]);
    expect(compareValue("", { duration: true }, { duration: 1 })).toEqual([
      {
        candidate: 1,
        pointer: "/duration",
        reason: "types differ",
        reference: true,
      },
    ]);
  });

  it("fails closed for non-JSON values", () => {
    expect(() => compareValue("", undefined as never, null)).toThrow(
      "reference must be JSON-compatible",
    );
    expect(() => compareValue("", Number.NaN, 0)).toThrow(
      "reference must be JSON-compatible",
    );
  });
});
