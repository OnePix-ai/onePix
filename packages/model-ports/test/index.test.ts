import { describe, expect, it } from "vitest";

import {
  modelPortsPackageVersion,
  providerCapabilitySchema,
  visionAnalysisRequestSchema,
} from "@onepix/model-ports";

describe("model ports package", () => {
  it("exposes the browser-safe package contract version", () => {
    expect(modelPortsPackageVersion).toBe(1);
  });

  it("exports public provider and Vision contracts from the package boundary", () => {
    expect(providerCapabilitySchema.parse("vision")).toBe("vision");
    expect(visionAnalysisRequestSchema).toBeDefined();
  });
});
