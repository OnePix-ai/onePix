import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { artifactRecordSchema, resourceRefSchema } from "@onepix/domain";

import { createRenderContentReader } from
  "../src/main/render-content-reader.js";

const taskId = "task_01k00000000000000000000000";
const artifactId = "art_00000000000000000000000000";

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("render content reader", () => {
  it("reads a generated artifact grant from the task artifact store", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const sha256 = digest(bytes);
    const record = artifactRecordSchema.parse({
      created_at: "2026-08-30T00:00:00.000Z",
      kind: "image",
      path: "media/generated.png",
      schema_version: 1,
      sha256,
      size: bytes.byteLength,
      task_id: taskId,
    });
    const get = vi.fn(async () => bytes);
    const list = vi.fn(async () => [record]);
    const resolve = vi.fn();
    const reader = createRenderContentReader({
      artifacts: { get, list },
      resources: { resolve },
    });

    const content = await reader.read(artifactId, {
      maxBytes: 1024,
      sha256,
      size: bytes.byteLength,
    }, taskId);

    expect(content).toMatchObject({
      bytes,
      mediaType: "image/png",
      sha256,
    });
    await expect(content.close()).resolves.toBeUndefined();
    expect(list).toHaveBeenCalledWith(taskId);
    expect(get).toHaveBeenCalledWith(taskId, record.path);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("continues to resolve imported task resources by exact reference", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const reference = resourceRefSchema.parse({
      digest: digest(bytes),
      id: "res_00000000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const resolve = vi.fn(async () => ({
      bytes,
      displayName: "context.png",
      mediaType: "image/png",
      reference,
      size: bytes.byteLength,
    }));
    const reader = createRenderContentReader({
      artifacts: {
        get: vi.fn(),
        list: vi.fn(),
      },
      resources: { resolve },
    });

    await expect(reader.read(reference.id, {
      maxBytes: 1024,
      sha256: reference.digest,
      size: bytes.byteLength,
    }, taskId)).resolves.toMatchObject({
      bytes,
      mediaType: "image/png",
      sha256: reference.digest,
    });
    expect(resolve).toHaveBeenCalledWith(reference);
  });

  it("rejects ambiguous generated artifact records", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const sha256 = digest(bytes);
    const record = artifactRecordSchema.parse({
      created_at: "2026-08-30T00:00:00.000Z",
      kind: "image",
      path: "media/generated.png",
      schema_version: 1,
      sha256,
      size: bytes.byteLength,
      task_id: taskId,
    });
    const reader = createRenderContentReader({
      artifacts: {
        get: vi.fn(async () => bytes),
        list: vi.fn(async () => [record, { ...record, path: "media/copy.png" }]),
      },
      resources: { resolve: vi.fn() },
    });

    await expect(reader.read(artifactId, {
      maxBytes: 1024,
      sha256,
      size: bytes.byteLength,
    }, taskId)).rejects.toThrow("artifact is unavailable");
  });
});
