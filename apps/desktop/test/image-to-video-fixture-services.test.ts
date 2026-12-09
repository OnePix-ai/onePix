import { createHash } from "node:crypto";

import type { PipelineStepRuntime } from "@onepix/application";
import {
  resourceRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import { createImageToVideoIntendedVideo } from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilityFixtureImageToVideoServices,
  fixtureImageToVideoCapability,
} from "../src/utility/image-to-video/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../src/utility/standard/media-service.js";

const TASK_ID = "task_01k00000000000000000000000" as const;
const SIGNAL = new AbortController().signal;
const VIDEO_BYTES = new Uint8Array([7, 8, 9, 10]);

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function runtime(): PipelineStepRuntime {
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: () => undefined,
    registerExternalTaskRef: vi.fn(async () => undefined),
    taskId: TASK_ID,
  };
}

function createHarness() {
  const audits: Array<{
    network: false;
    operation: "video.generate";
    paid: false;
    provider: "fixture";
    resource_ids: readonly string[];
  }> = [];
  const records: ArtifactRecord[] = [];
  const stored = new Map<string, Uint8Array>();
  const resources = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]
    .map((bytes, index) => resourceRefSchema.parse({
      digest: digest(bytes),
      id: `res_${(index + 1).toString(36).padStart(26, "0")}`,
      schema_version: 1,
      task_id: TASK_ID,
    }));
  const resourceBytes = new Map(resources.map((resource, index) => [
    resource.id,
    [resource, [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])][index]!] as const,
  ]));
  const artifactManifest = new StandardArtifactManifestRegistry();
  const artifactStore = {
    get: vi.fn(async (_taskId: string, path: string) => stored.get(path)),
    list: vi.fn(async () => records),
    put: vi.fn(async (request: {
      bytes: Uint8Array;
      kind: "video";
      path: string;
      task_id: typeof TASK_ID;
    }) => {
      const existing = records.find((record) => record.path === request.path);
      if (existing !== undefined) return existing;
      const record: ArtifactRecord = {
        created_at: "2026-08-03T00:00:00.000Z",
        kind: request.kind,
        path: request.path,
        schema_version: 1,
        sha256: digest(request.bytes),
        size: request.bytes.byteLength,
        task_id: request.task_id,
      };
      records.push(record);
      stored.set(record.path, new Uint8Array(request.bytes));
      return record;
    }),
  };
  const videoProbe = normalizeProbe({
    format: { duration: "1", format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      height: 720,
      index: 0,
      width: 1_280,
    }],
  });
  const standard = {
    assets: {},
    capabilities: {},
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    media: { probe: vi.fn(async () => videoProbe) },
    persistence: { saveMetadata: vi.fn(async () => undefined) },
    workspace: { prepare: vi.fn(async () => undefined) },
  };
  const services = createUtilityFixtureImageToVideoServices({
    artifactManifest,
    artifactStore: artifactStore as never,
    fixtureCapabilityAudit: (entry) => audits.push(entry),
    fixtureVideoBytes: VIDEO_BYTES,
    generationMedia: {
      async resolve(reference: ArtifactRef | typeof resources[number]) {
        if ("kind" in reference) {
          const record = artifactManifest.resolve(reference);
          if (record === undefined) throw new Error("Fixture artifact is missing");
          const bytes = stored.get(record.path);
          if (bytes === undefined) throw new Error("Fixture bytes are missing");
          return {
            bytes: new Uint8Array(bytes),
            displayName: record.path,
            mediaType: "video/mp4",
            reference,
            size: bytes.byteLength,
          };
        }
        const found = resourceBytes.get(reference.id);
        if (found === undefined) throw new Error("Fixture resource is missing");
        return {
          bytes: new Uint8Array(found[1]),
          displayName: reference.id,
          mediaType: "image/png",
          reference: found[0],
          size: found[1].byteLength,
        };
      },
    },
    media: standard.media,
    standard: standard as never,
  });
  return { artifactStore, audits, resources, services };
}

describe("Utility Image-to-Video fixture services", () => {
  it("exposes one renderer-safe offline direct capability", () => {
    expect(fixtureImageToVideoCapability).toEqual({
      display_name: "Offline Image-to-Video",
      selection: {
        model_id: "fixture-i2v",
        profile_id: "provider_profile_00000000000000000000000003",
        provider_id: "fixture",
      },
      source: "direct",
    });
    expect(Object.isFrozen(fixtureImageToVideoCapability)).toBe(true);
  });

  it("rejects a different same-provider profile before fixture generation", async () => {
    const harness = createHarness();

    await expect(harness.services.capabilities.resolve({
      selection: {
        ...fixtureImageToVideoCapability.selection,
        profile_id: "provider_profile_00000000000000000000000004",
      },
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    expect(harness.audits).toEqual([]);
    expect(harness.artifactStore.put).not.toHaveBeenCalled();
  });

  it("validates every selected image but generates and audits only the first", async () => {
    const harness = createHarness();
    for (const resource of harness.resources) {
      await harness.services.media.assertImage({ resource, task_id: TASK_ID }, SIGNAL);
    }
    const resolved = await harness.services.capabilities.resolve({
      selection: fixtureImageToVideoCapability.selection,
      task_id: TASK_ID,
    }, SIGNAL);
    const candidate = await harness.services.generation.generate({
      first_frame: harness.resources[0]!,
      height: 720,
      parameters: {},
      prompt: "A slow camera orbit.",
      selection: resolved.selection,
      source: resolved.source,
      task_id: TASK_ID,
      width: 1_280,
    }, SIGNAL, runtime());
    if ("artifact" in candidate) throw new Error("Offline fixture returned an unexpected last frame");
    const finalVideo = await harness.services.media.publishFinal({
      candidate,
      output: createImageToVideoIntendedVideo(TASK_ID),
      task_id: TASK_ID,
    }, SIGNAL);

    expect(harness.audits).toEqual([{
      network: false,
      operation: "video.generate",
      paid: false,
      provider: "fixture",
      resource_ids: [harness.resources[0]!.id],
    }]);
    expect(candidate.digest).toBe(digest(VIDEO_BYTES));
    expect(finalVideo).toMatchObject({
      artifact: {
        digest: candidate.digest,
        id: `art_${"0".repeat(24)}vi`,
        task_id: TASK_ID,
      },
      path: "video/final.mp4",
      size: VIDEO_BYTES.byteLength,
    });
    expect(harness.artifactStore.put).toHaveBeenCalledTimes(2);
  });

  it("delays generation once, remains cancellable, and does not delay recovery", async () => {
    const harness = createHarness();
    const request = {
      first_frame: harness.resources[0]!,
      height: 720 as const,
      parameters: {},
      prompt: "[onepix-fixture-delay-once] Resume this motion.",
      selection: fixtureImageToVideoCapability.selection,
      source: fixtureImageToVideoCapability.source,
      task_id: TASK_ID,
      width: 1_280 as const,
    };
    const controller = new AbortController();
    const cancelled = harness.services.generation.generate(
      request,
      controller.signal,
      runtime(),
    );
    controller.abort();

    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await expect(harness.services.generation.generate(
      request,
      SIGNAL,
      runtime(),
    )).resolves.toMatchObject({
      digest: digest(VIDEO_BYTES),
      id: `art_${"0".repeat(24)}ca`,
      kind: "video",
      task_id: TASK_ID,
    });
    expect(harness.audits).toEqual([expect.objectContaining({
      operation: "video.generate",
      resource_ids: [harness.resources[0]!.id],
    })]);
    expect(harness.artifactStore.put).toHaveBeenCalledTimes(1);
  });
});
