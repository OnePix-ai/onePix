import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  videoGenerationRequestSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfile,
} from "@onepix/model-ports";
import {
  createDashScopeRegistration,
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  DashScopeVideoAdapter,
  dashScopeVideoAsyncAcceptedResponseSchema,
  dashScopeVideoAsyncPollResponseSchema,
  dashScopeVideoCancelResponseSchema,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  ProviderConcurrencyRegistry,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaResourceResolver,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTransition,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { DirectMediaOutputDownloadPolicy } from "@onepix/resources";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const DEFAULT_VERSION = "2026-01-01";
const R2V_MODEL_ID = "wan2.7-r2v-2026-06-12" as const;
const R2V_VERSION = "2026-06-12";

type VideoModelId =
  | "wan2.6-i2v"
  | "wan2.7-i2v"
  | typeof R2V_MODEL_ID
  | "wan2.7-t2v"
  | "wan2.7-videoedit";

type VideoProtocol =
  | "dashscope-video-edit"
  | "dashscope-video-legacy-first-frame"
  | "dashscope-video-reference"
  | "dashscope-video-text"
  | "dashscope-video-wan-media";

function parameters(modelId: VideoModelId = "wan2.7-t2v") {
  const common = {
    duration: { default: 5, kind: "integer", maximum: 10, minimum: 5 },
    negative_prompt: { kind: "enum", values: ["low quality"] },
    prompt_extend: { kind: "boolean" },
    ratio: { kind: "enum", values: ["1:1", "9:16", "16:9"] },
    resolution: { kind: "enum", values: ["720p", "1080p"] },
    seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
    watermark: { default: false, kind: "boolean" },
  } as const;
  if (modelId === "wan2.6-i2v") {
    return createDirectMediaParameterValidator({
      ...common,
      shot_type: { default: "multi", kind: "enum", values: ["single", "multi"] },
    });
  }
  if (modelId === "wan2.7-t2v" || modelId === R2V_MODEL_ID) {
    return createDirectMediaParameterValidator({ ...common, audio: { kind: "boolean" } });
  }
  return createDirectMediaParameterValidator(common);
}

function model(modelId: VideoModelId = "wan2.7-t2v"): ModelDescriptor {
  const validator = parameters(modelId);
  const inputModalities = modelId === "wan2.7-t2v"
    ? ["text" as const]
    : modelId === R2V_MODEL_ID || modelId === "wan2.7-videoedit"
      ? ["text" as const, "image" as const, "video" as const, "audio" as const]
      : ["text" as const, "image" as const, "video" as const, "audio" as const];
  return {
    adapter: ADAPTER,
    capabilities: ["video"],
    input_modalities: inputModalities,
    model_id: modelId,
    output_modalities: ["video"],
    parameter_schema: validator.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: modelId === R2V_MODEL_ID ? R2V_VERSION : DEFAULT_VERSION,
  };
}

function profile(selected: ModelDescriptor | readonly ModelDescriptor[]): SafeProviderProfile {
  const selectedModels = Array.isArray(selected) ? selected : [selected];
  return {
    adapter: ADAPTER,
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope",
    enabled: true,
    endpoint: { kind: "https", origin: "https://dashscope.aliyuncs.com", proxy: null },
    limits: {
      concurrency: 2,
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      max_attempts: 2,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 10,
      total_timeout_ms: 1_000,
    },
    models: [...selectedModels],
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
  };
}

function snapshot(selectedProfile: SafeProviderProfile): ProviderConfigSnapshot {
  const selectedModel = selectedProfile.models[0]!;
  return createProviderConfigSnapshot({
    defaults: { video: { model_id: selectedModel.model_id, provider_id: "dashscope" } },
    profiles: [selectedProfile],
    revision: 13,
    schema_version: 3,
  });
}

function protocolFor(modelId: VideoModelId): VideoProtocol {
  switch (modelId) {
    case "wan2.6-i2v": return "dashscope-video-legacy-first-frame";
    case "wan2.7-i2v": return "dashscope-video-wan-media";
    case R2V_MODEL_ID: return "dashscope-video-reference";
    case "wan2.7-t2v": return "dashscope-video-text";
    case "wan2.7-videoedit": return "dashscope-video-edit";
  }
}

function inputRoles(modelId: VideoModelId) {
  switch (modelId) {
    case "wan2.6-i2v": return ["first_frame"] as const;
    case "wan2.7-i2v": return ["first_frame", "last_frame", "first_clip", "driving_audio"] as const;
    case R2V_MODEL_ID: return ["reference_image", "reference_video", "reference_audio"] as const;
    case "wan2.7-t2v": return [] as const;
    case "wan2.7-videoedit": return ["first_clip", "reference_image"] as const;
  }
}

function binding(selectedModel: ModelDescriptor) {
  const modelId = selectedModel.model_id as VideoModelId;
  const validator = parameters(modelId);
  return createDirectMediaModelBinding({
    model: { ...selectedModel, parameter_schema: validator.parameter_schema },
    parameters: validator,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "video",
      input_roles: inputRoles(modelId),
      model_id: modelId,
      model_version: selectedModel.version,
      operation: "dashscope-video",
      output_policy: "dashscope-managed",
      protocol: protocolFor(modelId),
      provider_id: "dashscope",
      submission: "async-task",
      supports_cancel: true,
      version: "1.0.0",
    }),
  });
}

