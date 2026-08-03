import { createHash } from "node:crypto";

import type { PipelineStepRuntime } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import { createDigitalHumanIntendedArtifacts } from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import { createUtilityFixtureDigitalHumanServices } from
  "../src/utility/digital-human/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../src/utility/standard/media-service.js";

const TASK_ID = "task_01k00000000000000000000000" as const;
const SIGNAL = new AbortController().signal;
const intended = createDigitalHumanIntendedArtifacts(TASK_ID);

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
  const operations: string[] = [];
  const records: ArtifactRecord[] = [];
  const bytesById = new Map<string, { bytes: Uint8Array; mediaType: string }>();
  const publish = (
    id: string,
    kind: "audio" | "image" | "video",
    bytes: Uint8Array,
    path: string,
  ) => {
    const artifact = artifactRefSchema.parse({
      digest: digest(bytes),
      id,
      kind,
      schema_version: 1,
      task_id: TASK_ID,
    });
    bytesById.set(artifact.id, { bytes, mediaType: kind === "audio"
      ? "audio/wav"
      : kind === "image" ? "image/png" : "video/mp4" });
    records.push({
      created_at: "2026-08-03T00:00:00.000Z",
      kind,
      path,
      schema_version: 1,
      sha256: artifact.digest,
      size: bytes.byteLength,
      task_id: TASK_ID,
    });
    return artifact;
  };
  const characterBytes = new Uint8Array([1, 2, 3]);
  const productBytes = new Uint8Array([4, 5, 6]);
  const character = resourceRefSchema.parse({
    digest: digest(characterBytes),
    id: `res_${"0".repeat(25)}1`,
    schema_version: 1,
    task_id: TASK_ID,
  });
  const product = resourceRefSchema.parse({
    digest: digest(productBytes),
    id: `res_${"0".repeat(25)}2`,
    schema_version: 1,
    task_id: TASK_ID,
  });
  bytesById.set(character.id, { bytes: characterBytes, mediaType: "image/png" });
  bytesById.set(product.id, { bytes: productBytes, mediaType: "image/png" });
  const audioProbe = normalizeProbe({
    format: { duration: "1", format_name: "wav" },
    streams: [{
      channels: 1,
      codec_name: "pcm_s16le",
      codec_type: "audio",
      index: 0,
      sample_rate: "48000",
    }],
  });
  const videoProbe = normalizeProbe({
    format: { duration: "1", format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      height: 1_920,
      index: 0,
      width: 1_080,
    }],
  });
  const generateImage = vi.fn(async () => {
    operations.push("image.generate");
    return {
      artifact: publish(`art_${"0".repeat(24)}fi`, "image", new Uint8Array([7]), "fixture/image.png"),
      path: "fixture/image.png",
      size: 1,
    };
  });
  const generateVideo = vi.fn(async () => {
    operations.push("video.generate");
    return {
      artifact: publish(`art_${"0".repeat(24)}fv`, "video", new Uint8Array([9]), "fixture/video.mp4"),
      path: "fixture/video.mp4",
      probe: videoProbe,
      size: 1,
    };
  });
  const synthesizeSpeech = vi.fn(async () => {
    operations.push("speech.synthesize");
    return {
      artifact: publish(`art_${"0".repeat(24)}fa`, "audio", new Uint8Array([8]), "fixture/audio.wav"),
      path: "fixture/audio.wav",
      probe: audioProbe,
      size: 1,
    };
  });
  const standard = {
    assets: {
      cancelWorkflow: vi.fn(),
      collectWorkflow: vi.fn(),
      generateImage,
      generateVideo,
      submitWorkflow: vi.fn(),
      synthesizeSpeech,
    },
    capabilities: { resolve: vi.fn() },
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    media: { probe: vi.fn(async (reference: ArtifactRef) =>
      reference.kind === "audio" ? audioProbe : videoProbe) },
    persistence: { saveMetadata: vi.fn() },
    workspace: { prepare: vi.fn() },
  };
  const artifactStore = {
    get: async () => undefined,
    list: async () => records,
    put: vi.fn(async (request: {
      bytes: Uint8Array;
      kind: "audio" | "image" | "video";
      path: string;
      task_id: typeof TASK_ID;
    }) => ({
      created_at: "2026-08-03T00:00:00.000Z",
      kind: request.kind,
      path: request.path,
      schema_version: 1 as const,
      sha256: digest(request.bytes),
      size: request.bytes.byteLength,
      task_id: request.task_id,
    })),
  };
  const services = createUtilityFixtureDigitalHumanServices({
    artifactManifest: new StandardArtifactManifestRegistry(),
    artifactStore: artifactStore as never,
    fixtureCapabilityAudit: (operation) => operations.push(operation),
    generationMedia: {
      async resolve(reference) {
        const media = bytesById.get(reference.id);
        if (media === undefined) throw new Error("Fixture media is missing");
        return {
          bytes: new Uint8Array(media.bytes),
          displayName: reference.id,
          mediaType: media.mediaType,
          reference,
          size: media.bytes.byteLength,
        };
      },
    },
    ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
    imageNormalizer: {
      normalize: vi.fn(async ({ bytes }) => new Uint8Array(bytes)),
    },
    media: standard.media as never,
    standard: standard as never,
  });
  return { character, operations, product, services };
}

