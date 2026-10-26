import { createHash } from "node:crypto";

import type {
  CapabilitySelection,
  PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRef,
  type ArtifactRecord,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import type {
  ModelDescriptor,
  ProviderCapability,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import {
  createDigitalHumanIntendedArtifacts,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import { createUtilityDigitalHumanTaskServiceFactory } from
  "../src/utility/digital-human/services.js";
import { StandardArtifactManifestRegistry } from
  "../src/utility/standard/media-service.js";

const TASK_ID = "task_01k00000000000000000000000" as const;
const SIGNAL = new AbortController().signal;
const intended = createDigitalHumanIntendedArtifacts(TASK_ID);
const TEXT_PROFILE_ID = "provider_profile_01j00000000000000000000000";
const MEDIA_PROFILE_ID = "provider_profile_01j00000000000000000000001";
const WORKFLOW_PROFILE_ID = "provider_profile_01j00000000000000000000002";
const STAGING_TEXT_PROFILE_ID = "provider_profile_01j00000000000000000000003";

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

function model(
  providerId: string,
  modelId: string,
  capabilities: readonly ProviderCapability[],
  adapterId: string,
): ModelDescriptor {
  return {
    adapter: { id: adapterId, version: "1.0.0" },
    capabilities,
    input_modalities: ["text"],
    model_id: modelId,
    output_modalities: ["text"],
    parameter_schema: {},
    provider_id: providerId,
    verified: true,
    version: "1.0.0",
  };
}

function profile(
  profileId: string,
  providerId: string,
  adapterId: string,
  models: readonly ModelDescriptor[],
): SafeProviderProfileV4 {
  return {
    adapter: { id: adapterId, version: "1.0.0" },
    alias: `${providerId} Production`,
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: providerId,
    enabled: true,
    endpoint: { kind: "https", origin: `https://${providerId}.example`, proxy: null },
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
    profile_id: profileId,
    provider_id: providerId,
    result_origins: [`https://${providerId}.example`],
    template_id: `${providerId}-fixture`,
    template_version: 1,
  };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function resource(index: number, bytes: Uint8Array) {
  return resourceRefSchema.parse({
    digest: digest(bytes),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  bytes: Uint8Array,
) {
  return artifactRefSchema.parse({
    digest: digest(bytes),
    id,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

const imageProbe = undefined;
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

function createHarness(options: { abortCollect?: AbortController } = {}) {
  const snapshot = createProviderConfigSnapshot({
    defaults: {
      speech: {
        model_id: "speech-runtime",
        profile_id: TEXT_PROFILE_ID,
        provider_id: "fixture",
      },
      text: {
        model_id: "text-model",
        profile_id: TEXT_PROFILE_ID,
        provider_id: "fixture",
      },
    },
    profiles: [
      profile(TEXT_PROFILE_ID, "fixture", "fixture", [
        model("fixture", "text-model", ["text"], "fixture"),
        model("fixture", "speech-runtime", ["speech"], "fixture"),
      ]),
      profile(MEDIA_PROFILE_ID, "dashscope", "dashscope-media", [
        model("dashscope", "wan2.7-image", ["image"], "dashscope-media"),
        model("dashscope", "wan2.7-r2v-2026-06-12", ["video"], "dashscope-media"),
      ]),
      profile(WORKFLOW_PROFILE_ID, "runninghub", "runninghub", [
        model(
          "runninghub",
          "workflow-runtime",
          ["workflow", "image", "speech", "video"],
          "runninghub",
        ),
      ]),
    ],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });
  const characterBytes = new Uint8Array([1, 2, 3]);
  const productBytes = new Uint8Array([4, 5, 6]);
  const providerImageBytes = new Uint8Array([7, 8, 9]);
  const providerAudioBytes = new Uint8Array([10, 11, 12]);
  const providerVideoBytes = new Uint8Array([13, 14, 15]);
  const normalizedImageBytes = new Uint8Array([16, 17, 18]);
  const character = resource(1, characterBytes);
  const product = resource(2, productBytes);
  const providerImage = artifact(
    "art_01k00000000000000000000011",
    "image",
    providerImageBytes,
  );
  const providerAudio = artifact(
    "art_01k00000000000000000000012",
    "audio",
    providerAudioBytes,
  );
  const providerVideo = artifact(
    "art_01k00000000000000000000013",
    "video",
    providerVideoBytes,
  );
  const media = new Map([
    [character.id, { bytes: characterBytes, mediaType: "image/png" }],
    [product.id, { bytes: productBytes, mediaType: "image/png" }],
    [providerImage.id, { bytes: providerImageBytes, mediaType: "image/png" }],
    [providerAudio.id, { bytes: providerAudioBytes, mediaType: "audio/wav" }],
    [providerVideo.id, { bytes: providerVideoBytes, mediaType: "video/mp4" }],
  ]);
  const records: ArtifactRecord[] = [];
  const stored = new Map<string, Uint8Array>();
  const artifactManifest = new StandardArtifactManifestRegistry();
  const artifactStore = {
    get: async (_taskId: string, path: string) => stored.get(path),
    list: async () => records,
    put: vi.fn(async (request: {
      bytes: Uint8Array;
      kind: string;
      path: string;
      task_id: typeof TASK_ID;
    }) => {
      const record = {
        created_at: "2026-08-03T00:00:00.000Z",
        kind: request.kind,
        path: request.path,
        schema_version: 1,
        sha256: digest(request.bytes),
        size: request.bytes.byteLength,
        task_id: request.task_id,
      } as ArtifactRecord;
      records.push(record);
      stored.set(request.path, new Uint8Array(request.bytes));
      return record;
    }),
  };
  const calls: string[] = [];
  const imageProviderGenerate = vi.fn(async (_request: unknown) => ({
    artifact: providerImage,
    path: "providers/presenter.png",
    size: providerImageBytes.byteLength,
  }));
  const speechProviderSynthesize = vi.fn(async (_request: unknown) => ({
    artifact: providerAudio,
    path: "providers/narration.wav",
    probe: audioProbe,
    size: providerAudioBytes.byteLength,
  }));
  const videoProviderGenerate = vi.fn(async (_request: unknown) => ({
    artifact: providerVideo,
    path: "providers/video.mp4",
    probe: videoProbe,
    size: providerVideoBytes.byteLength,
  }));
  const generateImage = vi.fn(async (request: { selection: CapabilitySelection }) => {
    assertDirectCapability(snapshot, request.selection, "image");
    return imageProviderGenerate(request);
  });
  const synthesizeSpeech = vi.fn(async (request: { selection: CapabilitySelection }) => {
    assertDirectCapability(snapshot, request.selection, "speech");
    return speechProviderSynthesize(request);
  });
  const generateVideo = vi.fn(async (request: { selection: CapabilitySelection }) => {
    assertDirectCapability(snapshot, request.selection, "video");
    return videoProviderGenerate(request);
  });
  const submitWorkflow = vi.fn(async (request) => {
    calls.push(`submit:${String(request.parameters.operation)}`);
    return {
      adapter: { id: "runninghub", version: "1.0.0" },
      external_task_ref: `external-${String(request.parameters.operation)}`,
      schema_version: 1,
      submitted_at: "2026-08-03T00:00:00.000Z",
    };
  });
  const collectWorkflow = vi.fn(async ({ request }) => {
    calls.push(`collect:${String(request.parameters.operation)}`);
    if (options.abortCollect !== undefined) {
      options.abortCollect.abort();
      throw new DOMException("cancelled", "AbortError");
    }
    if (request.parameters.operation === "image") {
      return { artifact: providerImage, path: "providers/workflow.png", probe: imageProbe, size: 3 };
    }
    if (request.parameters.operation === "speech") {
      return { artifact: providerAudio, path: "providers/workflow.wav", probe: audioProbe, size: 3 };
    }
    return { artifact: providerVideo, path: "providers/workflow.mp4", probe: videoProbe, size: 3 };
  });
  const cancelWorkflow = vi.fn(async ({ request }) => {
    calls.push(`cancel:${String(request.parameters.operation)}`);
  });
  const standardServices = {
    assets: {
      cancelWorkflow,
      collectWorkflow,
      generateImage,
      generateVideo,
      submitWorkflow,
      synthesizeSpeech,
    },
    capabilities: {
      resolve: vi.fn(async (request) => ({
        adapter: { id: "runninghub", version: "1.0.0" },
        execution: "workflow",
        input_roles: ["first_frame", "driving_audio"],
        media_kind: request.media_kind,
        registry_identity: request.registry_identity,
        runninghub_eligible: true,
        selection: request.selection,
        supports_cancel: true,
      })),
    },
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    media: { probe: vi.fn(async (reference: ArtifactRef) => reference.kind === "audio" ? audioProbe : videoProbe) },
    persistence: { saveMetadata: vi.fn() },
    workspace: { prepare: vi.fn() },
  };
  const generateText = vi.fn(async () => ({
    adapter: { id: "fixture", version: "1.0.0" },
    diagnostics: [],
    response: "Generated product narration.",
    response_format: "text",
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }));
  const lease = {
    defaults: {
      text: {
        model_id: "text-model",
        profile_id: TEXT_PROFILE_ID,
        provider_id: "fixture",
      },
    },
    resolveText: vi.fn((selection: CapabilitySelection) => {
      assertDirectCapability(snapshot, selection, "text");
      return { generate: generateText };
    }),
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    videoInputRoles: vi.fn(() => ["first_frame", "driving_audio"] as const),
  };
  const dependencies = {
    artifactManifest,
    artifactStore: artifactStore as never,
    generationMedia: {
      async resolve(reference: ArtifactRef | ReturnType<typeof resource>) {
        const resolution = media.get(reference.id);
        if (resolution === undefined) throw new Error("missing media");
        return {
          bytes: new Uint8Array(resolution.bytes),
          displayName: reference.id,
          mediaType: resolution.mediaType,
          reference,
          size: resolution.bytes.byteLength,
        };
      },
    },
    imageNormalizer: {
      normalize: vi.fn(async () => new Uint8Array(normalizedImageBytes)),
    },
    ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
    media: standardServices.media as never,
    standardTaskServices: {
      create: () => ({
        definition: {},
        lease,
        services: standardServices,
        snapshot: lease.snapshot,
      }) as never,
    },
  };
  const factory = createUtilityDigitalHumanTaskServiceFactory(dependencies);
  return {
    artifactStore,
    calls,
    character,
    dependencies,
    factory,
    generateImage,
    generateText,
    generateVideo,
    imageProviderGenerate,
    lease,
    product,
    setCharacterMediaType(mediaType: string) {
      media.set(character.id, { bytes: characterBytes, mediaType });
    },
    standardServices,
    speechProviderSynthesize,
    synthesizeSpeech,
    videoProviderGenerate,
  };
}

function runtime(calls: string[]): PipelineStepRuntime {
  const refs = new Map<string, string>();
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: (key) => refs.get(key),
    registerExternalTaskRef: vi.fn(async (key, value) => {
      calls.push(`register:${key}`);
      refs.set(key, value);
    }),
    taskId: TASK_ID,
  };
}

function speech(mode: "direct" | "workflow") {
  return mode === "direct" ? {
    mode,
    reference_audio: null,
    selection: {
      model_id: "speech-runtime",
      profile_id: TEXT_PROFILE_ID,
      provider_id: "fixture",
    },
    speed: 1.2,
    voice_id: "zh-CN-YunjianNeural",
  } as const : {
    mode,
    reference_audio: null,
    selection: {
      model_id: "workflow-runtime",
      profile_id: WORKFLOW_PROFILE_ID,
      provider_id: "runninghub",
      workflow_id: "tts-index2",
    },
    speed: 1,
    voice_id: "reference",
  } as const;
}

describe("Utility Digital Human services", () => {
  it("routes product planning by its exact retained text profile", async () => {
    const harness = createHarness();
    const stagingSelection = {
      model_id: "text-model",
      profile_id: STAGING_TEXT_PROFILE_ID,
      provider_id: "fixture",
    } as const;
    const snapshot = createProviderConfigSnapshot({
      defaults: harness.lease.snapshot.defaults,
      profiles: [
        ...harness.lease.snapshot.profiles,
        {
          ...profile(STAGING_TEXT_PROFILE_ID, "fixture", "fixture", [
            model("fixture", "text-model", ["text"], "fixture"),
          ]),
          alias: "fixture Staging",
        },
      ],
      revision: 2,
      agent_defaults: {},
      schema_version: 6,
    });
    const resolveText = vi.fn((selection: CapabilitySelection) => {
      assertDirectCapability(snapshot, selection, "text");
      return { generate: harness.generateText };
    });
    const lease = {
      ...harness.lease,
      resolveText,
      snapshot,
      snapshot_id: snapshot.snapshot_id,
    };
    const factory = createUtilityDigitalHumanTaskServiceFactory({
      ...harness.dependencies,
      standardTaskServices: {
        create: (candidate) => ({
          definition: {},
          lease: candidate,
          services: harness.standardServices,
          snapshot: candidate.snapshot,
        }) as never,
      },
    });

    await expect(factory.create(lease as never).services.content.productScript({
      task_id: TASK_ID,
      max_output_tokens: 8_192,
      prompt: "DIGITAL_HUMAN_PRODUCT_SCRIPT_V1\nProduct",
      response_format: "text",
      selection: stagingSelection,
      temperature: 0,
    }, SIGNAL)).resolves.toBe("Generated product narration.");

    expect(resolveText).toHaveBeenCalledWith(stagingSelection);
    expect(harness.generateText).toHaveBeenCalledWith(
      expect.objectContaining({ selection: stagingSelection }),
      SIGNAL,
    );
  });

  it("resolves text lazily and binds one provider snapshot", async () => {
    const harness = createHarness();
    const context = harness.factory.create(harness.lease as never);
    expect(harness.lease.resolveText).not.toHaveBeenCalled();
    await expect(context.services.content.productScript({
      task_id: TASK_ID,
      max_output_tokens: 8_192,
      prompt: "DIGITAL_HUMAN_PRODUCT_SCRIPT_V1\nProduct",
      response_format: "text",
      selection: harness.lease.snapshot.defaults.text!,
      temperature: 0,
    }, SIGNAL)).resolves.toBe("Generated product narration.");
    expect(harness.generateText).toHaveBeenCalledWith(expect.objectContaining({ task_id: TASK_ID }), SIGNAL);
    expect(harness.lease.resolveText).toHaveBeenCalledOnce();
    expect(context.definition).toMatchObject({ id: "digital-human", version: "1.0.0" });
    expect(context.lease).toBe(harness.lease);
    expect(context.snapshot).toBe(harness.lease.snapshot);
  });

  it("publishes custom/direct image, direct speech, and direct R2V under exact intended identities", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease as never).services;
    const materialized = await services.assets.materializeCharacter({
      character: harness.character,
      output: intended.presenter,
      task_id: TASK_ID,
    }, SIGNAL);
    const presenter = await services.assets.composePresenter({
      character: harness.character,
      output: intended.presenter,
      parameters: { prompt_extend: false },
      product: harness.product,
      script: "Product narration.",
      selection: {
        model_id: "wan2.7-image",
        profile_id: MEDIA_PROFILE_ID,
        provider_id: "dashscope",
      },
      task_id: TASK_ID,
      user_direction: "Face camera.",
    }, SIGNAL, runtime(harness.calls));
    const narration = await services.assets.synthesizeSpeech({
      output: intended.narration,
      script: "Product narration.",
      speech: speech("direct"),
      task_id: TASK_ID,
    }, SIGNAL, runtime(harness.calls));
    const video = await services.assets.generateTalkingVideo({
      narration: narration.artifact,
      output: intended.video,
      parameters: { duration: 3 },
      presenter: presenter.artifact,
      selection: {
        model_id: "wan2.7-r2v-2026-06-12",
        profile_id: MEDIA_PROFILE_ID,
        provider_id: "dashscope",
      },
      task_id: TASK_ID,
      user_direction: "Face camera.",
    }, SIGNAL, runtime(harness.calls));

    expect(materialized).toMatchObject(intended.presenter);
    expect(presenter).toMatchObject(intended.presenter);
    expect(narration).toMatchObject(intended.narration);
    expect(video).toMatchObject(intended.video);
    expect(harness.generateImage.mock.calls[0]?.[0]).toMatchObject({
      inputs: [
        { kind: "reference_image", resource: harness.character },
        { kind: "reference_image", resource: harness.product },
      ],
    });
    expect(harness.synthesizeSpeech.mock.calls[0]?.[0]).toMatchObject({ format: "wav" });
    expect(harness.generateVideo.mock.calls[0]?.[0]).toMatchObject({
      inputs: [
        { kind: "first_frame", resource: presenter.artifact },
        { kind: "driving_audio", resource: narration.artifact },
      ],
    });
  });

  it("fails closed on wrong direct profiles before each provider call", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease as never).services;
    const wrongTextSelection = {
      model_id: "text-model",
      profile_id: MEDIA_PROFILE_ID,
      provider_id: "fixture",
    } as const;
    await expect(services.content.productScript({
      task_id: TASK_ID,
      max_output_tokens: 8_192,
      prompt: "DIGITAL_HUMAN_PRODUCT_SCRIPT_V1",
      response_format: "text",
      selection: wrongTextSelection,
      temperature: 0,
    }, SIGNAL)).rejects.toBeDefined();
    expect(harness.generateText).not.toHaveBeenCalled();

    await expect(services.assets.composePresenter({
      character: harness.character,
      output: intended.presenter,
      parameters: {},
      product: harness.product,
      script: "Narration.",
      selection: {
        model_id: "wan2.7-image",
        profile_id: TEXT_PROFILE_ID,
        provider_id: "dashscope",
      },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, runtime(harness.calls))).rejects.toBeDefined();
    expect(harness.imageProviderGenerate).not.toHaveBeenCalled();

    await expect(services.assets.synthesizeSpeech({
      output: intended.narration,
      script: "Narration.",
      speech: {
        ...speech("direct"),
        selection: {
          model_id: "speech-runtime",
          profile_id: MEDIA_PROFILE_ID,
          provider_id: "fixture",
        },
      },
      task_id: TASK_ID,
    }, SIGNAL, runtime(harness.calls))).rejects.toBeDefined();
    expect(harness.speechProviderSynthesize).not.toHaveBeenCalled();

    await expect(services.assets.generateTalkingVideo({
      narration: artifact(intended.narration.artifact.id, "audio", new Uint8Array([8])),
      output: intended.video,
      parameters: {},
      presenter: artifact(intended.presenter.artifact.id, "image", new Uint8Array([9])),
      selection: {
        model_id: "wan2.7-r2v-2026-06-12",
        profile_id: TEXT_PROFILE_ID,
        provider_id: "dashscope",
      },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, runtime(harness.calls))).rejects.toBeDefined();
    expect(harness.videoProviderGenerate).not.toHaveBeenCalled();
  });

  it("normalizes non-PNG custom characters before exact publication", async () => {
    const harness = createHarness();
    harness.setCharacterMediaType("image/webp");
    const services = harness.factory.create(harness.lease as never).services;

    const materialized = await services.assets.materializeCharacter({
      character: harness.character,
      output: intended.presenter,
      task_id: TASK_ID,
    }, SIGNAL);

    expect(harness.dependencies.imageNormalizer.normalize).toHaveBeenCalledWith({
      bytes: expect.any(Uint8Array),
      correlation_id: "correlation_01k00000000000000000000000",
      media_type: "image/webp",
      task_id: TASK_ID,
    }, SIGNAL);
    expect(materialized.artifact.digest).toBe(digest(new Uint8Array([16, 17, 18])));
    expect(materialized.path).toBe("images/presenter.png");
  });

  it("rebinds the exact persisted final video before probing after restart", async () => {
    const harness = createHarness();
    const bytes = new Uint8Array([21, 22, 23]);
    const finalVideo = artifact(intended.video.artifact.id, "video", bytes);
    await harness.artifactStore.put({
      bytes,
      kind: "video",
      path: intended.video.path,
      task_id: TASK_ID,
    });
    expect(harness.dependencies.artifactManifest.resolve(finalVideo)).toBeUndefined();

    const services = harness.factory.create(harness.lease as never).services;
    await services.media.probe(finalVideo, SIGNAL);

    expect(harness.dependencies.artifactManifest.resolve(finalVideo)).toMatchObject({
      kind: "video",
      path: "video/final.mp4",
      sha256: finalVideo.digest,
      task_id: TASK_ID,
    });
  });

  it("registers every workflow submission before collection and republishes exact kinds", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease as never).services;
    const stepRuntime = runtime(harness.calls);
    const presenter = await services.assets.composePresenter({
      character: harness.character,
      output: intended.presenter,
      parameters: {},
      product: harness.product,
      script: "Product narration.",
      selection: {
        model_id: "workflow-runtime",
        profile_id: WORKFLOW_PROFILE_ID,
        provider_id: "runninghub",
        workflow_id: "digital-customize",
      },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, stepRuntime);
    const narration = await services.assets.synthesizeSpeech({
      output: intended.narration,
      script: "Product narration.",
      speech: speech("workflow"),
      task_id: TASK_ID,
    }, SIGNAL, stepRuntime);
    await services.assets.generateTalkingVideo({
      narration: narration.artifact,
      output: intended.video,
      parameters: {},
      presenter: presenter.artifact,
      selection: {
        model_id: "workflow-runtime",
        profile_id: WORKFLOW_PROFILE_ID,
        provider_id: "runninghub",
        workflow_id: "digital-combination",
      },
      task_id: TASK_ID,
      user_direction: "",
    }, SIGNAL, stepRuntime);

    expect(harness.calls).toEqual([
      "submit:image", "register:digital-human.presenter", "collect:image",
      "submit:speech", "register:digital-human.narration", "collect:speech",
      "submit:video", "register:digital-human.video", "collect:video",
    ]);
  });

  it("cancels a registered workflow on abort and rejects stale standard task context", async () => {
    const controller = new AbortController();
    const harness = createHarness({ abortCollect: controller });
    const context = harness.factory.create(harness.lease as never);
    const presenter = artifact(intended.presenter.artifact.id, "image", new Uint8Array([9]));
    const narration = artifact(intended.narration.artifact.id, "audio", new Uint8Array([8]));
    await expect(context.services.assets.generateTalkingVideo({
      narration,
      output: intended.video,
      parameters: {},
      presenter,
      selection: {
        model_id: "workflow-runtime",
        profile_id: WORKFLOW_PROFILE_ID,
        provider_id: "runninghub",
        workflow_id: "digital-combination",
      },
      task_id: TASK_ID,
      user_direction: "",
    }, controller.signal, runtime(harness.calls))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(harness.calls).toContain("cancel:video");

    const stale = createHarness();
    const otherLease = { ...stale.lease };
    const staleFactory = createUtilityDigitalHumanTaskServiceFactory({
      ...stale.dependencies,
      standardTaskServices: {
        create: () => ({
          definition: {},
          lease: otherLease,
          services: stale.standardServices,
          snapshot: stale.lease.snapshot,
        }) as never,
      },
    });
    expect(() => staleFactory.create(stale.lease as never)).toThrow(
      /task context is invalid/i,
    );
  });
});


it("preflights exact audio-driving roles without invoking any provider", async () => {
  const h = createHarness(), services = h.factory.create(h.lease as never).services;
  const selection = { model_id: "wan2.7-r2v-2026-06-12", profile_id: MEDIA_PROFILE_ID, provider_id: "dashscope" };
  await expect(services.capabilities.validateVideo(selection, SIGNAL)).resolves.toBeUndefined();
  expect(h.lease.videoInputRoles).toHaveBeenCalledWith(selection);
  h.lease.videoInputRoles.mockReturnValue(["first_frame"] as never);
  await expect(services.capabilities.validateVideo(selection, SIGNAL)).rejects.toMatchObject({ code: "CONFIG_MISSING" });
  const workflow = { model_id: "workflow-runtime", profile_id: WORKFLOW_PROFILE_ID, provider_id: "runninghub", workflow_id: "talking-video" };
  await expect(services.capabilities.validateVideo(workflow, SIGNAL)).resolves.toBeUndefined();
  h.standardServices.capabilities.resolve.mockImplementation(async request => ({
    adapter: { id: "runninghub", version: "1.0.0" }, execution: "workflow", input_roles: ["first_frame"],
    media_kind: request.media_kind, registry_identity: request.registry_identity, runninghub_eligible: true,
    selection: request.selection, supports_cancel: true,
  }));
  await expect(services.capabilities.validateVideo(workflow, SIGNAL)).rejects.toMatchObject({ code: "CONFIG_MISSING" });
  expect(h.generateText).not.toHaveBeenCalled();
  expect(h.generateImage).not.toHaveBeenCalled();
  expect(h.synthesizeSpeech).not.toHaveBeenCalled();
  expect(h.generateVideo).not.toHaveBeenCalled();
});