function request(selectedModel: ModelDescriptor, overrides: Record<string, unknown> = {}) {
  return videoGenerationRequestSchema.parse({
    correlation_id: CORRELATION_ID,
    height: 720,
    inputs: [],
    parameters: {},
    prompt: "motion",
    selection: { model_id: selectedModel.model_id, provider_id: selectedModel.provider_id },
    task_id: TASK_ID,
    width: 1280,
    ...overrides,
  });
}

class TestClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #handle = 1;
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#handle++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
}

class ScriptedHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly scripts: Array<ProviderHttpResponse | ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)>;

  constructor(...scripts: ScriptedHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

class MemoryStore implements DirectMediaTaskBindingStore {
  current: DirectMediaTaskRecovery | undefined;
  readonly events: string[] = [];
  readonly completions: DirectMediaTaskCompletion[] = [];

  constructor(current?: DirectMediaTaskRecovery) { this.current = current; }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind");
    this.current = createDirectMediaTaskRecovery(input);
    return this.current;
  }
  async require(identity: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    this.events.push("require");
    if (this.current === undefined || directMediaTaskIdentityKey(this.current) !== directMediaTaskIdentityKey(identity)) throw new Error("missing");
    return this.current;
  }
  async transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery> {
    this.events.push(`state:${input.next_state}`);
    if (this.current === undefined) throw new Error("missing");
    this.current = transitionDirectMediaTaskRecovery(this.current, input);
    return this.current;
  }
  async complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery> {
    this.events.push("complete");
    if (this.current === undefined) throw new Error("missing");
    this.completions.push(input);
    const completed = this.current;
    this.current = undefined;
    return completed;
  }
}

class RecordingMaterializer {
  readonly requests: DirectMediaMaterializationRequest[] = [];

  async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    return materializedVideo(input);
  }
}

class PolicyMaterializer extends RecordingMaterializer {
  published = 0;

  constructor(readonly policy: DirectMediaOutputDownloadPolicy) { super(); }

  override async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    if (input.source.kind !== "url") throw new TypeError("materialization denied");
    this.policy.review(input.source.url, ["93.184.216.34"]);
    this.published += 1;
    return materializedVideo(input);
  }
}

class FailsOnceMaterializer extends RecordingMaterializer {
  attempts = 0;

  constructor(readonly firstFailure: ProviderOperationError) { super(); }

  override async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    this.attempts += 1;
    if (this.attempts === 1) throw this.firstFailure;
    return materializedVideo(input);
  }
}

class RejectingMaterializer extends RecordingMaterializer {
  constructor(readonly rejection: unknown) { super(); }

  override async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    throw this.rejection;
  }
}

function materializedVideo(input: DirectMediaMaterializationRequest): DirectMediaMaterializedResult {
  return directMediaMaterializedResultSchema.parse({
    artifact: {
      digest: "d".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "video",
      schema_version: 1,
      task_id: input.task_id,
    },
    duration_seconds: 5,
    height: 720,
    kind: "video",
    mime_type: "video/mp4",
    task_id: input.task_id,
    width: 1280,
  });
}

function reply(body: unknown): ProviderHttpResponse {
  return { body: new TextEncoder().encode(JSON.stringify(body)), headers: {}, status: 200 };
}

const mediaBoundary = createProviderMediaHttpBoundary();

