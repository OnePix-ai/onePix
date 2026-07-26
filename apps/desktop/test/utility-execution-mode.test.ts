import { describe, expect, it } from "vitest";

import {
  parseUtilityExecutionMode,
  readUtilityFixtureCapabilitySetting,
} from "../src/utility-execution-mode.js";

describe("Utility execution mode", () => {
  it.each([
    ["development", "development"],
    ["packaged", "packaged"],
  ] as const)("parses the explicit %s marker", (value, expected) => {
    expect(parseUtilityExecutionMode(value)).toBe(expected);
  });

  it.each([undefined, "", "production", "1", true])(
    "rejects an invalid execution marker: %j",
    (value) => {
      expect(() => parseUtilityExecutionMode(value)).toThrow(
        "Utility execution mode is invalid",
      );
    },
  );

  it("ignores fixture enablement in packaged execution", () => {
    expect(readUtilityFixtureCapabilitySetting("packaged", "1")).toBe(false);
  });

  it("allows only explicit fixture enablement in development", () => {
    expect(readUtilityFixtureCapabilitySetting("development", "1")).toBe(true);
    expect(readUtilityFixtureCapabilitySetting("development", undefined))
      .toBe(false);
    expect(() =>
      readUtilityFixtureCapabilitySetting("development", "true")
    ).toThrow("Utility fixture capability setting is invalid");
  });
});
