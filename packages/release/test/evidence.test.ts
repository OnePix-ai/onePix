import { describe, expect, it } from "vitest";

import {
  localReleaseEvidenceStateV1Schema,
  trustedReleaseEvidenceStateV1Schema,
} from "../src/evidence.js";

describe("release evidence state", () => {
  it("allows local completion only with trusted work explicitly deferred", () => {
    expect(localReleaseEvidenceStateV1Schema.parse({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trusted_status: "TRUSTED_DEFERRED",
    })).toEqual({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trusted_status: "TRUSTED_DEFERRED",
    });
    expect(localReleaseEvidenceStateV1Schema.safeParse({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trusted_status: "TRUSTED_PASS",
    }).success).toBe(false);
  });

  it("requires trusted completion to include all four exact targets", () => {
    expect(trustedReleaseEvidenceStateV1Schema.parse({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      targets: ["darwin-x64", "darwin-arm64", "win32-x64", "linux-x64"],
      trusted_status: "TRUSTED_PASS",
    }).targets).toEqual(["darwin-x64", "darwin-arm64", "win32-x64", "linux-x64"]);
    expect(trustedReleaseEvidenceStateV1Schema.safeParse({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      targets: ["darwin-x64", "win32-x64"],
      trusted_status: "TRUSTED_PASS",
    }).success).toBe(false);
    expect(trustedReleaseEvidenceStateV1Schema.safeParse({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      targets: ["darwin-arm64", "darwin-x64", "win32-x64", "linux-x64"],
      trusted_status: "TRUSTED_PASS",
    }).success).toBe(false);
  });
});
