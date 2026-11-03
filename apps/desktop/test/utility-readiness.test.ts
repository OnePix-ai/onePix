import { describe, expect, it } from "vitest";

import { utilityReadinessTimeoutMs } from "../src/main/utility-readiness.js";

describe("Utility readiness timeout policy", () => {
  it("bounds complete cold Utility initialization with one fixed startup watchdog", () => {
    expect(utilityReadinessTimeoutMs(true)).toBe(60_000);
    expect(utilityReadinessTimeoutMs(false)).toBe(60_000);
  });
});