function resources(): DirectMediaResourceResolver {
  return {
    async resolve({ expected_kind, resource, task_id }) {
      if (resource.task_id !== task_id) throw new Error("wrong task");
      const suffix = resource.id.at(-1);
      const kind = suffix === "a" ? "audio" : suffix === "v" ? "video" : "image";
      if (expected_kind !== kind) throw new Error("wrong expected kind");
      const bytes = new Uint8Array([kind === "audio" ? 3 : kind === "video" ? 2 : 1]);
      const contentType = kind === "audio" ? "audio/wav" : kind === "video" ? "video/mp4" : "image/png";
      const filename = `input.${kind === "audio" ? "wav" : kind === "video" ? "mp4" : "png"}`;
      return {
        content_type: contentType,
        filename,
        grant: mediaBoundary.grantIssuer.issue({
          byte_length: bytes.byteLength,
          content_type: contentType,
          filename,
          kind,
          async *open() { yield bytes; },
        }),
        size: bytes.byteLength,
      };
    },
  };
}

function input(kind: "driving_audio" | "first_clip" | "first_frame" | "last_frame" | "reference_audio" | "reference_image" | "reference_video", suffix: "a" | "i" | "v", index = 0) {
  return {
    kind,
    resource: {
      digest: `${index + 1}`.padStart(64, "a").slice(-64),
      id: `res_01j000000000000000000000${index}${suffix}`,
      schema_version: 1 as const,
      task_id: TASK_ID,
    },
  };
}

function succeeded(
  taskId = "task-video-1",
  url = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
) {
  return reply({
    output: {
      task_id: taskId,
      task_status: "SUCCEEDED",
      video_url: url,
    },
    request_id: "request-video-1",
  });
}

function adapterFor(
  selectedModel: ModelDescriptor,
  http: ScriptedHttp,
  options: {
    materializer?: RecordingMaterializer;
    recovery?: DirectMediaTaskRecovery;
    resourceResolver?: DirectMediaResourceResolver;
    selectedBinding?: ReturnType<typeof binding>;
    store?: MemoryStore;
  } = {},
) {
  const selectedProfile = profile(selectedModel);
  const selectedBinding = options.selectedBinding ?? binding(selectedModel);
  const selectedSnapshot = snapshot(selectedProfile);
  const clock = new TestClock();
  const materializer = options.materializer ?? new RecordingMaterializer();
  const store = options.store ?? new MemoryStore(options.recovery);
  const observeFailure = vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
    digest: "f".repeat(64), kind: "safe-failure" as const, task_id: recovery.identity.task_id,
  }));
  return {
    adapter: new DashScopeVideoAdapter(selectedProfile, selectedModel, selectedBinding, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      control: http,
      materializer,
      media: http,
      observe_failure: observeFailure,
      poll_interval_ms: 1,
      ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
      resources: options.resourceResolver ?? resources(),
      snapshot: selectedSnapshot,
      sleeper: {
        sleep: async (delayMs: number) => { clock.nowMs += delayMs; },
      },
      store,
    }),
    materializer,
    observeFailure,
    store,
  };
}

async function failure(promise: Promise<unknown>, code: string): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

function materializerFailure(
  code: "DOWNLOAD_FAILED" | "OUTPUT_INVALID" | "OUTPUT_REJECTED",
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError({
    adapter: { id: "direct-media-materializer", version: "1.0.0" },
    code,
    correlation_id: CORRELATION_ID,
    detail: "materializer-sensitive-marker",
    model_id: "materializer-private-model",
    phase: "download",
    provider_id: "provider-media",
    retryable,
  });
}

function outputPolicy(selectedBinding: ReturnType<typeof binding>): DirectMediaOutputDownloadPolicy {
  return new DirectMediaOutputDownloadPolicy({
    endpoint_origin: "https://dashscope.aliyuncs.com",
    policy_id: selectedBinding.protocol.output_policy,
    result_origins: [],
  });
}

