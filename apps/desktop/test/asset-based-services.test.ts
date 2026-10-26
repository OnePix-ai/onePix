import { createHash } from "node:crypto";

import type { CapabilitySelection } from "@onepix/application";
import { describe, expect, it, vi } from "vitest";
import {
  artifactRefSchema,
  resourceRefSchema,
  templateBundleRefSchema,
  type ArtifactRecord,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import type {
  ModelDescriptor,
  ProviderCapability,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import type { StandardServices } from "@onepix/pipelines";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";

import {
  createUtilityAssetBasedTaskServiceFactory,
  createUtilityFixtureAssetBasedServices,
} from "../src/utility/asset-based/services.js";
import { StandardArtifactManifestRegistry } from "../src/utility/standard/media-service.js";

const taskId = "task_01k00000000000000000000000" as const;
const signal = new AbortController().signal;
const profileId = "provider_profile_01j00000000000000000000000";
const stagingProfileId = "provider_profile_01j00000000000000000000001";
const unavailableProfileId = "provider_profile_01j00000000000000000000002";

function assertDirectCapability(
  snapshot: ProviderConfigSnapshot,
  selection: CapabilitySelection,
  capability: ProviderCapability,
): void {
  const matches = snapshot.profiles.filter((candidate) =>
    candidate.enabled &&
    candidate.profile_id === selection.profile_id &&
    candidate.provider_id === selection.provider_id &&
    selection.workflow_id === undefined &&
    candidate.models.some((candidateModel) =>
      candidateModel.verified &&
      candidateModel.model_id === selection.model_id &&
      candidateModel.provider_id === selection.provider_id &&
      candidateModel.capabilities.includes(capability)
    )
  );
  if (matches.length !== 1) {
    throw new TypeError("Fixture provider capability selection is unavailable");
  }
}
const template = templateBundleRefSchema.parse({
  digest: "b".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});

function providerModel(
  modelId: string,
  capabilities: readonly ProviderCapability[],
): ModelDescriptor {
  return {
    adapter: { id: "fixture", version: "1.0.0" },
    capabilities,
    input_modalities: ["text"],
    model_id: modelId,
    output_modalities: ["text"],
    parameter_schema: {},
    provider_id: "fixture",
    verified: true,
    version: "1.0.0",
  };
}

function providerProfile(
  models: readonly ModelDescriptor[],
  selectedProfileId = profileId,
  alias = "Fixture Production",
): SafeProviderProfileV4 {
  return {
    adapter: { id: "fixture", version: "1.0.0" },
    alias,
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Fixture",
    enabled: true,
    endpoint: { kind: "https", origin: "https://fixture.example", proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 1_000,
      first_byte_timeout_ms: 1_000,
      idle_timeout_ms: 1_000,
      max_attempts: 1,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 1,
      total_timeout_ms: 1_000,
    },
    models,
    profile_id: selectedProfileId,
    provider_id: "fixture",
    result_origins: ["https://fixture.example"],
    template_id: "fixture-provider",
    template_version: 1,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function intended(id: string, kind: "audio" | "image" | "video") {
  return { id, kind, schema_version: 1 as const, task_id: taskId };
}

function artifact(id: string, kind: "audio" | "image" | "video", bytes: Uint8Array) {
  return artifactRefSchema.parse({
    ...intended(id, kind),
    digest: sha256(bytes),
  });
}

const videoProbe = normalizeProbe({
  format: { duration: "1", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [
    { channels: 1, codec_name: "aac", codec_type: "audio", index: 1, sample_rate: "48000" },
    {
      codec_name: "h264",
      codec_type: "video",
      height: 1_920,
      index: 0,
      pix_fmt: "yuv420p",
      r_frame_rate: "30/1",
      width: 1_080,
    },
  ],
});
const audioProbe = normalizeProbe({
  format: { duration: "1", format_name: "wav" },
  streams: [{
    channels: 1,
    codec_name: "pcm_s16le",
    codec_type: "audio",
    index: 0,
    sample_rate: "16000",
  }],
});

describe("Utility AssetBased services", () => {
  it("rejects workflow-tagged Vision before resolving or calling a provider", async () => {
    const snapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [providerProfile([providerModel("vision-model", ["vision"])])],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const analyze = vi.fn();
    const resolveVision = vi.fn(() => ({ analyze }));
    const lease = {
      resolveVision,
      snapshot,
      snapshot_id: snapshot.snapshot_id,
    };
    const factory = createUtilityAssetBasedTaskServiceFactory({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: {} as never,
      generationMedia: {} as never,
      ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
      media: {} as never,
      standardTaskServices: {
        create: () => ({
          definition: {},
          lease,
          services: {
            assets: {},
            clock: {},
            persistence: {},
            templates: {},
            workspace: {},
          },
          snapshot,
        }) as never,
      },
    });
    const context = factory.create(lease as never);

    await expect(context.services.analysis.analyze({
      correlation_id: "correlation_01k00000000000000000000001",
      inputs: [],
      max_output_tokens: 128,
      prompt: "Describe",
      response_format: "json",
      selection: {
        model_id: "vision-model",
        profile_id: profileId,
        provider_id: "fixture",
        workflow_id: "vision-workflow",
      },
      task_id: taskId,
      temperature: 0,
    }, signal)).rejects.toBeDefined();
    expect(resolveVision).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });

  it("creates deterministic offline analysis and script planning services", async () => {
    const audit: string[] = [];
    const synthesizeSpeech = vi.fn<StandardServices["assets"]["synthesizeSpeech"]>(async () => ({
      artifact: artifact("art_01k00000000000000000000001", "audio", new Uint8Array([1])),
      path: "speech/fixture.wav" as const,
      probe: audioProbe,
      size: 1,
    }));
    const services = createUtilityFixtureAssetBasedServices({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: {} as never,
      fixtureCapabilityAudit: (operation) => audit.push(operation),
      generationMedia: {} as never,
      ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
      media: {} as never,
      standard: {
        assets: { synthesizeSpeech } as never,
        capabilities: {} as never,
        clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
        content: {} as never,
        media: {} as never,
        persistence: {} as never,
        templates: {} as never,
        workspace: {} as never,
      },
      standardTaskServices: {} as never,
    });
    const image = resourceRefSchema.parse({
      digest: "1".repeat(64),
      id: "res_01k00000000000000000000011",
      schema_version: 1,
      task_id: taskId,
    });
    const video = resourceRefSchema.parse({
      digest: "2".repeat(64),
      id: "res_01k00000000000000000000012",
      schema_version: 1,
      task_id: taskId,
    });

    await expect(services.analysis.analyze({
      correlation_id: "correlation_01k00000000000000000000001",
      inputs: [{ kind: "image", resource: image }],
      max_output_tokens: 128,
      prompt: "Describe",
      response_format: "text",
      selection: {
        model_id: "fixture",
        profile_id: profileId,
        provider_id: "deterministic",
      },
      task_id: taskId,
      temperature: 0,
    }, signal)).resolves.toMatchObject({
      response: "Deterministic image asset",
      response_format: "text",
    });
    await expect(services.content.script({
      assets: [
        { asset_id: image.id, description: "Image", display_name: "image.webp", kind: "image" },
        { asset_id: video.id, description: "Video", display_name: "video.mp4", kind: "video" },
      ],
      intent: "Launch collection",
      target_duration_seconds: 15,
      task_id: taskId,
      text_selection: {
        model_id: "fixture",
        profile_id: profileId,
        provider_id: "deterministic",
      },
      title: "Collection",
    }, signal)).resolves.toEqual({
      scenes: [
        {
          asset_path: image.id,
          duration: 7.5,
          narrations: ["Launch collection"],
          scene_number: 1,
        },
        {
          asset_path: video.id,
          duration: 7.5,
          narrations: ["Launch collection"],
          scene_number: 2,
        },
      ],
    });
    await expect(services.assets.synthesizeSpeech({
      budget: { max_duration_seconds: 3_600, max_text_characters: 20_000 },
      correlation_id: "correlation_01k00000000000000000000002",
      format: "mp3",
      selection: {
        model_id: "fixture",
        profile_id: profileId,
        provider_id: "deterministic",
      },
      speed: 1.2,
      task_id: taskId,
      text: "Narration",
      voice: "fixture",
      workflow_key: "frame.0.speech.0",
    }, signal)).resolves.toMatchObject({ path: "speech/fixture.wav" });
    expect(synthesizeSpeech.mock.calls[0]?.[0]).toMatchObject({
      format: "mp3",
      selection: {
        model_id: "fixture",
        profile_id: profileId,
        provider_id: "deterministic",
      },
    });
    expect(audit).toEqual(["vision.analyze", "text.generate"]);
  });

  it("routes planning and production by exact profile in one retained snapshot", async () => {
    const models = [
      providerModel("text-model", ["text"]),
      providerModel("vision-model", ["vision"]),
      providerModel("speech-model", ["speech"]),
      providerModel("video-model", ["video"]),
    ];
    const snapshot = createProviderConfigSnapshot({
      defaults: {
        text: {
          model_id: "text-model",
          profile_id: profileId,
          provider_id: "fixture",
        },
      },
      profiles: [
        providerProfile(models),
        providerProfile(models, stagingProfileId, "Fixture Staging"),
      ],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const sourceBytes = new Uint8Array([1, 2, 3]);
    const providerBytes = new Uint8Array([4, 5, 6]);
    const source = resourceRefSchema.parse({
      digest: sha256(sourceBytes),
      id: "res_01k00000000000000000000001",
      schema_version: 1,
      task_id: taskId,
    });
    const providerArtifact = artifact(
      "art_01k00000000000000000000002",
      "video",
      providerBytes,
    );
    const records: ArtifactRecord[] = [];
    const published = new Map<string, Uint8Array>();
    const artifactManifest = new StandardArtifactManifestRegistry();
    const artifactStore = {
      get: async (_owner: string, path: string) => published.get(path),
      list: async () => records,
      put: vi.fn(async (request: {
        bytes: Uint8Array;
        kind: "audio" | "image" | "video";
        path: string;
        task_id: typeof taskId;
      }) => {
        const record = {
          created_at: "2026-08-03T00:00:00.000Z",
          kind: request.kind,
          path: request.path,
          schema_version: 1,
          sha256: sha256(request.bytes),
          size: request.bytes.byteLength,
          task_id: request.task_id,
        } as ArtifactRecord;
        records.push(record);
        published.set(request.path, new Uint8Array(request.bytes));
        return record;
      }),
    };
    const media = {
      concat: vi.fn(),
      concatAudio: vi.fn(),
      extractFrame: vi.fn(async (job) => ({
        artifact: artifactRefSchema.parse({ ...job.output, digest: "c".repeat(64) }),
        path: `media/${job.output.id}.png`,
        size: 8,
      })),
      mixBgm: vi.fn(),
      probe: vi.fn(async () => videoProbe),
      segment: vi.fn(async (job) => ({
        artifact: artifactRefSchema.parse({ ...job.output, digest: "d".repeat(64) }),
        path: `media/${job.output.id}.mp4`,
        probe: videoProbe,
        size: 10,
      })),
    };
    const videoProviderGenerate = vi.fn(async () => ({
      artifact: providerArtifact,
      path: "providers/video.mp4",
      probe: videoProbe,
      size: providerBytes.byteLength,
    }));
    const speechProviderSynthesize = vi.fn(async () => ({
      artifact: artifact(
        "art_01k00000000000000000000008",
        "audio",
        new Uint8Array([7]),
      ),
      path: "providers/speech.wav",
      probe: audioProbe,
      size: 1,
    }));
    const generateVideo = vi.fn(async (request: { selection: CapabilitySelection }) => {
      assertDirectCapability(snapshot, request.selection, "video");
      return videoProviderGenerate();
    });
    const synthesizeSpeech = vi.fn(async (request: { selection: CapabilitySelection }) => {
      assertDirectCapability(snapshot, request.selection, "speech");
      return speechProviderSynthesize();
    });
    const analyze = vi.fn(async () => ({
      adapter: { id: "fixture", version: "1.0.0" },
      diagnostics: [],
      response: { description: "A source image" },
      response_format: "json",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    }));
    const generateText = vi.fn(async () => ({
      adapter: { id: "fixture", version: "1.0.0" },
      diagnostics: [],
      response: { scenes: [{
        asset_path: source.id,
        duration: 1,
        narrations: ["Narration"],
        scene_number: 1,
      }] },
      response_format: "json",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    }));
    const standardServices = {
      assets: {
        generateVideo,
        render: vi.fn(),
        synthesizeSpeech,
      },
      capabilities: { resolve: vi.fn() },
      clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
      persistence: { saveMetadata: vi.fn(), saveStoryboard: vi.fn() },
      templates: {
        describe: vi.fn(async () => ({
          bundle: template,
          canvas: { height: 1_920, width: 1_080 },
          category: "image",
          compatible_resource_fields: [],
          default_parameters: { text: "Default" },
          frame_template: template.id,
          media_workflow: null,
          visual_prompt_prefix: "",
        })),
      },
      workspace: { prepare: vi.fn() },
    };
    const lease = {
      defaults: {
        text: {
          model_id: "text-model",
          profile_id: profileId,
          provider_id: "fixture",
        },
      },
      resolveText: vi.fn((selection: CapabilitySelection) => {
        assertDirectCapability(snapshot, selection, "text");
        return { generate: generateText };
      }),
      resolveVision: vi.fn((selection: CapabilitySelection) => {
        assertDirectCapability(snapshot, selection, "vision");
        return { analyze };
      }),
      snapshot,
      snapshot_id: snapshot.snapshot_id,
    };
    const factory = createUtilityAssetBasedTaskServiceFactory({
      artifactManifest,
      artifactStore,
      generationMedia: {
        async resolve(reference) {
          if (reference.id === source.id) {
            return {
              bytes: sourceBytes,
              displayName: "source.png",
              mediaType: "image/png",
              reference,
              size: sourceBytes.byteLength,
            };
          }
          return {
            bytes: providerBytes,
            displayName: "provider.mp4",
            mediaType: "video/mp4",
            reference,
            size: providerBytes.byteLength,
          };
        },
      },
      ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
      media: media as never,
      standardTaskServices: {
        create: () => ({
          definition: {},
          lease,
          services: standardServices,
          snapshot: lease.snapshot,
        }) as never,
      },
    });
    const context = factory.create(lease as never);

    await context.services.analysis.analyze({
      correlation_id: "correlation_01k00000000000000000000001",
      inputs: [{ kind: "image", resource: source }],
      max_output_tokens: 128,
      prompt: "Describe",
      response_format: "json",
      selection: {
        model_id: "vision-model",
        profile_id: stagingProfileId,
        provider_id: "fixture",
      },
      task_id: taskId,
      temperature: 0,
    }, signal);
    await context.services.content.script({
      assets: [{ asset_id: source.id, description: "Source", display_name: "source.png", kind: "image" }],
      intent: "",
      target_duration_seconds: 30,
      task_id: taskId,
      text_selection: {
        model_id: "text-model",
        profile_id: stagingProfileId,
        provider_id: "fixture",
      },
      title: "Title",
    }, signal);
    const materialized = await context.services.assets.materializeVisual({
      frame_index: 0,
      kind: "image",
      output: intended("art_01k00000000000000000000003", "image"),
      resource: source,
      task_id: taskId,
    }, signal);
    const animated = await context.services.assets.animate({
      driving_audio: null,
      duration_seconds: 1,
      frame_index: 0,
      height: 1_920,
      output: intended("art_01k00000000000000000000004", "video"),
      parameters: {},
      prompt: "Animate",
      reference: materialized.artifact,
      selection: {
        model_id: "video-model",
        profile_id: stagingProfileId,
        provider_id: "fixture",
      },
      task_id: taskId,
      width: 1_080,
    }, signal);
    const segment = await context.services.assets.composeScene({
      duration_ms: 1_000,
      frame_index: 0,
      narration: "Narration",
      output: intended("art_01k00000000000000000000005", "video"),
      parameters: { text: "Narration" },
      speech: artifact("art_01k00000000000000000000006", "audio", new Uint8Array([7])),
      task_id: taskId,
      template: {
        bundle: template,
        canvas: { height: 1_920, width: 1_080 },
        compatible_resource_fields: ["visual"],
        default_parameters: { text: "Default" },
        frame_template: template.id,
      },
      video_fps: 30,
      visual: animated.artifact,
    }, signal);
    await context.services.assets.extractTailFrame({
      frame_index: 0,
      output: intended("art_01k00000000000000000000007", "image"),
      task_id: taskId,
      video: segment.artifact,
    }, signal);

    expect(context.definition).toMatchObject({ id: "asset-based", version: "1.0.0" });
    expect(lease.resolveVision).toHaveBeenCalledWith({
      model_id: "vision-model",
      profile_id: stagingProfileId,
      provider_id: "fixture",
    });
    expect(generateText).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringMatching(/JSON.*scene_number.*asset_path.*narrations.*duration/su),
      selection: {
        model_id: "text-model",
        profile_id: stagingProfileId,
        provider_id: "fixture",
      },
      task_id: taskId,
    }), signal);
    expect(generateVideo).toHaveBeenCalledWith(expect.objectContaining({
      inputs: [{ kind: "first_frame", resource: materialized.artifact }],
      selection: {
        model_id: "video-model",
        profile_id: stagingProfileId,
        provider_id: "fixture",
      },
    }), signal);
    expect(animated.artifact).toEqual(providerArtifact);
    expect(standardServices.assets.render).not.toHaveBeenCalled();
    expect(media.segment).toHaveBeenCalledWith(expect.objectContaining({
      height: 1_920,
      visual: animated.artifact,
      width: 1_080,
    }), signal);
    expect(media.extractFrame).toHaveBeenCalledWith(expect.objectContaining({
      video: segment.artifact,
    }), signal);

    analyze.mockClear();
    generateText.mockClear();
    speechProviderSynthesize.mockClear();
    videoProviderGenerate.mockClear();
    const unavailableAttempts = await Promise.allSettled([
      context.services.analysis.analyze({
        correlation_id: "correlation_01k00000000000000000000011",
        inputs: [{ kind: "image", resource: source }],
        max_output_tokens: 128,
        prompt: "Describe",
        response_format: "json",
        selection: {
          model_id: "vision-model",
          profile_id: unavailableProfileId,
          provider_id: "fixture",
        },
        task_id: taskId,
        temperature: 0,
      }, signal),
      context.services.content.script({
        assets: [{
          asset_id: source.id,
          description: "Source",
          display_name: "source.png",
          kind: "image",
        }],
        intent: "",
        target_duration_seconds: 30,
        task_id: taskId,
        text_selection: {
          model_id: "text-model",
          profile_id: unavailableProfileId,
          provider_id: "fixture",
        },
        title: "Title",
      }, signal),
      context.services.assets.synthesizeSpeech({
        budget: { max_duration_seconds: 3_600, max_text_characters: 20_000 },
        correlation_id: "correlation_01k00000000000000000000012",
        format: "wav",
        selection: {
          model_id: "speech-model",
          profile_id: unavailableProfileId,
          provider_id: "fixture",
        },
        speed: 1.2,
        task_id: taskId,
        text: "Narration",
        voice: "fixture",
        workflow_key: "frame.0.speech.0",
      }, signal, {} as never),
      context.services.assets.animate({
        driving_audio: null,
        duration_seconds: 1,
        frame_index: 0,
        height: 1_920,
        output: intended("art_01k00000000000000000000014", "video"),
        parameters: {},
        prompt: "Animate",
        reference: materialized.artifact,
        selection: {
          model_id: "video-model",
          profile_id: unavailableProfileId,
          provider_id: "fixture",
        },
        task_id: taskId,
        width: 1_080,
      }, signal),
    ]);
    expect(unavailableAttempts.map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(analyze).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
    expect(speechProviderSynthesize).not.toHaveBeenCalled();
    expect(videoProviderGenerate).not.toHaveBeenCalled();
  });
});
