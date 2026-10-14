import { describe, expect, it } from "vitest";

import {
  parseUtilityExecutionMode,
  readUtilityAgentFixtureSetting,
  readUtilityBatchFixtureSetting,
  readUtilityFixtureCapabilitySetting,
  readUtilityProviderTaskFixtureSetting,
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

  it("parses Batch fixtures only behind every unpackaged E2E guard", () => {
    expect(readUtilityBatchFixtureSetting(
      "development",
      "1",
      true,
      "1",
      "1",
    )).toEqual({ failureIndex: 1, slowSecondBatch: true });
    expect(readUtilityBatchFixtureSetting(
      "development",
      "1",
      true,
      undefined,
      undefined,
    )).toBeUndefined();
    for (const candidate of [
      ["packaged", "1", true, "invalid", "invalid"],
      ["development", undefined, true, "invalid", "invalid"],
      ["development", "1", false, "invalid", "invalid"],
    ] as const) {
      expect(readUtilityBatchFixtureSetting(
        candidate[0],
        candidate[1],
        candidate[2],
        candidate[3],
        candidate[4],
      )).toBeUndefined();
    }
  });

  it("enables Agent fixtures only behind explicit unpackaged E2E guards", () => {
    expect(readUtilityAgentFixtureSetting("development", "1", "1")).toBe(true);
    expect(readUtilityAgentFixtureSetting("development", "1", undefined)).toBe(false);
    for (const candidate of [
      ["packaged", "1", "1"],
      ["development", undefined, "1"],
    ] as const) {
      expect(readUtilityAgentFixtureSetting(
        candidate[0],
        candidate[1],
        candidate[2],
      )).toBe(false);
    }
    expect(() => readUtilityAgentFixtureSetting("development", "1", "true"))
      .toThrow("Utility Agent fixture setting is invalid");
  });

  it("enables provider-task fixtures only behind every unpackaged E2E guard", () => {
    expect(readUtilityProviderTaskFixtureSetting(
      "development",
      "1",
      true,
      "1",
    )).toBe(true);
    for (const candidate of [
      ["packaged", "1", true, "1"],
      ["development", undefined, true, "1"],
      ["development", "1", false, "1"],
      ["development", "1", true, undefined],
    ] as const) {
      expect(readUtilityProviderTaskFixtureSetting(
        candidate[0],
        candidate[1],
        candidate[2],
        candidate[3],
      )).toBe(false);
    }
    expect(() => readUtilityProviderTaskFixtureSetting(
      "development",
      "1",
      true,
      "true",
    )).toThrow("Utility provider-task fixture setting is invalid");
  });

  it("rejects malformed active Batch fixture values", () => {
    for (const failureIndex of ["-1", "01", "1.5", "100", "secret"]) {
      expect(() => readUtilityBatchFixtureSetting(
        "development",
        "1",
        true,
        failureIndex,
        undefined,
      )).toThrow("Utility Batch fixture setting is invalid");
    }
    expect(() => readUtilityBatchFixtureSetting(
      "development",
      "1",
      true,
      "1",
      "true",
    )).toThrow("Utility Batch fixture setting is invalid");
  });
});

it("keeps controlled external capabilities separate from local tasks and persistence failures", async () => {
  const { readUtilityFailureFixtureSetting } = await import("../src/utility-execution-mode.js");
  expect(readUtilityFailureFixtureSetting("development", "1", true, undefined)).toBe(false);
  expect(readUtilityFailureFixtureSetting("development", "1", true, "1")).toBe(true);
  for (const [mode, e2e, external] of [["packaged", "1", true], ["development", undefined, true], ["development", "1", false]] as const) {
    expect(readUtilityFailureFixtureSetting(mode, e2e, external, "1")).toBe(false);
  }
  expect(() => readUtilityFailureFixtureSetting("development", "1", true, "true")).toThrow("Utility failure fixture setting is invalid");
});
