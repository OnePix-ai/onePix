import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import { artifactRefSchema, resourceRefSchema, type ArtifactRecord } from "@onepix/domain";

import { UtilityGenerationMediaStore } from "../src/utility/asset-based/generation-media-store.js";
import { StandardArtifactManifestRegistry } from "../src/utility/standard/media-service.js";

const taskId = "task_01k00000000000000000000000" as const;

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("UtilityGenerationMediaStore", () => {
  it("resolves a manifest-bound artifact without treating its id as a path", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const artifact = artifactRefSchema.parse({
      digest: digest(bytes),
      id: "art_01k00000000000000000000001",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const record: ArtifactRecord = {
      created_at: "2026-08-03T00:00:00.000Z",
      kind: "image",
      path: "media/art_01k00000000000000000000001.png",
      schema_version: 1,
      sha256: artifact.digest,
      size: bytes.byteLength,
      task_id: taskId,
    };
    const manifest = new StandardArtifactManifestRegistry();
    manifest.bind(artifact, record);
    const get = vi.fn(async () => bytes);
    const store = new UtilityGenerationMediaStore({
      artifactManifest: manifest,
      artifactStore: { get, list: async () => [record] },
      resourceStore: { resolve: vi.fn() },
    });

    await expect(store.resolve(artifact, new AbortController().signal)).resolves.toEqual({
      bytes,
      displayName: `${artifact.id}.png`,
      mediaType: "image/png",
      reference: artifact,
      size: bytes.byteLength,
    });
    expect(get).toHaveBeenCalledWith(taskId, record.path);
  });

  it("passes task resources through and rejects unbound or digest-changing artifacts", async () => {
    const resourceBytes = new Uint8Array([1]);
    const resource = resourceRefSchema.parse({
      digest: digest(resourceBytes),
      id: "res_01k00000000000000000000001",
      schema_version: 1,
      task_id: taskId,
    });
    const resolution = {
      bytes: resourceBytes,
      displayName: "cover.webp",
      mediaType: "image/webp",
      reference: resource,
      size: 1,
    };
    const store = new UtilityGenerationMediaStore({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: { get: async () => new Uint8Array([2]), list: async () => [] },
      resourceStore: { resolve: async () => resolution },
    });

    await expect(store.resolve(resource, new AbortController().signal)).resolves.toEqual(resolution);
    await expect(store.resolve(artifactRefSchema.parse({
      digest: "b".repeat(64),
      id: "art_01k00000000000000000000002",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    }), new AbortController().signal)).rejects.toThrow("unavailable");
  });
});