describe("Utility Digital Human fixture services", () => {
  it("records product-name text, image, speech, and video operations in order", async () => {
    const harness = createHarness();
    await expect(harness.services.content.productScript({
      max_output_tokens: 8_192,
      prompt: "DIGITAL_HUMAN_PRODUCT_SCRIPT_V1\nProduct name (JSON): \"OnePix Camera\"",
      response_format: "text",
      temperature: 0,
    }, SIGNAL)).resolves.toContain("OnePix Camera");
    const presenter = await harness.services.assets.composePresenter({
      character: harness.character,
      output: intended.presenter,
      parameters: {},
      product: harness.product,
      script: "OnePix Camera narration.",
      selection: { model_id: "wan2.7-image", provider_id: "dashscope" },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, runtime());
    const narration = await harness.services.assets.synthesizeSpeech({
      output: intended.narration,
      script: "OnePix Camera narration.",
      speech: {
        mode: "local",
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      task_id: TASK_ID,
    }, SIGNAL, runtime());
    await harness.services.assets.generateTalkingVideo({
      narration: narration.artifact,
      output: intended.video,
      parameters: {},
      presenter: presenter.artifact,
      selection: { model_id: "wan2.7-r2v-2026-06-12", provider_id: "dashscope" },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, runtime());

    expect(harness.operations).toEqual([
      "text.generate",
      "image.generate",
      "speech.synthesize",
      "video.generate",
    ]);
  });

  it("materializes custom characters without text or image generation", async () => {
    const harness = createHarness();
    await harness.services.assets.materializeCharacter({
      character: harness.character,
      output: intended.presenter,
      task_id: TASK_ID,
    }, SIGNAL);
    expect(harness.operations).toEqual([]);
  });

  it("delays video once, remains cancellable, and does not delay the resumed call", async () => {
    const harness = createHarness();
    const presenter = await harness.services.assets.materializeCharacter({
      character: harness.character,
      output: intended.presenter,
      task_id: TASK_ID,
    }, SIGNAL);
    const narration = await harness.services.assets.synthesizeSpeech({
      output: intended.narration,
      script: "[onepix-fixture-delay-once] Resume this task.",
      speech: {
        mode: "local",
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      task_id: TASK_ID,
    }, SIGNAL, runtime());
    const request = {
      narration: narration.artifact,
      output: intended.video,
      parameters: {},
      presenter: presenter.artifact,
      selection: {
        model_id: "wan2.7-r2v-2026-06-12",
        provider_id: "dashscope",
      },
      task_id: TASK_ID,
      user_direction: "",
    } as const;
    const controller = new AbortController();
    const cancelled = harness.services.assets.generateTalkingVideo(
      request,
      controller.signal,
      runtime(),
    );
    controller.abort();

    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await expect(harness.services.assets.generateTalkingVideo(
      request,
      SIGNAL,
      runtime(),
    )).resolves.toMatchObject(intended.video);
    expect(harness.operations).toEqual([
      "speech.synthesize",
      "video.generate",
    ]);
  });
});
