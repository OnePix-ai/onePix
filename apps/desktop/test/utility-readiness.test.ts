import { describe, expect, it } from "vitest";

import { utilityReadinessTimeoutMs } from "../src/main/utility-readiness.js";

describe("Utility readiness timeout policy", () => {
  it("preserves the packaged timeout and allows the reviewed development launch budget", () => {
    expect(utilityReadinessTimeoutMs(true)).toBe(5_000);
    expect(utilityReadinessTimeoutMs(false)).toBe(20_000);
  });
});
