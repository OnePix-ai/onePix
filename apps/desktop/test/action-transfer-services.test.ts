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
  createActionTransferIntendedVideo,
  type ActionTransferGenerationRequest,
  type StandardServices,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

import { createUtilityActionTransferTaskServiceFactory } from
  "../src/utility/action-transfer/services.js";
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
  model_id: "wan2.7-videoedit",
  profile_id: DIRECT_PROFILE_ID,
  provider_id: "dashscope",
};
const WORKFLOW_SELECTION = {
  model_id: "workflow-runtime",
  profile_id: WORKFLOW_PROFILE_ID,
  provider_id: "runninghub",
  workflow_id: "af-motion-transfer",
};

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const IMAGE_BYTES = new Uint8Array([1, 2, 3]);
const REFERENCE_BYTES = new Uint8Array([4, 5, 6, 7]);
const VIDEO_BYTES = new Uint8Array([8, 9, 10, 11]);
const CHARACTER_IMAGE = resource(1, IMAGE_BYTES);
const REFERENCE_VIDEO = resource(2, REFERENCE_BYTES);
const CANDIDATE = artifact(`art_${"0".repeat(24)}ca`, "video", VIDEO_BYTES);
const intended = createActionTransferIntendedVideo(TASK_ID);

function videoProbe(duration = 30.9) {
  return normalizeProbe({
    format: { duration: String(duration), format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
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
}

function resource(index: number, bytes: Uint8Array, taskId: string = TASK_ID) {
  return resourceRefSchema.parse({
    digest: digest(bytes),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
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
  input_modalities: ["text", "image", "video"],
  model_id: DIRECT_SELECTION.model_id,
  output_modalities: ["video"],
  parameter_schema: {
    properties: {
      duration: { enum: [0, 2, 5, 10], type: "integer" },
    },
    type: "object",
  },
  provider_id: DIRECT_SELECTION.provider_id,
  verified: true,
  version: "2026-07-01",
};

function workflowDescriptor(supportsCancel = true): WorkflowDescriptor {
  return {
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["video"],
    digest: "b".repeat(64),
    display_name: "Action Motion Transfer",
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
        input_field: "video",
        media_kind: "video",
        node_id: "1",
        parameter: "video",
        required: true,
        source: "resource",
      },
      {
        input_field: "image",
        media_kind: "image",
        node_id: "2",
        parameter: "image",
        required: true,
        source: "resource",
      },
      {
        input_field: "prompt",
        node_id: "3",
        parameter: "prompt",
        required: true,
        source: "parameter",
      },
      {
        input_field: "second",
        node_id: "4",
        parameter: "second",
        required: true,
        source: "parameter",
      },
    ],
    kind: "runninghub",
    outputs: [{ media_kind: "video", node_id: "5", output: "video" }],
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
} = {}) {
  const descriptor = workflowDescriptor(options.supportsCancel ?? true);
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
      models: [directModel],
      profile_id: DIRECT_PROFILE_ID,
      provider_id: "dashscope",
      result_origins: ["https://dashscope-result.example"],
      template_id: "dashscope-media",
      template_version: 1,
    }],
    revision: 1,
    agent_defaults: {},
    schema_version: 5,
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
    [CHARACTER_IMAGE.id, { bytes: IMAGE_BYTES, mediaType: "image/png" }],
    [REFERENCE_VIDEO.id, { bytes: REFERENCE_BYTES, mediaType: "video/mp4" }],
  ]);
  const generationMedia = {
    resolve: vi.fn(async (reference: typeof CHARACTER_IMAGE | typeof CANDIDATE) => {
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
    probe: videoProbe(10),
    size: VIDEO_BYTES.byteLength,
  }));
  const calls: string[] = [];
  const submitWorkflow = vi.fn<StandardServices["assets"]["submitWorkflow"]>(async () => {
    calls.push("submit");
    return {
      adapter: descriptor.adapter,
      external_task_ref: "external-action",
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
      probe: videoProbe(30),
      size: VIDEO_BYTES.byteLength,
    };
  });
  const cancelWorkflow = vi.fn<StandardServices["assets"]["cancelWorkflow"]>(async () => {
    calls.push("cancel");
  });
  const standardServices = {
    assets: { cancelWorkflow, collectWorkflow, generateVideo, submitWorkflow },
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
    catalog: [{ alias: "Production", model: directModel, profile_id: DIRECT_PROFILE_ID }],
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
    videoInputRoles: () => ["first_clip" as const, "reference_image" as const],
    workflow_catalog: [{
      alias: "Production",
      profile_id: WORKFLOW_PROFILE_ID,
      workflow: descriptor,
    }],
  } as unknown as ProviderRegistryLease;
  const media = { probe: vi.fn(async () => videoProbe()) };
  const dependencies = {
    artifactManifest,
    artifactStore: artifactStore as never,
    generationMedia: generationMedia as never,
    media,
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
  const factory = createUtilityActionTransferTaskServiceFactory(dependencies);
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
    media,
    records,
    resourceMedia,
    standardServices,
    submitWorkflow,
  };
}

