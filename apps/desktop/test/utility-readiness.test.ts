import { describe, expect, it } from "vitest";

import { utilityReadinessTimeoutMs } from "../src/main/utility-readiness.js";

describe("Utility readiness timeout policy", () => {
  it("allows cold packaged Utility initialization within the reviewed launch budget", () => {
    expect(utilityReadinessTimeoutMs(true)).toBe(20_000);
    expect(utilityReadinessTimeoutMs(false)).toBe(20_000);
  });
});
