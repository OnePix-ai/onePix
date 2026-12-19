import { createHash } from "node:crypto";

import type { PipelineStepRuntime } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRecord,
} from "@onepix/domain";
import { normalizeProbe } from "@onepix/media";
import {
  ProviderOperationError,
  type ModelDescriptor,
  type ProviderRegistryLease,
  type WorkflowDescriptor,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import {
  createImageToVideoIntendedVideo,
  type ImageToVideoGenerationRequest,
  type StandardServices,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import { createUtilityImageToVideoTaskServiceFactory } from
  "../src/utility/image-to-video/services.js";
import type { UtilityWorkflowCatalog } from
  "../src/utility/provider/workflow-catalog.js";
import { StandardArtifactManifestRegistry } from
  "../src/utility/standard/media-service.js";

const TASK_ID = "task_01k00000000000000000000000" as const;
const SIGNAL = new AbortController().signal;
const DIRECT_PROFILE_ID = "provider_profile_01j00000000000000000000000";
const WORKFLOW_PROFILE_ID = "provider_profile_01j00000000000000000000001";
const STAGING_PROFILE_ID = "provider_profile_01j00000000000000000000002";
const DIRECT_SELECTION = {
  model_id: "wan2.7-i2v-2026-04-25",
  profile_id: DIRECT_PROFILE_ID,
  provider_id: "dashscope",
};
const R2V_SELECTION = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: DIRECT_PROFILE_ID,
  provider_id: "dashscope",
};
const WORKFLOW_SELECTION = {
  model_id: "workflow-runtime",
  profile_id: WORKFLOW_PROFILE_ID,
  provider_id: "runninghub",
  workflow_id: "i2v-ltx2",
};

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const FIRST_BYTES = new Uint8Array([1, 2, 3]);
const IGNORED_BYTES = new Uint8Array([4, 5, 6]);
const VIDEO_BYTES = new Uint8Array([7, 8, 9, 10]);
const FIRST_IMAGE = resource(1, FIRST_BYTES);
const IGNORED_IMAGE = resource(2, IGNORED_BYTES);
const CANDIDATE = artifact(
  `art_${"0".repeat(24)}ca`,
  "video",
  VIDEO_BYTES,
);
const intended = createImageToVideoIntendedVideo(TASK_ID);
const VIDEO_PROBE = normalizeProbe({
  format: { duration: "4.2", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [{
    codec_name: "h264",
    codec_type: "video",
    height: 720,
    index: 0,
    pix_fmt: "yuv420p",
    r_frame_rate: "30/1",
    width: 1_280,
  }],
});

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
  taskId = TASK_ID,
) {
  return artifactRefSchema.parse({
    digest: digest(bytes),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

const adapter = { id: "dashscope-media", version: "1.0.0" } as const;
const directModel: ModelDescriptor = {
  adapter,
  capabilities: ["video"],
  input_modalities: ["text", "image", "video", "audio"],
  model_id: DIRECT_SELECTION.model_id,
  output_modalities: ["video"],
  parameter_schema: {},
  provider_id: DIRECT_SELECTION.provider_id,
  verified: true,
  version: "2026-04-25",
};
const r2vModel: ModelDescriptor = {
  ...directModel,
  model_id: R2V_SELECTION.model_id,
  version: "2026-06-12",
};

function workflowDescriptor(supportsCancel = true): WorkflowDescriptor {
  return {
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["video"],
    digest: "b".repeat(64),
    display_name: "I2V LTX2",
    model_id: WORKFLOW_SELECTION.model_id,
    parameter_schema: {},
    provider_id: WORKFLOW_SELECTION.provider_id,
    supports_cancel: supportsCancel,
    version: "1.0.0",
    workflow_id: WORKFLOW_SELECTION.workflow_id,
  };
}

function workflowCatalog(descriptor: WorkflowDescriptor): UtilityWorkflowCatalog {
  const mapping: RunningHubWorkflowBundle = {
    descriptor,
    inputs: [
      {
        input_field: "image",
        media_kind: "image",
        node_id: "1",
        parameter: "image",
        required: true,
        source: "resource",
      },
      {
        input_field: "prompt",
        node_id: "2",
        parameter: "prompt",
        required: true,
        source: "parameter",
      },
    ],
    kind: "runninghub",
    outputs: [{ media_kind: "video", node_id: "3", output: "video" }],
    provider_digest: "c".repeat(64),
    remote_workflow_ref: "123456",
    source_sha256: "d".repeat(64),
    source_workflow_digest: "e".repeat(64),
  };
  return {
    comfyUiBundles: [],
    entries: [],
    runningHubMappings: [mapping],
    runningHubSources: [],
  };
}

function createHarness(options: {
  abortCollect?: AbortController;
  supportsCancel?: boolean;
  happyWan?: boolean;
  allR2vRoles?: boolean;
} = {}) {
  const descriptor = workflowDescriptor(options.supportsCancel ?? true);
  const happyModel = { ...directModel, model_id: "happywan" };
  const snapshot = createProviderConfigSnapshot({
    defaults: {},
    profiles: [{
      adapter,
      alias: "Production",
      config: {},
      credential_kind: "bearer",
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "DashScope Direct Media",
      enabled: true,
      endpoint: {
        kind: "https",
        origin: "https://dashscope.aliyuncs.com",
        proxy: null,
      },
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
      models: [directModel, r2vModel, ...(options.happyWan ? [happyModel] : [])],
      profile_id: DIRECT_PROFILE_ID,
      provider_id: "dashscope",
      result_origins: ["https://dashscope-result.example"],
      template_id: "dashscope-media",
      template_version: 1,
    }],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });
  const records: ArtifactRecord[] = [{
    created_at: "2026-08-03T00:00:00.000Z",
    kind: "video",
    path: "providers/candidate.mp4",
    schema_version: 1,
    sha256: CANDIDATE.digest,
    size: VIDEO_BYTES.byteLength,
    task_id: TASK_ID,
  }];
  const stored = new Map<string, Uint8Array>([
    ["providers/candidate.mp4", VIDEO_BYTES],
  ]);
  const artifactManifest = new StandardArtifactManifestRegistry();
  const artifactStore = {
    get: vi.fn(async (_taskId: string, path: string) => stored.get(path)),
    list: vi.fn(async () => records),
    put: vi.fn(async (request: {
      bytes: Uint8Array;
      kind: string;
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
      } as ArtifactRecord;
      records.push(record);
      stored.set(record.path, new Uint8Array(request.bytes));
      return record;
    }),
  };
  const resourceMedia = new Map([
    [FIRST_IMAGE.id, { bytes: FIRST_BYTES, mediaType: "image/png" }],
    [IGNORED_IMAGE.id, { bytes: IGNORED_BYTES, mediaType: "image/webp" }],
  ]);
  const generationMedia = {
    resolve: vi.fn(async (reference: typeof FIRST_IMAGE | typeof CANDIDATE) => {
      if (!("kind" in reference)) {
        const value = resourceMedia.get(reference.id);
        if (value === undefined) throw new Error("missing resource");
        return {
          bytes: new Uint8Array(value.bytes),
          displayName: reference.id,
          mediaType: value.mediaType,
          reference,
          size: value.bytes.byteLength,
        };
      }
      if (artifactManifest.resolve(reference) === undefined) {
        throw new Error("artifact is not rebound");
      }
      return {
        bytes: VIDEO_BYTES,
        displayName: "candidate.mp4",
        mediaType: "video/mp4",
        reference,
        size: VIDEO_BYTES.byteLength,
      };
    }),
  };
  const generateVideo = vi.fn<StandardServices["assets"]["generateVideo"]>(async () => ({
    artifact: CANDIDATE,
    path: "providers/candidate.mp4",
    probe: VIDEO_PROBE,
    size: VIDEO_BYTES.byteLength,
  }));
  const calls: string[] = [];
  const submitWorkflow = vi.fn<StandardServices["assets"]["submitWorkflow"]>(async () => {
    calls.push("submit");
    return {
      adapter: descriptor.adapter,
      external_task_ref: "external-i2v",
      schema_version: 1,
      submitted_at: "2026-08-03T00:00:00.000Z",
    };
  });
  const collectWorkflow = vi.fn<StandardServices["assets"]["collectWorkflow"]>(async () => {
    calls.push("collect");
    if (options.abortCollect !== undefined) {
      options.abortCollect.abort();
      throw new DOMException("cancelled", "AbortError");
    }
    return {
      artifact: CANDIDATE,
      path: "providers/candidate.mp4",
      probe: VIDEO_PROBE,
      size: VIDEO_BYTES.byteLength,
    };
  });
  const cancelWorkflow = vi.fn<StandardServices["assets"]["cancelWorkflow"]>(async () => {
    calls.push("cancel");
  });
  const standardServices = {
    assets: {
      cancelWorkflow,
      collectWorkflow,
      generateVideo,
      submitWorkflow,
    },
    capabilities: {
      resolve: vi.fn(async () => ({
        adapter: descriptor.adapter,
        execution: "workflow",
        media_kind: "video",
        registry_identity: descriptor.workflow_id,
        runninghub_eligible: true,
        selection: WORKFLOW_SELECTION,
        supports_cancel: descriptor.supports_cancel,
      })),
    },
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    persistence: { saveMetadata: vi.fn() },
    workspace: { prepare: vi.fn() },
  };
  const unsupported = () => { throw new Error("unused"); };
  const lease = {
    catalog: [
      ...(options.happyWan ? [{ alias: "Production", model: happyModel, profile_id: DIRECT_PROFILE_ID }] : []),
      { alias: "Production", model: r2vModel, profile_id: DIRECT_PROFILE_ID },
      { alias: "Production", model: directModel, profile_id: DIRECT_PROFILE_ID },
    ],
    defaults: {},
    release() {},
    resolveImage: unsupported,
    resolveSpeech: unsupported,
    resolveText: unsupported,
    resolveVideo: vi.fn(() => ({ generate: vi.fn() })),
    resolveVision: unsupported,
    resolveWorkflow: unsupported,
    retain() { return lease; },
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    videoInputRoles(selection: { model_id: string }) {
      if (selection.model_id === "happywan") return ["first_frame","last_frame","reference_image","reference_video","reference_audio"];
      if (options.allR2vRoles && selection.model_id === R2V_SELECTION.model_id) return ["first_frame","reference_image","reference_video","reference_audio"];
      return selection.model_id === DIRECT_SELECTION.model_id
        ? ["first_frame" as const]
        : ["first_frame" as const, "reference_video" as const];
    },
    workflow_catalog: [{
      alias: "Production",
      profile_id: WORKFLOW_PROFILE_ID,
      workflow: descriptor,
    }],
  } as unknown as ProviderRegistryLease;
  const dependencies = {
    artifactManifest,
    artifactStore: artifactStore as never,
    generationMedia: generationMedia as never,
    media: { probe: vi.fn(async () => VIDEO_PROBE) },
    standardTaskServices: {
      create: () => ({
        definition: {},
        lease,
        services: standardServices,
        snapshot,
      }) as never,
    },
    workflows: workflowCatalog(descriptor),
  };
  const factory = createUtilityImageToVideoTaskServiceFactory(dependencies);
  return {
    artifactManifest,
    artifactStore,
    calls,
    cancelWorkflow,
    collectWorkflow,
    dependencies,
    factory,
    generateVideo,
    generationMedia,
    lease,
    media: dependencies.media,
    records,
    resourceMedia,
    standardServices,
    submitWorkflow,
  };
}

function generationRequest(
  source: "direct" | "workflow" = "direct",
): ImageToVideoGenerationRequest {
  return {
    first_frame: FIRST_IMAGE,
    height: 720,
    parameters: { duration_seconds: 4 },
    prompt: "Slow camera push-in",
    selection: source === "direct"
      ? DIRECT_SELECTION
      : WORKFLOW_SELECTION,
    source,
    task_id: TASK_ID,
    width: 1_280,
  };
}

function runtime(initialRef?: string): PipelineStepRuntime {
  const refs = new Map<string, string>();
  if (initialRef !== undefined) refs.set("image-to-video.video", initialRef);
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: (key) => refs.get(key),
    registerExternalTaskRef: vi.fn(async (key, value) => {
      refs.set(key, value);
    }),
    taskId: TASK_ID,
  };
}

describe("Utility Image-to-Video services", () => {
  it("routes two same-provider models by exact profile before provider I/O", async () => {
    const harness = createHarness();
    const duplicateLease = {
      ...harness.lease,
      catalog: [
        ...harness.lease.catalog,
        { alias: "Staging", model: directModel, profile_id: STAGING_PROFILE_ID },
      ],
    } as unknown as ProviderRegistryLease;
    const factory = createUtilityImageToVideoTaskServiceFactory({
      ...harness.dependencies,
      standardTaskServices: {
        create: (candidate: ProviderRegistryLease) => ({
          definition: {},
          lease: candidate,
          services: harness.standardServices,
          snapshot: candidate.snapshot,
        }) as never,
      },
    });
    const services = factory.create(duplicateLease).services;

    await expect(services.capabilities.resolve({
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      selection: DIRECT_SELECTION,
      source: "direct",
    });
    await expect(services.capabilities.resolve({
      selection: { ...DIRECT_SELECTION, profile_id: STAGING_PROFILE_ID },
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      selection: { ...DIRECT_SELECTION, profile_id: STAGING_PROFILE_ID },
      source: "direct",
    });
    await expect(services.generation.generate({
      ...generationRequest("direct"),
      selection: {
        ...DIRECT_SELECTION,
        profile_id: "provider_profile_01j00000000000000000000999",
      },
    }, SIGNAL, runtime())).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    expect(harness.generateVideo).not.toHaveBeenCalled();
  });

  it("binds exact direct/workflow capabilities and one provider snapshot", async () => {
    const harness = createHarness();
    const context = harness.factory.create(harness.lease);
    expect(context.definition).toMatchObject({ id: "image-to-video", version: "1.0.0" });
    expect(context.lease).toBe(harness.lease);
    expect(context.snapshot).toBe(harness.lease.snapshot);
    await expect(context.services.capabilities.resolve({
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({ selection: DIRECT_SELECTION, source: "direct" });
    await expect(context.services.capabilities.resolve({
      selection: WORKFLOW_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({ selection: WORKFLOW_SELECTION, source: "workflow" });
    await expect(context.services.capabilities.resolve({
      selection: R2V_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "CONFIG_MISSING" });

    const otherLease = { ...harness.lease };
    const staleFactory = createUtilityImageToVideoTaskServiceFactory({
      ...harness.dependencies,
      standardTaskServices: {
        create: () => ({
          definition: {},
          lease: otherLease,
          services: harness.standardServices,
          snapshot: harness.lease.snapshot,
        }) as never,
      },
    });
    expect(() => staleFactory.create(harness.lease)).toThrow(/task context is invalid/i);
  });

  it("validates every selected resource as an allowed image", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    await services.media.assertImage({ resource: FIRST_IMAGE, task_id: TASK_ID }, SIGNAL);
    await services.media.assertImage({ resource: IGNORED_IMAGE, task_id: TASK_ID }, SIGNAL);
    expect(harness.generationMedia.resolve.mock.calls.map(([value]) => value)).toEqual([
      FIRST_IMAGE,
      IGNORED_IMAGE,
    ]);

    harness.resourceMedia.set(IGNORED_IMAGE.id, {
      bytes: IGNORED_BYTES,
      mediaType: "video/mp4",
    });
    await expect(services.media.assertImage({
      resource: IGNORED_IMAGE,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
  });

  it("sends one exact direct first-frame request with restart-stable correlation", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    await expect(services.generation.generate(
      generationRequest("direct"), SIGNAL, runtime(),
    )).resolves.toEqual(CANDIDATE);
    await services.generation.generate(generationRequest("direct"), SIGNAL, runtime());

    expect(harness.generateVideo.mock.calls[0]?.[0]).toMatchObject({
      height: 720,
      inputs: [{ kind: "first_frame", resource: FIRST_IMAGE }],
      parameters: { duration_seconds: 4 },
      prompt: "Slow camera push-in",
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
      width: 1_280,
    });
    expect(JSON.stringify(harness.generateVideo.mock.calls)).not.toContain(IGNORED_IMAGE.id);
    expect(harness.generateVideo.mock.calls[0]?.[0].correlation_id)
      .toBe(harness.generateVideo.mock.calls[1]?.[0].correlation_id);
  });

  it("registers workflow submission before collect and reuses it on resume", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    const firstRuntime = runtime();
    await services.generation.generate(
      generationRequest("workflow"), SIGNAL, firstRuntime,
    );
    expect(harness.calls).toEqual(["submit", "collect"]);
    expect(firstRuntime.registerExternalTaskRef).toHaveBeenCalledWith(
      "image-to-video.video",
      "external-i2v",
    );
    const workflowRequest = harness.submitWorkflow.mock.calls[0]?.[0];
    expect(workflowRequest).toMatchObject({
      artifacts: [],
      parameters: {
        duration_seconds: 4,
        height: 720,
        operation: "video",
        prompt: "Slow camera push-in",
        width: 1_280,
      },
      resources: [FIRST_IMAGE],
      selection: WORKFLOW_SELECTION,
    });
    expect(JSON.stringify(workflowRequest)).not.toContain(IGNORED_IMAGE.id);

    const recovered = createHarness();
    await recovered.factory.create(recovered.lease).services.generation.generate(
      generationRequest("workflow"), SIGNAL, runtime("external-i2v"),
    );
    expect(recovered.submitWorkflow).not.toHaveBeenCalled();
    expect(recovered.collectWorkflow.mock.calls[0]?.[0]).toMatchObject({
      external_task_ref: "external-i2v",
    });
  });

  it("cancels only a registered workflow whose descriptor supports cancellation", async () => {
    const controller = new AbortController();
    const cancellable = createHarness({ abortCollect: controller });
    await expect(cancellable.factory.create(cancellable.lease).services.generation.generate(
      generationRequest("workflow"), controller.signal, runtime(),
    )).rejects.toMatchObject({ name: "AbortError" });
    expect(cancellable.cancelWorkflow).toHaveBeenCalledOnce();

    const unsupportedController = new AbortController();
    const unsupported = createHarness({
      abortCollect: unsupportedController,
      supportsCancel: false,
    });
    await expect(unsupported.factory.create(unsupported.lease).services.generation.generate(
      generationRequest("workflow"), unsupportedController.signal, runtime(),
    )).rejects.toMatchObject({ name: "AbortError" });
    expect(unsupported.cancelWorkflow).not.toHaveBeenCalled();

    const preCancelled = createHarness();
    const preController = new AbortController();
    preController.abort();
    await expect(preCancelled.factory.create(preCancelled.lease).services.generation.generate(
      generationRequest("workflow"), preController.signal, runtime(),
    )).rejects.toMatchObject({ name: "AbortError" });
    expect(preCancelled.submitWorkflow).not.toHaveBeenCalled();
  });

  it("cancels a newly submitted workflow when external-ref persistence fails", async () => {
    const harness = createHarness();
    const failingRuntime = runtime();
    vi.mocked(failingRuntime.registerExternalTaskRef).mockRejectedValueOnce(
      new Error("checkpoint unavailable"),
    );
    await expect(harness.factory.create(harness.lease).services.generation.generate(
      generationRequest("workflow"), SIGNAL, failingRuntime,
    )).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(harness.submitWorkflow).toHaveBeenCalledOnce();
    expect(harness.collectWorkflow).not.toHaveBeenCalled();
    expect(harness.cancelWorkflow).toHaveBeenCalledOnce();
  });

  it("republishes and probes exact candidate bytes after rebuilding the manifest", async () => {
    const harness = createHarness();
    expect(harness.artifactManifest.resolve(CANDIDATE)).toBeUndefined();
    const publication = await harness.factory.create(harness.lease).services.media.publishFinal({
      candidate: CANDIDATE,
      output: intended,
      task_id: TASK_ID,
    }, SIGNAL);

    expect(publication).toEqual({
      artifact: {
        ...intended.artifact,
        digest: CANDIDATE.digest,
      },
      path: intended.path,
      probe: VIDEO_PROBE,
      size: VIDEO_BYTES.byteLength,
    });
    expect(harness.artifactManifest.resolve(CANDIDATE)).toMatchObject({
      path: "providers/candidate.mp4",
    });
    expect(harness.artifactStore.put).toHaveBeenCalledWith({
      bytes: VIDEO_BYTES,
      kind: "video",
      path: "video/final.mp4",
      task_id: TASK_ID,
    });
    expect(harness.media.probe).toHaveBeenCalledWith(
      publication.artifact,
      SIGNAL,
      "provider-output",
    );
  });

  it("persists the original 4K provider dimensions and HDR pixel format on publication", async () => {
    const harness = createHarness();
    const probe = { ...VIDEO_PROBE, streams: [{ codec_name: "hevc", codec_type: "video" as const,
      width: 4096, height: 2160, pixel_format: "yuv420p10le" }] };
    harness.media.probe.mockResolvedValueOnce(probe);
    const publication = await harness.factory.create(harness.lease).services.media.publishFinal({
      candidate: CANDIDATE, output: intended, task_id: TASK_ID,
    }, SIGNAL);
    expect(publication.probe).toEqual(probe);
  });

  it("rejects an artifact-store acknowledgement without persisted final bytes", async () => {
    const harness = createHarness();
    harness.artifactStore.put.mockResolvedValueOnce({
      created_at: "2026-08-03T00:00:00.000Z",
      kind: "video",
      path: intended.path,
      schema_version: 1,
      sha256: CANDIDATE.digest,
      size: VIDEO_BYTES.byteLength,
      task_id: TASK_ID,
    });
    await expect(harness.factory.create(harness.lease).services.media.publishFinal({
      candidate: CANDIDATE,
      output: intended,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(harness.media.probe).not.toHaveBeenCalled();
  });

  it("rejects malformed provider output and sanitizes provider failures", async () => {
    const harness = createHarness();
    harness.generateVideo.mockResolvedValueOnce({
      artifact: artifact(`art_${"0".repeat(24)}xx`, "image", VIDEO_BYTES),
      path: "providers/not-video.png",
      size: VIDEO_BYTES.byteLength,
    } as never);
    await expect(harness.factory.create(harness.lease).services.generation.generate(
      generationRequest("direct"), SIGNAL, runtime(),
    )).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    harness.generateVideo.mockResolvedValueOnce([
      { artifact: CANDIDATE },
      { artifact: CANDIDATE },
    ] as never);
    await expect(harness.factory.create(harness.lease).services.generation.generate(
      generationRequest("direct"), SIGNAL, runtime(),
    )).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    harness.generateVideo.mockRejectedValueOnce(new ProviderOperationError({
      adapter,
      code: "AUTHENTICATION_FAILED",
      correlation_id: `correlation_${"f".repeat(26)}`,
      detail: "token rejected",
      model_id: DIRECT_SELECTION.model_id,
      phase: "submit",
      provider_id: DIRECT_SELECTION.provider_id,
      retryable: false,
    }));
    const error = await harness.factory.create(harness.lease).services.generation.generate(
      generationRequest("direct"), SIGNAL, runtime(),
    ).catch((value) => value);
    expect(error).toMatchObject({ code: "AUTH_FAILED", retryable: false });
    expect(JSON.stringify(error)).not.toContain("token rejected");
  });
});

it("passes HappyWan mixed media to the direct provider in authored order and retains the returned frame", async () => {
  const fixture = createHarness({happyWan:true});
  const services = fixture.factory.create(fixture.lease).services;
  const selection = {...DIRECT_SELECTION,model_id:"happywan"};
  const last_frame = artifact(`art_${"0".repeat(24)}lf`, "image", FIRST_BYTES);
  fixture.generateVideo.mockResolvedValueOnce({artifact:CANDIDATE,probe:VIDEO_PROBE,size:4,path:"providers/output.mov",last_frame});
  const media = [{kind:"reference_video" as const,url:"https://public.example/clip.mp4"},
    {kind:"reference_image" as const,resource:FIRST_IMAGE}];
  const { first_frame: _ignored, ...base } = generationRequest();
  const parameters = { reference_task_type:"edit", ratio:"adaptive", duration:-1, output_format:"mov", return_last_frame:true };
  await expect(services.generation.generate({...base, prompt:"", selection, media, parameters}, SIGNAL, runtime()))
    .resolves.toEqual({artifact:CANDIDATE,last_frame});
  expect(fixture.generateVideo).toHaveBeenCalledWith(expect.objectContaining({
    inputs:[],source_media:media,selection,parameters:{resolution:"1080P",...parameters},prompt:"",
  }), SIGNAL, {dimensions:"provider"});
  expect(fixture.submitWorkflow).not.toHaveBeenCalled();
});

it("only saves a MOV final when the recovered provider candidate has the matching container", async () => {
  const fixture = createHarness();
  const services = fixture.factory.create(fixture.lease).services;
  const output = createImageToVideoIntendedVideo(TASK_ID,"mov");
  const request = { candidate: CANDIDATE, output, task_id:TASK_ID };
  await expect(services.media.publishFinal(request,SIGNAL)).rejects.toMatchObject({code:"WORKFLOW_FAILED"});
  expect(fixture.artifactStore.put).not.toHaveBeenCalled();
  fixture.generationMedia.resolve.mockResolvedValueOnce({bytes:VIDEO_BYTES,displayName:"candidate.mov",mediaType:"video/quicktime",reference:CANDIDATE,size:VIDEO_BYTES.length});
  const final = await services.media.publishFinal(request,SIGNAL);
  expect(final).toMatchObject({path:"video/final.mov",probe:VIDEO_PROBE,artifact:{digest:CANDIDATE.digest}});
  expect(fixture.artifactStore.put).toHaveBeenCalledWith({bytes:VIDEO_BYTES,kind:"video",path:"video/final.mov",task_id:TASK_ID});
});

it("binds exact authorized Agent media into the stage task before validating the pipeline context", async () => {
  const owner = "task_01k00000000000000000000001";
  const source = resourceRefSchema.parse({...FIRST_IMAGE,task_id:owner});
  const input = {schema_version:2 as const, selection:{...DIRECT_SELECTION,model_id:"happywan"},prompt:"",images:[], parameters:{},
    height:720 as const,width:1280 as const,media:[{kind:"reference_image" as const,resource:source},{kind:"reference_audio" as const,url:"https://media.example.test/song.mp3"}]};
  const f = createHarness();
  const bind = vi.fn(async () => ({ ...input, media:[{kind:"reference_image" as const,resource:FIRST_IMAGE},input.media[1]!] }));
  const factory = createUtilityImageToVideoTaskServiceFactory({...f.dependencies, bindCreationInput:bind});
  const context = await factory.create(f.lease).definition.createContext(input,{taskId:TASK_ID, emitProgress:async()=>{}});
  expect(bind).toHaveBeenCalledWith(input,TASK_ID);
  expect(context.input.media).toEqual([{kind:"reference_image",resource:FIRST_IMAGE},input.media[1]]);
});

it("sends Wan2.7 ordered video with its own parameters and matching wire role", async () => {
  const fixture = createHarness({allR2vRoles:true});
  const services = fixture.factory.create(fixture.lease).services;
  const media = [{ kind: "reference_video" as const, url: "https://media.example.test/original.mov" }];
  const { first_frame: _first, ...base } = generationRequest();
  const parameters = { duration: 6, resolution: "720P" };
  await services.generation.generate({ ...base, selection:R2V_SELECTION, media, parameters }, SIGNAL, runtime());
  expect(fixture.generateVideo).toHaveBeenCalledWith(expect.objectContaining({
    inputs: [], source_media: media, parameters, selection: R2V_SELECTION,
  }), SIGNAL, {dimensions:"provider"});
});