describe("DashScope Video adapter", () => {
  it("exports the strict DashScope video adapter and lifecycle schemas", () => {
    expect(DashScopeVideoAdapter).toBeTypeOf("function");
    expect(dashScopeVideoAsyncAcceptedResponseSchema).toBeDefined();
    expect(dashScopeVideoAsyncPollResponseSchema).toBeDefined();
    expect(dashScopeVideoCancelResponseSchema).toBeDefined();
  });

  it("registers the exact wan2.7-t2v async video binding", () => {
    const selectedModel = model();
    const selectedBinding = binding(selectedModel);
    const selectedProfile = profile(selectedModel);

    const registration = createDashScopeRegistration(
      selectedProfile,
      [selectedBinding],
      { video: {} } as never,
    );

    expect(registration.descriptor.capabilities).toEqual(["video"]);
    expect(registration.createVideo).toBeTypeOf("function");
  });

  it("registers all and only the characterized DashScope video model bindings", () => {
    const selectedModels = [
      model("wan2.6-i2v"),
      model("wan2.7-i2v"),
      model(R2V_MODEL_ID),
      model("wan2.7-t2v"),
      model("wan2.7-videoedit"),
    ];
    const selectedProfile = profile(selectedModels);
    const selectedBindings = selectedModels.map((entry) => binding(entry));

    const registration = createDashScopeRegistration(
      selectedProfile,
      selectedBindings,
      { video: {} } as never,
    );

    expect(registration.descriptor.capabilities).toEqual(["video"]);
    expect(registration.directMediaBindings).toHaveLength(5);
    expect(registration.createVideo).toBeTypeOf("function");
    expect(() => createDashScopeRegistration(
      selectedProfile,
      selectedBindings.slice(0, -1),
      { video: {} } as never,
    )).toThrow(TypeError);
  });

  it("rejects the mutable and wrongly versioned R2V model identity", () => {
    const validator = parameters(R2V_MODEL_ID);
    const selectedModel: ModelDescriptor = {
      ...model(R2V_MODEL_ID),
      model_id: "wan2.7-r2v",
      parameter_schema: validator.parameter_schema,
      version: DEFAULT_VERSION,
    };
    const selectedBinding = createDirectMediaModelBinding({
      model: selectedModel,
      parameters: validator,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "video",
        input_roles: inputRoles(R2V_MODEL_ID),
        model_id: selectedModel.model_id,
        model_version: selectedModel.version,
        operation: "dashscope-video",
        output_policy: "dashscope-managed",
        protocol: protocolFor(R2V_MODEL_ID),
        provider_id: "dashscope",
        submission: "async-task",
        supports_cancel: true,
        version: "1.0.0",
      }),
    });

    expect(() => createDashScopeRegistration(
      profile(selectedModel),
      [selectedBinding],
      { video: {} } as never,
    )).toThrow(TypeError);
  });

  it("rejects the mutable r2v alias before resource resolution or network", async () => {
    const selectedModel = model(R2V_MODEL_ID);
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selectedModel, {
      inputs: [input("reference_image", "i")],
      selection: { model_id: "wan2.7-r2v", provider_id: "dashscope" },
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it("submits, persists, polls, and materializes wan2.7-t2v exactly once", async () => {
    const selectedModel = model();
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" }, request_id: "request-video-1" }),
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" }, request_id: "request-video-1" }),
      reply({
        output: {
          end_time: "2026-08-02 18:00:02.000",
          submit_time: "2026-08-02 18:00:00.000",
          task_id: "task-video-1",
          task_status: "SUCCEEDED",
          video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
        },
        request_id: "request-video-1",
      }),
    );
    const { adapter, materializer, store } = adapterFor(selectedModel, http);

    const result = await adapter.generate(request(selectedModel), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/services/aigc/video-generation/video-synthesis",
      "GET /api/v1/tasks/task-video-1",
      "GET /api/v1/tasks/task-video-1",
    ]);
    expect(http.requests[0]).toMatchObject({
      headers: { accept: "application/json", "x-dashscope-async": "enable" },
      json: {
        input: { prompt: "motion" },
        model: "wan2.7-t2v",
        parameters: { duration: 5, watermark: false },
      },
      method: "POST",
      operation: "non-idempotent-submit",
    });
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
    expect(materializer.requests).toEqual([{
      expected_kind: "video",
      source: {
        kind: "url",
        url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
      },
      task_id: TASK_ID,
    }]);
    expect(result).toMatchObject({ duration_seconds: 5, height: 720, width: 1280 });
    expect(store.completions[0]!.observation).toMatchObject({ kind: "output" });
  });

  it("builds the characterized wan2.6-i2v legacy img_url payload", async () => {
    const selectedModel = model("wan2.6-i2v");
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [input("first_frame", "i")],
      parameters: { shot_type: "single" },
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: { img_url: "data:image/png;base64,AQ==", prompt: "motion" },
      model: "wan2.6-i2v",
      parameters: { duration: 5, shot_type: "single", watermark: false },
    });
  });

  it("builds wan2.7-i2v media roles in characterized order", async () => {
    const selectedModel = model("wan2.7-i2v");
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [
        input("first_frame", "i", 0),
        input("last_frame", "i", 1),
        input("driving_audio", "a", 2),
      ],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: {
        media: [
          { type: "first_frame", url: "data:image/png;base64,AQ==" },
          { type: "last_frame", url: "data:image/png;base64,AQ==" },
          { type: "driving_audio", url: "data:audio/wav;base64,Aw==" },
        ],
        prompt: "motion",
      },
      model: "wan2.7-i2v",
      parameters: { duration: 5, watermark: false },
    });
  });

  it("requires the resolver expected kind to match the resource role", async () => {
    const resolver = resources();
    const audio = request(model("wan2.7-i2v"), {
      inputs: [input("driving_audio", "a")],
    }).inputs[0]!.resource;

    await expect(resolver.resolve({
      expected_kind: "video",
      resource: audio,
      task_id: TASK_ID,
    }, new AbortController().signal)).rejects.toThrow("wrong expected kind");
  });

  it("associates each exact R2V reference voice with its preceding image or video", async () => {
    const selectedModel = model(R2V_MODEL_ID);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [
        input("reference_image", "i", 0),
        input("reference_audio", "a", 1),
        input("reference_video", "v", 2),
        input("reference_audio", "a", 3),
      ],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: {
        media: [
          {
            reference_voice: "data:audio/wav;base64,Aw==",
            type: "reference_image",
            url: "data:image/png;base64,AQ==",
          },
          {
            reference_voice: "data:audio/wav;base64,Aw==",
            type: "reference_video",
            url: "data:video/mp4;base64,Ag==",
          },
        ],
        prompt: "motion",
      },
      model: R2V_MODEL_ID,
      parameters: { duration: 5, watermark: false },
    });
  });

  it("maps video-edit first_clip to video and keeps the reference image", async () => {
    const selectedModel = model("wan2.7-videoedit");
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [input("first_clip", "v", 0), input("reference_image", "i", 1)],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: {
        media: [
          { type: "video", url: "data:video/mp4;base64,Ag==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
        ],
        prompt: "motion",
      },
      model: "wan2.7-videoedit",
      parameters: { duration: 5, watermark: false },
    });
  });

  it("forwards characterized optional t2v parameters without renaming", async () => {
    const selectedModel = model("wan2.7-t2v");
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      parameters: {
        audio: true,
        duration: 10,
        negative_prompt: "low quality",
        prompt_extend: true,
        ratio: "16:9",
        resolution: "1080p",
        seed: 42,
        watermark: true,
      },
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: { negative_prompt: "low quality", prompt: "motion" },
      model: "wan2.7-t2v",
      parameters: {
        audio: true,
        duration: 10,
        prompt_extend: true,
        ratio: "16:9",
        resolution: "1080p",
        seed: 42,
        watermark: true,
      },
    });
  });

  it("recovers a persisted task without resolving inputs or submitting again", async () => {
    const selectedModel = model("wan2.7-i2v");
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const persisted = createDirectMediaTaskRecovery({
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "task-video-1",
      model: selectedModel,
      profile: selectedProfile,
      protocol: selectedBinding.protocol,
      snapshot: snapshot(selectedProfile),
      task_id: TASK_ID,
    });
    const resolver = { resolve: vi.fn(async () => { throw new Error("recovery must not resolve input"); }) };
    const store = new MemoryStore(persisted);
    const http = new ScriptedHttp(succeeded());
    const { adapter } = adapterFor(selectedModel, http, {
      recovery: persisted,
      resourceResolver: resolver,
      selectedBinding,
      store,
    });

    await adapter.generate(request(selectedModel, {
      inputs: [input("first_frame", "i")],
    }), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/v1/tasks/task-video-1",
    ]);
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(store.events).toEqual(["require", "state:polling", "complete"]);
  });

  it("uses the official cancel endpoint only for an owned queued task", async () => {
    const selectedModel = model();
    const controller = new AbortController();
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      async () => {
        controller.abort();
        return reply({ output: { task_id: "task-video-1", task_status: "PENDING" } });
      },
      reply({ request_id: "request-video-1" }),
    );
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), controller.signal), "CANCELLED");

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/services/aigc/video-generation/video-synthesis",
      "GET /api/v1/tasks/task-video-1",
      "POST /api/v1/tasks/task-video-1/cancel",
    ]);
    expect(store.events.at(-1)).toBe("complete");
  });

  it("detaches a running task without attempting cancellation", async () => {
    const selectedModel = model();
    const controller = new AbortController();
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      async () => {
        controller.abort();
        return reply({ output: { task_id: "task-video-1", task_status: "RUNNING" } });
      },
    );
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), controller.signal), "CANCEL_UNSAFE");

    expect(http.requests).toHaveLength(2);
    expect(store.current?.state).toBe("detached");
    expect(store.completions).toHaveLength(0);
  });

  it("accepts FAILED details only when nested in output", async () => {
    const selectedModel = model();
    const nested = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      reply({
        output: {
          code: "InvalidParameter",
          message: "Provider task failed",
          task_id: "task-video-1",
          task_status: "FAILED",
        },
        request_id: "request-video-1",
      }),
    );
    const nestedAdapter = adapterFor(selectedModel, nested);
    await failure(nestedAdapter.adapter.generate(request(selectedModel), new AbortController().signal), "UPSTREAM_REJECTED");
    expect(nestedAdapter.observeFailure).toHaveBeenCalledOnce();
    expect(nestedAdapter.store.completions).toHaveLength(1);

    const topLevel = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      reply({
        code: "InvalidParameter",
        message: "secret-token-must-not-escape",
        output: { task_id: "task-video-1", task_status: "FAILED" },
        request_id: "request-video-1",
      }),
    );
    const topLevelAdapter = adapterFor(selectedModel, topLevel);
    const error = await failure(topLevelAdapter.adapter.generate(request(selectedModel), new AbortController().signal), "OUTPUT_INVALID");
    expect(JSON.stringify(error)).not.toContain("secret-token-must-not-escape");
  });

  it.each([
    ["wan media without a source", "wan2.7-i2v", []],
    ["wan media with both frame and clip", "wan2.7-i2v", [input("first_frame", "i", 0), input("first_clip", "v", 1)]],
    ["wan clip with driving audio", "wan2.7-i2v", [input("first_clip", "v", 0), input("driving_audio", "a", 1)]],
    ["orphan reference audio", R2V_MODEL_ID, [input("reference_audio", "a", 0), input("reference_video", "v", 1)]],
    ["video edit without a clip", "wan2.7-videoedit", [input("reference_image", "i", 0)]],
  ] as const)("rejects %s before resource resolution or network", async (_label, modelId, inputs) => {
    const selectedModel = model(modelId);
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selectedModel, { inputs }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it("rejects a data-URL input over the shared decoded-byte budget before opening it", async () => {
    const selectedModel = model("wan2.7-videoedit");
    let opened = false;
    const tooLarge = 20 * 1024 * 1024 + 1;
    const resolver: DirectMediaResourceResolver = {
      async resolve() {
        return {
          content_type: "video/mp4",
          filename: "oversize.mp4",
          grant: mediaBoundary.grantIssuer.issue({
            byte_length: tooLarge,
            content_type: "video/mp4",
            filename: "oversize.mp4",
            kind: "video",
            async *open() { opened = true; yield new Uint8Array(); },
          }),
          size: tooLarge,
        };
      },
    };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selectedModel, {
      inputs: [input("first_clip", "v")],
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(opened).toBe(false);
    expect(http.requests).toHaveLength(0);
  });

  it("materializes an official signed URL immediately through dashscope-managed policy", async () => {
    const selectedModel = model();
    const selectedBinding = binding(selectedModel);
    const materializer = new PolicyMaterializer(outputPolicy(selectedBinding));
    const signedUrl = "https://result-01.oss-cn-beijing.aliyuncs.com/video.mp4?Expires=1785686400&OSSAccessKeyId=key&Signature=signed";
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded("task-video-1", signedUrl),
    );
    const { adapter } = adapterFor(selectedModel, http, { materializer, selectedBinding });

    await adapter.generate(request(selectedModel), new AbortController().signal);

    expect(materializer.published).toBe(1);
    expect(materializer.requests[0]!.source).toEqual({ kind: "url", url: signedUrl });
  });

  it.each([
    ["OUTPUT_REJECTED", materializerFailure("OUTPUT_REJECTED", false), "OUTPUT_REJECTED"],
    ["OUTPUT_INVALID", materializerFailure("OUTPUT_INVALID", false), "OUTPUT_INVALID"],
    ["DOWNLOAD_FAILED", materializerFailure("DOWNLOAD_FAILED", false), "DOWNLOAD_FAILED"],
    ["untyped failure", new TypeError("materializer-sensitive-marker"), "DOWNLOAD_FAILED"],
  ] as const)("preserves permanent %s materialization classification and completes the binding", async (
    _label,
    rejection,
    expectedCode,
  ) => {
    const selectedModel = model();
    const selectedBinding = binding(selectedModel);
    const materializer = new RejectingMaterializer(rejection);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter, observeFailure, store } = adapterFor(selectedModel, http, { materializer, selectedBinding });

    const error = await failure(adapter.generate(request(selectedModel), new AbortController().signal), expectedCode);

    expect(error.failure).toMatchObject({
      adapter: ADAPTER,
      code: expectedCode,
      model_id: selectedModel.model_id,
      phase: "download",
      provider_id: "dashscope",
      retryable: false,
    });
    expect(JSON.stringify(error)).not.toContain("materializer-sensitive-marker");
    expect(JSON.stringify(error)).not.toContain("materializer-private-model");
    expect(observeFailure).toHaveBeenCalledOnce();
    expect(store.current).toBeUndefined();
    expect(store.completions).toHaveLength(1);
  });

  it("retains a retryable materialization failure and rematerializes on recovery", async () => {
    const selectedModel = model();
    const selectedBinding = binding(selectedModel);
    const materializer = new FailsOnceMaterializer(materializerFailure("DOWNLOAD_FAILED", true));
    const expiredUrl = "https://result-01.oss-cn-beijing.aliyuncs.com/video.mp4?Expires=1&OSSAccessKeyId=expired-key&Signature=expired-secret";
    const freshUrl = "https://result-01.oss-cn-beijing.aliyuncs.com/video.mp4?Expires=1785686400&OSSAccessKeyId=fresh-key&Signature=fresh-secret";
    const firstHttp = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded("task-video-1", expiredUrl),
    );
    const first = adapterFor(selectedModel, firstHttp, { materializer, selectedBinding });

    const firstError = await failure(first.adapter.generate(
      request(selectedModel),
      new AbortController().signal,
    ), "DOWNLOAD_FAILED");

    expect(firstError.failure).toMatchObject({ phase: "download", retryable: true });
    expect(JSON.stringify(firstError)).not.toContain("expired-key");
    expect(first.store.current?.state).toBe("polling");
    expect(first.store.completions).toHaveLength(0);
    const persisted = first.store.current!;
    const recoveryHttp = new ScriptedHttp(succeeded("task-video-1", freshUrl));
    const recovered = adapterFor(selectedModel, recoveryHttp, {
      materializer,
      recovery: persisted,
      selectedBinding,
      store: first.store,
    });

    await recovered.adapter.generate(request(selectedModel), new AbortController().signal);

    expect(firstHttp.requests.map(({ method }) => method)).toEqual(["POST", "GET"]);
    expect(recoveryHttp.requests.map(({ method }) => method)).toEqual(["GET"]);
    expect(materializer.attempts).toBe(2);
    expect(materializer.requests.map(({ source }) => source)).toEqual([
      { kind: "url", url: expiredUrl },
      { kind: "url", url: freshUrl },
    ]);
    expect(first.store.current).toBeUndefined();
    expect(first.store.completions).toHaveLength(1);
  });

  it("classifies provider UNKNOWN after the 24-hour task window as terminal", async () => {
    const selectedModel = model();
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      reply({ output: { task_id: "task-video-1", task_status: "UNKNOWN" } }),
    );
    const { adapter, observeFailure, store } = adapterFor(selectedModel, http);

    const error = await failure(
      adapter.generate(request(selectedModel), new AbortController().signal),
      "UPSTREAM_REJECTED",
    );

    expect(error.failure).toMatchObject({ phase: "poll", retryable: false });
    expect(observeFailure).toHaveBeenCalledOnce();
    expect(store.current).toBeUndefined();
    expect(store.completions).toHaveLength(1);
  });
});
