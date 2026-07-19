import { describe, expect, it } from "vitest";

import { modelPortsPackageVersion } from "@onepix/model-ports";

describe("model ports package", () => {
  it("exposes the browser-safe package contract version", () => {
    expect(modelPortsPackageVersion).toBe(1);
  });
});
