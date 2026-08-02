import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactPutRequest, ArtifactStore } from "@onepix/application";

import {
  VerifiedLocalMediaOutputMaterializer,
  type MediaProcessResult,
  type MediaProcessRunner,
  type VerifiedFfmpegRuntime,
} from "../src/node/index.js";

const taskId = "task_01j00000000000000000000000";
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function setup() {
  const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-local-media-"));
  roots.push(utilityRoot);
  const puts: ArtifactPutRequest[] = [];
  const artifactStore: Pick<ArtifactStore, "put"> = {
    put: vi.fn(async (input: ArtifactPutRequest) => {
      puts.push(input);
      return {
        created_at: "2026-08-02T00:00:00.000Z",
        kind: input.kind,
        path: input.path,
        schema_version: 1 as const,
        sha256: sha256(input.bytes),
        size: input.bytes.byteLength,
        task_id: input.task_id,
      };
    }),
  };
  const run = vi.fn(async (): Promise<MediaProcessResult> => {
    expect(puts).toEqual([]);
    return { exitCode: 0, ok: true, stderr: "", stdout: "" };
  });
  const materializer = new VerifiedLocalMediaOutputMaterializer({
    artifactStore,
    resolveRuntime: async () => ({} as VerifiedFfmpegRuntime),
    supervisorFactory: (): MediaProcessRunner => ({ run }),
    utilityRoot,
  });
  return { artifactStore, materializer, puts, utilityRoot };
}

describe("VerifiedLocalMediaOutputMaterializer", () => {
  it("completes image verification before publishing and removes its staging workspace", async () => {
    const fixture = await setup();

    const result = await fixture.materializer.materialize({
      bytes: new Uint8Array(tinyPng),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ height: 1, kind: "image", mimeType: "image/png", width: 1 });
    expect(fixture.artifactStore.put).toHaveBeenCalledTimes(1);
    expect(fixture.puts).toHaveLength(1);
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });

  it("rejects truncated PNG bytes before invoking a decoder or publishing", async () => {
    const fixture = await setup();

    await expect(fixture.materializer.materialize({
      bytes: new Uint8Array(tinyPng.subarray(0, -4)),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).rejects.toThrow("Direct media output materialization is invalid");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });

  it("enforces the direct image byte limit before staging or publication", async () => {
    const fixture = await setup();
    const oversized = new Uint8Array(20 * 1024 * 1024 + 1);
    oversized.set(tinyPng);

    await expect(fixture.materializer.materialize({
      bytes: oversized,
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).rejects.toThrow("Direct media output materialization is invalid");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });
});