function generationRequest(
  source: "direct" | "workflow" = "direct",
): ActionTransferGenerationRequest {
  return {
    character_image: CHARACTER_IMAGE,
    height: 720,
    parameters: { resolution: "1080P" },
    prompt: "Match the reference dance",
    provider_duration_seconds: source === "direct" ? 10 : 30,
    reference_video: REFERENCE_VIDEO,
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
  if (initialRef !== undefined) refs.set("action-transfer.video", initialRef);
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: (key) => refs.get(key),
    registerExternalTaskRef: vi.fn(async (key, value) => {
      refs.set(key, value);
    }),
    taskId: TASK_ID,
  };
}

describe("Utility Action Transfer services", () => {
  it("routes two same-provider models by exact profile before provider I/O", async () => {
    const harness = createHarness();
    const duplicateLease = {
      ...harness.lease,
      catalog: [
        ...harness.lease.catalog,
        { alias: "Staging", model: directModel, profile_id: STAGING_PROFILE_ID },
      ],
    } as unknown as ProviderRegistryLease;
    const factory = createUtilityActionTransferTaskServiceFactory({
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
      reference_window_seconds: 30,
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      provider_duration_seconds: 10,
      selection: DIRECT_SELECTION,
      source: "direct",
    });
    await expect(services.capabilities.resolve({
      reference_window_seconds: 30,
      selection: { ...DIRECT_SELECTION, profile_id: STAGING_PROFILE_ID },
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      provider_duration_seconds: 10,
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
    expect(context.definition).toMatchObject({ id: "action-transfer", version: "1.0.0" });
    expect(context.lease).toBe(harness.lease);
    expect(context.snapshot).toBe(harness.lease.snapshot);
    await expect(context.services.capabilities.resolve({
      reference_window_seconds: 30,
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      provider_duration_seconds: 10,
      selection: DIRECT_SELECTION,
      source: "direct",
    });
    await expect(context.services.capabilities.resolve({
      reference_window_seconds: 30,
      selection: WORKFLOW_SELECTION,
      task_id: TASK_ID,
    }, SIGNAL)).resolves.toEqual({
      provider_duration_seconds: 30,
      selection: WORKFLOW_SELECTION,
      source: "workflow",
    });

    const otherLease = { ...harness.lease };
    const staleFactory = createUtilityActionTransferTaskServiceFactory({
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

  it.each([
    [0.99, undefined],
    [1, 1],
    [1.99, 1],
    [30.9, 30],
    [90.2, 30],
  ])("derives a bounded whole-second window from %s seconds", async (duration, expected) => {
    const harness = createHarness();
    harness.media.probe.mockResolvedValueOnce(videoProbe(duration));
    const inspection = harness.factory.create(harness.lease).services.media.inspectInputs({
      character_image: CHARACTER_IMAGE,
      reference_video: REFERENCE_VIDEO,
      task_id: TASK_ID,
    }, SIGNAL);
    if (expected === undefined) {
      await expect(inspection).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    } else {
      await expect(inspection).resolves.toEqual({ reference_window_seconds: expected });
    }
    expect(harness.generationMedia.resolve.mock.calls.map(([value]) => value)).toEqual([
      CHARACTER_IMAGE,
      REFERENCE_VIDEO,
    ]);
    expect(harness.media.probe).toHaveBeenCalledWith(REFERENCE_VIDEO, SIGNAL);
  });

  it("rejects swapped media kinds, wrong bytes, and cross-task resources", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    harness.resourceMedia.set(CHARACTER_IMAGE.id, {
      bytes: IMAGE_BYTES,
      mediaType: "video/mp4",
    });
    await expect(services.media.inspectInputs({
      character_image: CHARACTER_IMAGE,
      reference_video: REFERENCE_VIDEO,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    const bad = createHarness();
    bad.resourceMedia.set(REFERENCE_VIDEO.id, {
      bytes: new Uint8Array([99]),
      mediaType: "video/mp4",
    });
    await expect(bad.factory.create(bad.lease).services.media.inspectInputs({
      character_image: CHARACTER_IMAGE,
      reference_video: REFERENCE_VIDEO,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });

    const crossTask = createHarness();
    const foreignVideo = resource(9, REFERENCE_BYTES, "task_foreign");
    await expect(crossTask.factory.create(crossTask.lease).services.media.inspectInputs({
      character_image: CHARACTER_IMAGE,
      reference_video: foreignVideo,
      task_id: TASK_ID,
    }, SIGNAL)).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    expect(crossTask.generationMedia.resolve).not.toHaveBeenCalled();
  });

  it("sends one exact direct request with owned duration and stable correlation", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    await services.generation.generate(generationRequest("direct"), SIGNAL, runtime());
    await services.generation.generate(generationRequest("direct"), SIGNAL, runtime());

    expect(harness.generateVideo.mock.calls[0]?.[0]).toMatchObject({
      height: 720,
      inputs: [
        { kind: "first_clip", resource: REFERENCE_VIDEO },
        { kind: "reference_image", resource: CHARACTER_IMAGE },
      ],
      parameters: { duration: 10, resolution: "1080P" },
      prompt: "Match the reference dance",
      selection: DIRECT_SELECTION,
      task_id: TASK_ID,
      width: 1_280,
    });
    expect(harness.generateVideo.mock.calls[0]?.[0].correlation_id)
      .toBe(harness.generateVideo.mock.calls[1]?.[0].correlation_id);
  });

  it("registers exact workflow submission before collect and reuses it on resume", async () => {
    const harness = createHarness();
    const services = harness.factory.create(harness.lease).services;
    const firstRuntime = runtime();
    await services.generation.generate(generationRequest("workflow"), SIGNAL, firstRuntime);
    expect(harness.calls).toEqual(["submit", "collect"]);
    expect(firstRuntime.registerExternalTaskRef).toHaveBeenCalledWith(
      "action-transfer.video",
      "external-action",
    );
    expect(harness.submitWorkflow.mock.calls[0]?.[0]).toMatchObject({
      artifacts: [],
      parameters: { prompt: "Match the reference dance", second: 30 },
      resources: [REFERENCE_VIDEO, CHARACTER_IMAGE],
      selection: WORKFLOW_SELECTION,
    });

    const recovered = createHarness();
    await recovered.factory.create(recovered.lease).services.generation.generate(
      generationRequest("workflow"), SIGNAL, runtime("external-action"),
    );
    expect(recovered.submitWorkflow).not.toHaveBeenCalled();
    expect(recovered.collectWorkflow.mock.calls[0]?.[0]).toMatchObject({
      external_task_ref: "external-action",
    });
  });

  it("cancels only a registered workflow that supports cancellation", async () => {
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
  });

  it("republishes and probes exact candidate bytes after rebuilding the manifest", async () => {
    const harness = createHarness();
    const publication = await harness.factory.create(harness.lease).services.media.publishFinal({
      candidate: CANDIDATE,
      output: intended,
      task_id: TASK_ID,
    }, SIGNAL);

    expect(publication).toEqual({
      artifact: { ...intended.artifact, digest: CANDIDATE.digest },
      path: intended.path,
      probe: videoProbe(),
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
