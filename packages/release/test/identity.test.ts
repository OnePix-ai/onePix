import { describe, expect, it } from "vitest";

import {
  releaseCandidateIdentity,
  releaseCandidateManifestV1Schema,
  releaseVersionSchema,
} from "../src/identity.js";

const CANDIDATE_SHA = "a".repeat(40);
const CREATED_AT = "2026-08-04T08:00:00.000Z";

describe("release identity", () => {
  it.each([
    "0.1.0",
    "1.0.0",
    "12.34.56",
    "0.1.0-rc.1",
    "2.0.0-rc.42",
  ])("accepts the supported SemVer form %s", (version) => {
    expect(releaseVersionSchema.parse(version)).toBe(version);
  });

  it.each([
    "01.0.0",
    "1.02.0",
    "1.0.03",
    "1.0",
    "v1.0.0",
    "1.0.0-beta.1",
    "1.0.0-rc.0",
    "1.0.0+build.1",
  ])("rejects unsupported version %s", (version) => {
    expect(releaseVersionSchema.safeParse(version).success).toBe(false);
  });

  it("binds rc and stable channels to their exact version forms", () => {
    expect(releaseCandidateManifestV1Schema.parse({
      candidate_sha: CANDIDATE_SHA,
      channel: "stable",
      created_at: CREATED_AT,
      schema_version: 1,
      version: "0.1.0",
    }).channel).toBe("stable");
    expect(releaseCandidateManifestV1Schema.parse({
      candidate_sha: CANDIDATE_SHA,
      channel: "rc",
      created_at: CREATED_AT,
      schema_version: 1,
      version: "0.1.0-rc.1",
    }).channel).toBe("rc");

    for (const [channel, version] of [
      ["stable", "0.1.0-rc.1"],
      ["rc", "0.1.0"],
    ] as const) {
      expect(releaseCandidateManifestV1Schema.safeParse({
        candidate_sha: CANDIDATE_SHA,
        channel,
        created_at: CREATED_AT,
        schema_version: 1,
        version,
      }).success).toBe(false);
    }
  });

  it("requires a lowercase committed SHA and exact manifest keys", () => {
    const base = {
      candidate_sha: CANDIDATE_SHA,
      channel: "stable" as const,
      created_at: CREATED_AT,
      schema_version: 1 as const,
      version: "0.1.0",
    };

    expect(() => releaseCandidateManifestV1Schema.parse({
      ...base,
      candidate_sha: "A".repeat(40),
    })).toThrow();
    expect(() => releaseCandidateManifestV1Schema.parse({
      ...base,
      candidate_sha: "a".repeat(39),
    })).toThrow();
    expect(() => releaseCandidateManifestV1Schema.parse({
      ...base,
      branch: "main",
    })).toThrow();
  });

  it("excludes the evidence timestamp from the canonical identity", () => {
    const first = {
      candidate_sha: CANDIDATE_SHA,
      channel: "stable" as const,
      created_at: CREATED_AT,
      schema_version: 1 as const,
      version: "0.1.0",
    };
    const second = {
      ...first,
      created_at: "2026-08-04T09:00:00.000Z",
    };

    expect(releaseCandidateIdentity(first)).toBe(
      "883a735ef35c70be5cf93e9a079f13bab707e621e514b39d31f35e76fa2140fb",
    );
    expect(releaseCandidateIdentity(second)).toBe(releaseCandidateIdentity(first));
  });
});
