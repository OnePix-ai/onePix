import { describe, expect, it } from "vitest";

import {
  releaseArtifactManifestV1Schema,
  releaseArtifactV1Schema,
} from "../src/artifact.js";

const SHA = "b".repeat(64);

const unsignedArtifact = (path: string) => ({
  bytes: 128,
  path,
  sha256: SHA,
  signature: {
    schema_version: 1 as const,
    state: "unsigned_local" as const,
  },
});

describe("release artifact contracts", () => {
  it.each([
    "/absolute/onePix.dmg",
    "../outside/onePix.dmg",
    "release/../onePix.dmg",
    "release//onePix.dmg",
    "release\\onePix.dmg",
    "./release/onePix.dmg",
    "release/one Pix.dmg",
  ])("rejects an unconfined artifact path %s", (path) => {
    expect(releaseArtifactV1Schema.safeParse(unsignedArtifact(path)).success)
      .toBe(false);
  });

  it("accepts only exact artifact and signature keys", () => {
    expect(releaseArtifactV1Schema.parse(
      unsignedArtifact("release/onePix-0.1.0.dmg"),
    ).bytes).toBe(128);
    expect(releaseArtifactV1Schema.safeParse({
      ...unsignedArtifact("release/onePix-0.1.0.dmg"),
      source_path: "/private/release",
    }).success).toBe(false);
    expect(releaseArtifactV1Schema.safeParse({
      ...unsignedArtifact("release/onePix-0.1.0.dmg"),
      signature: {
        certificate_path: "/private/signing.p12",
        schema_version: 1,
        state: "unsigned_local",
      },
    }).success).toBe(false);
  });

  it("requires a nonempty, byte-sorted, duplicate-free artifact list", () => {
    const base = {
      candidate_sha: "a".repeat(40),
      channel: "stable" as const,
      inventory_sha256: "c".repeat(64),
      runtime_target: "darwin-arm64" as const,
      schema_version: 1 as const,
      update_metadata_sha256: "d".repeat(64),
      version: "0.1.0",
    };

    expect(releaseArtifactManifestV1Schema.safeParse({
      ...base,
      artifacts: [],
    }).success).toBe(false);
    expect(releaseArtifactManifestV1Schema.safeParse({
      ...base,
      artifacts: [
        unsignedArtifact("release/z.zip"),
        unsignedArtifact("release/a.dmg"),
      ],
    }).success).toBe(false);
    expect(releaseArtifactManifestV1Schema.safeParse({
      ...base,
      artifacts: [
        unsignedArtifact("release/a.dmg"),
        unsignedArtifact("release/a.dmg"),
      ],
    }).success).toBe(false);
    expect(releaseArtifactManifestV1Schema.parse({
      ...base,
      artifacts: [
        unsignedArtifact("release/a.dmg"),
        unsignedArtifact("release/z.zip"),
      ],
    }).artifacts).toHaveLength(2);
  });

  it.each(["darwin-x64", "darwin-arm64", "win32-x64", "linux-x64"] as const)(
    "accepts the supported runtime target %s",
    (runtimeTarget) => {
      expect(releaseArtifactManifestV1Schema.parse({
        artifacts: [unsignedArtifact("release/onepix.bin")],
        candidate_sha: "a".repeat(40),
        channel: "stable",
        inventory_sha256: "c".repeat(64),
        runtime_target: runtimeTarget,
        schema_version: 1,
        update_metadata_sha256: "d".repeat(64),
        version: "0.1.0",
      }).runtime_target).toBe(runtimeTarget);
    },
  );
});
