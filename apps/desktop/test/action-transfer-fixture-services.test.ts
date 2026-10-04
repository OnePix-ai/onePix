import { createHash } from "node:crypto";

import type { PipelineStepRuntime } from "@onepix/application";
import {
  resourceRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import { createActionTransferIntendedVideo } from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilityFixtureActionTransferServices,
  fixtureActionTransferCapability,
} from "../src/utility/action-transfer/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../src/utility/standard/media-service.js";

const TASK_ID = "task_01k00000000000000000000000" as const;
const SIGNAL = new AbortController().signal;
const FIXTURE_VIDEO_BYTES = new Uint8Array([7, 8, 9, 10]);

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
  const imageBytes = new Uint8Array([1, 2, 3]);
  const referenceBytes = new Uint8Array([4, 5, 6]);
  const characterImage = resourceRefSchema.parse({
    digest: digest(imageBytes),
    id: `res_${"0".repeat(25)}1`,
    schema_version: 1,
    task_id: TASK_ID,
  });
  const referenceVideo = resourceRefSchema.parse({
    digest: digest(referenceBytes),
    id: `res_${"0".repeat(25)}2`,
    schema_version: 1,
    task_id: TASK_ID,
  });
  const resourceBytes = new Map([
    [characterImage.id, { bytes: imageBytes, mediaType: "image/png", reference: characterImage }],
    [referenceVideo.id, {
      bytes: referenceBytes,
      mediaType: "video/mp4",
      reference: referenceVideo,
    }],
  ]);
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
    format: { duration: "30.9", format_name: "mp4" },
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
  const services = createUtilityFixtureActionTransferServices({
    artifactManifest,
    artifactStore: artifactStore as never,
    fixtureCapabilityAudit: (entry) => audits.push(entry),
    fixtureVideoBytes: FIXTURE_VIDEO_BYTES,
    generationMedia: {
      async resolve(reference: ArtifactRef | typeof characterImage) {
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
          bytes: new Uint8Array(found.bytes),
          displayName: reference.id,
          mediaType: found.mediaType,
          reference: found.reference,
          size: found.bytes.byteLength,
        };
      },
    },
    media: standard.media,
    standard: standard as never,
  });
  return {
    artifactStore,
    audits,
    characterImage,
    referenceVideo,
    services,
  };
}

describe("Utility Action Transfer fixture services", () => {
  it("exposes one renderer-safe offline direct capability", () => {
    expect(fixtureActionTransferCapability).toEqual({
      display_name: "Offline Action Transfer",
      selection: {
        model_id: "fixture-action-transfer",
        profile_id: "provider_profile_00000000000000000000000004",
        provider_id: "fixture",
      },
      source: "direct",
    });
    expect(Object.isFrozen(fixtureActionTransferCapability)).toBe(true);
  });

  it("rejects a different same-provider profile before fixture generation", async () => {
    const harness = createHarness();

    await expect(harness.services.capabilities.resolve({
      reference_window_seconds: 30,
      selection: {
        ...fixtureActionTransferCapability.selection,
        profile_id: "provider_profile_00000000000000000000000003",
      },
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    expect(harness.audits).toEqual([]);
    expect(harness.artifactStore.put).not.toHaveBeenCalled();
  });

  it("derives durations, generates once, audits semantic order, and republishes", async () => {
    const harness = createHarness();
    const inspection = await harness.services.media.inspectInputs({
      character_image: harness.characterImage,
      reference_video: harness.referenceVideo,
      task_id: TASK_ID,
    }, SIGNAL);
    expect(inspection).toEqual({ reference_window_seconds: 30 });
    const resolved = await harness.services.capabilities.resolve({
      reference_window_seconds: inspection.reference_window_seconds,
      selection: fixtureActionTransferCapability.selection,
      task_id: TASK_ID,
    }, SIGNAL);
    expect(resolved).toEqual({
      provider_duration_seconds: 10,
      selection: fixtureActionTransferCapability.selection,
      source: "direct",
    });

    const candidate = await harness.services.generation.generate({
      character_image: harness.characterImage,
      height: 720,
      parameters: {},
      prompt: "Match the reference dance",
      provider_duration_seconds: resolved.provider_duration_seconds,
      reference_video: harness.referenceVideo,
      selection: resolved.selection,
      source: resolved.source,
      task_id: TASK_ID,
      width: 1_280,
    }, SIGNAL, runtime());
    const finalVideo = await harness.services.media.publishFinal({
      candidate,
      output: createActionTransferIntendedVideo(TASK_ID),
      task_id: TASK_ID,
    }, SIGNAL);

    expect(harness.audits).toEqual([{
      network: false,
      operation: "video.generate",
      paid: false,
      provider: "fixture",
      resource_ids: [harness.referenceVideo.id, harness.characterImage.id],
    }]);
    expect(candidate.digest).toBe(digest(FIXTURE_VIDEO_BYTES));
    expect(finalVideo).toMatchObject({
      artifact: {
        digest: candidate.digest,
        id: `art_${"0".repeat(24)}vi`,
        task_id: TASK_ID,
      },
      path: "video/final.mp4",
      size: FIXTURE_VIDEO_BYTES.byteLength,
    });
    expect(harness.artifactStore.put).toHaveBeenCalledTimes(2);
  });

  it("delays generation once, stays cancellable, and resumes without delay", async () => {
    const harness = createHarness();
    const request = {
      character_image: harness.characterImage,
      height: 720 as const,
      parameters: {},
      prompt: "[onepix-fixture-delay-once] Resume this motion.",
      provider_duration_seconds: 10,
      reference_video: harness.referenceVideo,
      selection: fixtureActionTransferCapability.selection,
      source: fixtureActionTransferCapability.source,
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
    await expect(harness.services.generation.generate(request, SIGNAL, runtime()))
      .resolves.toMatchObject({
        digest: digest(FIXTURE_VIDEO_BYTES),
        id: `art_${"0".repeat(24)}ca`,
        kind: "video",
        task_id: TASK_ID,
      });
    expect(harness.artifactStore.put).toHaveBeenCalledTimes(1);
  });
});
