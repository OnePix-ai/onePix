import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";

import {
  ProviderOperationError,
  videoGenerationRequestSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDashScopeBindings as dashScopeCatalog,
  createDashScopeRegistration,
  createDirectMediaModelBinding,
  verifyDirectMediaModelBinding,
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
  ImmutableProviderRegistrySnapshot,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaParameterDefinitions,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
  TemporaryVideoUploadError,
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
import { listDashScopeModelDescriptors } from "../src/dashscope/catalog.js";
import { dashScopeProductionCapability } from "../src/dashscope/production-capability.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const DEFAULT_VERSION = "2026-01-01";
const I2V_MODEL_ID = "wan2.7-i2v-2026-04-25" as const;
const I2V_VERSION = "2026-04-25";
const R2V_MODEL_ID = "wan2.7-r2v-2026-06-12" as const;
const R2V_VERSION = "2026-06-12";
const T2V_MODEL_ID = "wan2.7-t2v-2026-06-12" as const;
const T2V_VERSION = "2026-06-12";
const VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;

type VideoModelId =
  | "wan2.6-i2v"
  | typeof I2V_MODEL_ID
  | typeof R2V_MODEL_ID
  | typeof T2V_MODEL_ID
  | "wan2.7-videoedit";

type VideoProtocol =
  | "dashscope-video-edit"
  | "dashscope-video-legacy-first-frame"
  | "dashscope-video-reference"
  | "dashscope-video-text"
  | "dashscope-video-wan-media";

function parameterDefinitions(modelId: VideoModelId): DirectMediaParameterDefinitions {
  const legacy = {
    duration: { default: 5, kind: "integer", maximum: 10, minimum: 5 },
    negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
    prompt_extend: { kind: "boolean" },
    ratio: { kind: "enum", values: ["1:1", "9:16", "16:9"] },
    resolution: { kind: "enum", values: ["720p", "1080p"] },
    seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
    watermark: { default: false, kind: "boolean" },
  } as const;
  if (modelId === "wan2.6-i2v") {
    return {
      ...legacy,
      shot_type: { default: "multi", kind: "enum", values: ["single", "multi"] },
    };
  }
  const common = {
    duration: { default: 5, kind: "integer", maximum: 15, minimum: 2 },
    negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
    prompt_extend: { default: true, kind: "boolean" },
    resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
    seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
    watermark: { default: false, kind: "boolean" },
  } as const;
  if (modelId === I2V_MODEL_ID) return common;
  if (modelId === T2V_MODEL_ID || modelId === R2V_MODEL_ID) {
    return {
      ...common,
      ratio: { default: "16:9", kind: "enum", values: VIDEO_RATIOS },
    };
  }
  return {
    audio_setting: { default: "auto", kind: "enum", values: ["auto", "origin"] },
    duration: { default: 0, kind: "enum", values: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
    prompt_extend: { default: true, kind: "boolean" },
    ratio: { kind: "enum", values: VIDEO_RATIOS },
    resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
    seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
    watermark: { default: false, kind: "boolean" },
  };
}

function parameters(modelId: VideoModelId = T2V_MODEL_ID) {
  return createDirectMediaParameterValidator(parameterDefinitions(modelId));
}

function model(modelId: VideoModelId = T2V_MODEL_ID): ModelDescriptor {
  const validator = parameters(modelId);
  const inputModalities = modelId === T2V_MODEL_ID
    ? ["text" as const, "audio" as const]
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
    version: modelId === I2V_MODEL_ID
      ? I2V_VERSION
      : modelId === R2V_MODEL_ID
        ? R2V_VERSION
        : modelId === T2V_MODEL_ID
          ? T2V_VERSION
          : DEFAULT_VERSION,
  };
}

function profile(selected: ModelDescriptor | readonly ModelDescriptor[]): SafeProviderProfileV4 {
  const selectedModels = Array.isArray(selected) ? selected : [selected];
  return {
    adapter: ADAPTER,
    alias: "dashscope",
    config: {},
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
    template_id: "dashscope-media",
    template_version: 1,
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4): ProviderConfigSnapshot {
  const selectedModel = selectedProfile.models[0]!;
  return createProviderConfigSnapshot({
    defaults: { video: {
      model_id: selectedModel.model_id,
      profile_id: selectedProfile.profile_id,
      provider_id: "dashscope",
    } },
    profiles: [selectedProfile],
    revision: 13,
    agent_defaults: {},
    schema_version: 6,
  });
}

function protocolFor(modelId: VideoModelId): VideoProtocol {
  switch (modelId) {
    case "wan2.6-i2v": return "dashscope-video-legacy-first-frame";
    case I2V_MODEL_ID: return "dashscope-video-wan-media";
    case R2V_MODEL_ID: return "dashscope-video-reference";
    case T2V_MODEL_ID: return "dashscope-video-text";
    case "wan2.7-videoedit": return "dashscope-video-edit";
  }
}

function inputRoles(modelId: VideoModelId) {
  switch (modelId) {
    case "wan2.6-i2v": return ["first_frame"] as const;
    case I2V_MODEL_ID: return ["first_frame", "last_frame", "first_clip", "driving_audio"] as const;
    case R2V_MODEL_ID: return ["first_frame", "reference_image", "reference_video", "reference_audio"] as const;
    case T2V_MODEL_ID: return ["reference_audio"] as const;
    case "wan2.7-videoedit": return ["first_clip", "reference_image"] as const;
  }
}

function binding(
  selectedModel: ModelDescriptor,
  validator = parameters(selectedModel.model_id as VideoModelId),
) {
  const modelId = selectedModel.model_id as VideoModelId;
  return createDirectMediaModelBinding({
    model: { ...selectedModel, parameter_schema: validator.parameter_schema },
    parameters: validator,
    profile_id: PROFILE_ID,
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
    selection: {
      model_id: selectedModel.model_id,
      profile_id: PROFILE_ID,
      provider_id: selectedModel.provider_id,
    },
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

function resourcesWithMediaTypes(
  mediaTypes: Partial<Readonly<Record<"audio" | "image" | "video", string>>>,
  sizes: Partial<Readonly<Record<"audio" | "image" | "video", number>>> = {},
) {
  let opens = 0;
  const resolver: DirectMediaResourceResolver = {
    async resolve({ expected_kind, resource, task_id }) {
      if (resource.task_id !== task_id) throw new Error("wrong task");
      const contentType = mediaTypes[expected_kind] ?? (
        expected_kind === "audio"
          ? "audio/wav"
          : expected_kind === "video"
            ? "video/mp4"
            : "image/png"
      );
      const size = sizes[expected_kind] ?? 1;
      const filename = `input.${expected_kind}`;
      return {
        content_type: contentType,
        filename,
        grant: mediaBoundary.grantIssuer.issue({
          byte_length: size,
          content_type: contentType,
          filename,
          kind: expected_kind,
          async *open() {
            opens += 1;
            yield Uint8Array.of(1);
          },
        }),
        size,
      };
    },
  };
  return { opens: () => opens, resolver };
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
      orig_prompt: "motion",
      task_id: taskId,
      task_status: "SUCCEEDED",
      video_url: url,
    },
    request_id: "request-video-1",
    usage: {
      duration: 5,
      input_video_duration: 0,
      output_video_duration: 5,
      SR: 720,
      video_count: 1,
    },
  });
}

function adapterFor(
  selectedModel: ModelDescriptor,
  http: ScriptedHttp,
  options: {
    materializer?: RecordingMaterializer;
    recovery?: DirectMediaTaskRecovery;
    resourceResolver?: DirectMediaResourceResolver;
    disableTemporaryVideo?: boolean;
    uploadTemporaryVideo?: TemporaryVideoUpload;
    selectedBinding?: ReturnType<typeof binding>;
    selectedProfile?: SafeProviderProfileV4;
    store?: MemoryStore;
  } = {},
) {
  const selectedProfile = options.selectedProfile ?? profile(selectedModel);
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
      ...(!options.disableTemporaryVideo && { uploadTemporaryVideo: options.uploadTemporaryVideo ?? (async (sources, signal) => Promise.all(sources.map(async resource => {
        let size = 0;
        for await (const chunk of resource.grant.open(signal)) size += chunk.length;
        if (size !== resource.size) throw new Error("Incomplete fixture upload");
        return "https://files.example.com/fixture-video";
      }))) }),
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

describe("DashScope Video binding catalog", () => {
  it("builds all exact Video bindings in provider order", () => {
    const models = [
      model("wan2.7-videoedit"),
      model(T2V_MODEL_ID),
      model("wan2.6-i2v"),
      model(R2V_MODEL_ID),
      model(I2V_MODEL_ID),
    ];
    const catalog = dashScopeCatalog(profile(models));

    expect(catalog.map((entry) => entry.protocol.model_id)).toEqual([
      "wan2.6-i2v",
      I2V_MODEL_ID,
      R2V_MODEL_ID,
      T2V_MODEL_ID,
      "wan2.7-videoedit",
    ]);
    expect(catalog.map((entry) => entry.protocol.input_roles)).toEqual([
      ["first_frame"],
      ["first_frame", "last_frame", "first_clip", "driving_audio"],
      ["first_frame", "reference_image", "reference_video", "reference_audio"],
      ["reference_audio"],
      ["first_clip", "reference_image"],
    ]);
    expect(catalog.map((entry) => entry.protocol.protocol)).toEqual([
      "dashscope-video-legacy-first-frame",
      "dashscope-video-wan-media",
      "dashscope-video-reference",
      "dashscope-video-text",
      "dashscope-video-edit",
    ]);
    expect(catalog.every((entry) =>
      entry.protocol.operation === "dashscope-video" &&
      entry.protocol.output_policy === "dashscope-managed" &&
      entry.protocol.submission === "async-task" &&
      entry.protocol.supports_cancel
    )).toBe(true);
    expect(catalog.map((entry) => entry.parameters.parameter_schema)).toEqual([
      parameters("wan2.6-i2v").parameter_schema,
      parameters(I2V_MODEL_ID).parameter_schema,
      parameters(R2V_MODEL_ID).parameter_schema,
      parameters(T2V_MODEL_ID).parameter_schema,
      parameters("wan2.7-videoedit").parameter_schema,
    ]);
  });

  it("rejects Video schema, version, and reviewed input-role drift", () => {
    const exact = model(T2V_MODEL_ID);

    for (const invalid of [
      profile({ ...exact, parameter_schema: {} }),
      profile({ ...exact, version: "2026-06-13" }),
      profile({ ...exact, input_modalities: ["text"] }),
    ]) {
      expect(() => dashScopeCatalog(invalid)).toThrow(TypeError);
    }
  });
});

describe("Bailian workspace video generation", () => {
  const origin = "https://ws-demo.cn-beijing.maas.aliyuncs.com";
  const accepted = () => reply({ output: { task_id: "task-video-1", task_status: "PENDING" } });
  function workspace(id: string, regionalOrigin = origin) {
    const selected = listDashScopeModelDescriptors().find(item => item.model_id === id);
    if (!selected) throw new Error(`Missing video model ${id}`);
    const selectedProfile = { ...profile(selected), endpoint: { kind: "https" as const, origin: regionalOrigin, proxy: null } };
    const selectedBinding = dashScopeCatalog(selectedProfile)[0]!;
    return { selected, selectedBinding, selectedProfile };
  }

  it.each([
    ["kling/kling-v3-turbo-video-generation", ["first_frame"], ["first_frame"], { mode: "std" }],
    ["kling/kling-v3-video-generation", [], [], { mode: "std", aspect_ratio: "16:9", audio: false }],
    ["kling/kling-v3-omni-video-generation", ["first_clip","reference_image"], ["base","refer"], {mode:"std",audio:false}],
    ["kling/kling-v4-video-generation", ["middle_frame","last_frame"], ["middle_frame","last_frame"], {mode:"std"}],
    ["kling/kling-v4-omni-reference-video-generation", ["first_frame","reference_image","reference_video"], ["first_frame","refer","feature"], {mode:"std",aspect_ratio:"16:9"}],
    ["MiniMax/MiniMax-H3", ["reference_image","reference_audio","reference_video"], ["image_url","driving_audio","feature"], {resolution:"768P",ratio:"16:9"}],
    ["pixverse/pixverse-v7-t2v", [], [], {resolution:"720P",aspect_ratio:"16:9",audio:false}],
    ["pixverse/pixverse-v7-it2v", ["first_frame"], ["image_url"], {resolution:"720P",audio:false}],
    ["pixverse/pixverse-v7-r2v", ["reference_audio","reference_video","reference_image"], ["audio_url","video_url","image_url"], {resolution:"720P",aspect_ratio:"16:9",audio:false}],
    ["vidu/viduq4-preview_img2video", ["first_frame"], ["image"], {resolution:"720P"}],
    ["vidu/viduq4-preview_reference2video", ["reference_image"], ["image"], {resolution:"720P",size:"1280*720"}],
  ] as const)("submits and polls Beijing partner model %s", async (id, roles, types, expected) => {
    const config = workspace(id);
    const http = new ScriptedHttp(accepted(), succeeded());
    const { adapter } = adapterFor(config.selected, http, config);
    const media = roles.map((kind, i) => ({ kind, url: "https://example.test/asset-" + i }));
    await adapter.generate(request(config.selected, { ...(media.length && { source_media: media }), parameters:{} }), new AbortController().signal);
    expect(config.selectedBinding.directVideo).toBeDefined();
    expect(http.requests[0]).toMatchObject({origin, method:"POST", path:"/api/v1/services/aigc/video-generation/video-synthesis"});
    expect(http.requests[0]?.json).toEqual({
      model: id, input: {prompt:"motion", ...(types.length && {media: types.map((type,i) => ({type, url:media[i]!.url}))})},
      parameters: {...expected, watermark:false, ...(roles.some(r=>r==="first_clip") ? {} : {duration:5})},
    });
    expect(http.requests[1]).toMatchObject({origin, method:"GET",path:"/api/v1/tasks/task-video-1"});
    expect(() => adapterFor(config.selected, http, workspace(id,"https://ws-demo.ap-southeast-1.maas.aliyuncs.com"))).toThrow();
  });

  it.each([true, false])("selects the requested Kling output when watermark is %s", async watermark => {
    const config = workspace("kling/kling-v4-video-generation");
    const video_url = "https://v4-fdl.kechuangai.com/video.mp4";
    const watermark_video_url = "https://v4-fdl.kechuangai.com/marked.mp4";
    const http = new ScriptedHttp(accepted(), reply({
      request_id: "request-video-1",
      output: { task_id: "task-video-1", task_status: "SUCCEEDED", video_url, watermark_video_url },
    }));
    const { adapter, materializer } = adapterFor(config.selected, http, config);
    await adapter.generate(request(config.selected, {parameters:{watermark}}), new AbortController().signal);
    expect(materializer.requests[0]?.source).toEqual({kind:"url", url: watermark ? watermark_video_url : video_url});
  });

  it("forwards a zero seed to Vidu Q4", async () => {
    const config = workspace("vidu/viduq4-preview_img2video");
    const http = new ScriptedHttp(accepted(), succeeded());
    const { adapter } = adapterFor(config.selected, http, config);
    await adapter.generate(request(config.selected, {
      source_media: [{kind:"first_frame", url:"https://example.test/start.png"}], parameters: {seed:0},
    }), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({parameters:{seed:0}});
  });

  it.each([
    ["kling/kling-v3-turbo-video-generation", ["last_frame"], {}],
    ["kling/kling-v3-turbo-video-generation", [], {resolution:"4K"}],
    ["kling/kling-v3-omni-video-generation", ["reference_video"], {audio:true}],
    ["kling/kling-v3-omni-video-generation", ["reference_video"], {duration:11}],
    ["kling/kling-v4-omni-reference-video-generation", Array(11).fill("reference_image"), {}],
    ["MiniMax/MiniMax-H3", ["first_frame","reference_video"], {}],
    ["MiniMax/MiniMax-H3", [], {ratio:"adaptive"}],
    ["MiniMax/MiniMax-H3", [], {duration:3}],
    ["pixverse/pixverse-v7-t2v", ["first_frame"], {}],
    ["pixverse/pixverse-v7-r2v", [], {}],
    ["vidu/viduq4-preview_img2video", [], {}],
    ["vidu/viduq4-preview_reference2video", Array(16).fill("reference_image"), {}],
  ] as const)("rejects incompatible %s inputs before uploading or billing", async (id, roles, parameters) => {
    const config = workspace(id);
    const http = new ScriptedHttp();
    const {adapter} = adapterFor(config.selected,http,config);
    const media = roles.map((kind, index) => ({kind,url:"https://example.org/" + index}));
    const invalid = { ...request(config.selected), ...(media.length && {source_media:media}), parameters };
    await failure(adapter.generate(invalid as ReturnType<typeof request>, new AbortController().signal),"CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });

  it("uploads local MiniMax inputs only to the workspace temporary store", async () => {
    const config = workspace("MiniMax/MiniMax-H3");
    const policy = () => reply({data:{upload_dir:"dashscope-instant/test", upload_host:"https://dashscope-file-test.oss-cn-beijing.aliyuncs.com",
      policy:"policy", signature:"signature", oss_access_key_id:"access", max_file_size_mb:100,
      x_oss_object_acl:"private",x_oss_forbid_overwrite:"true"}});
    const http = new ScriptedHttp(policy(),reply({}),policy(),reply({}),policy(),reply({}),accepted(),succeeded());
    const {adapter} = adapterFor(config.selected,http,{...config,disableTemporaryVideo:true});
    await adapter.generate(request(config.selected,{inputs:[input("reference_image","i"),input("reference_video","v"),input("reference_audio","a")]}),new AbortController().signal);
    expect(http.requests[0]).toMatchObject({path:"/api/v1/uploads",query:{model:"MiniMax/MiniMax-H3"}});
    expect(http.requests[6]).toMatchObject({headers:{"x-dashscope-ossresourceresolve":"enable"},json:{input:{media:[
      {type:"image_url",url:expect.stringMatching(/^oss:/u)}, {type:"feature",url:expect.stringMatching(/^oss:/u)},
      {type:"driving_audio",url:expect.stringMatching(/^oss:/u)},
    ]}}});
  });

  it.each(["wan3.0-video", "wan3.0-video-prime"])("binds and executes %s on a regional workspace", async id => {
    const config = workspace(id);
    const { selected, selectedBinding } = config;
    expect(selectedBinding.protocol).toMatchObject({
      protocol: "dashscope-video-wan3", operation: "dashscope-video", submission: "async-task",
      input_roles: ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"],
    });
    expect(selectedBinding.directVideo).toMatchObject({
      max_reference_images: 10, max_reference_videos: 5, max_reference_audio: 5, native_audio: true,
      max_duration_seconds: 30, min_duration_seconds: 2, last_frame_requires_first: true,
    });
    const route = dashScopeProductionCapability(id, selected.version)?.routes[0];
    expect(route?.duration_seconds).toEqual(Array.from({ length: 29 }, (_, i) => i + 2));
    expect(route?.output_sizes).toContainEqual({ width: 1280, height: 720 });
    const http = new ScriptedHttp(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http, config);
    const parameters = { seed: -1, audio: false, prompt_extend: false, watermark: true, duration: 30 };
    await adapter.generate(request(selected, { parameters }), new AbortController().signal);
    expect(http.requests[0]).toMatchObject({
      method: "POST", origin, path: "/api/v1/services/aigc/video-generation/video-synthesis",
      headers: { "x-dashscope-async": "enable" },
      json: { model: id, input: { prompt: "motion" }, parameters: { ...parameters, resolution: "720P", ratio: "16:9" } },
    });
    expect(http.requests[0]?.json).not.toHaveProperty("input.media");
    expect(http.requests[1]).toMatchObject({ method: "GET", origin, path: "/api/v1/tasks/task-video-1" });
    expect(() => adapterFor(selected, http, { selectedBinding })).toThrow();
  });

  it.each(["file", "link"])("accepts ordered Wan3 %s and reference inputs in media-only mode", async kind => {
    const config = workspace("wan3.0-video");
    const http = new ScriptedHttp(accepted(), succeeded());
    const { adapter } = adapterFor(config.selected, http, config);
    const media = [
      { kind: "reference_image", url: "https://example.test/cover.png" },
      { kind, url: "https://example.test/article" },
      { kind: "reference_video", url: "oss://dashscope-instant/test/clip.mp4" },
      { kind: "reference_audio", url: "https://example.test/track.mp3" },
    ];
    const parameters = { duration: -1, resolution: "480P", ratio: "21:9", seed: 2147483647 };
    await adapter.generate(request(config.selected, { source_media: media, prompt: "", parameters }), new AbortController().signal);
    expect(http.requests[0]?.headers).toMatchObject({ "x-dashscope-ossresourceresolve": "enable" });
    expect(http.requests[0]?.json).toEqual({
      model: config.selected.model_id, input: { media: media.map(({ kind: type, url }) => ({ type, url })) },
      parameters: { ...parameters, audio: true, prompt_extend: true, watermark: false },
    });
  });

  it.each([
    [["file", "link"], {}], [["file"], { prompt_extend: false }], [["last_frame"], {}],
    [["first_frame", "reference_image"], {}], [["reference_video"], { duration: 30 }],
    [Array(11).fill("reference_image"), {}], [[], { duration: 1 }], [[], { duration: 31 }],
    [[], { resolution: "4K" }], [[], { seed: -2 }], [[], { reference_task_type: "auto" }],
  ] as const)("rejects invalid Wan3 sources %j and parameters %j before upload or submission", async (roles, parameters) => {
    const config = workspace("wan3.0-video-prime");
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(config.selected, http, config);
    const media = roles.map((kind, index) => ({ kind, url: `https://example.test/${index}` }));
    await failure(adapter.generate(request(config.selected, {
      ...(media.length && { source_media: media }), parameters,
    }), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });

  it("uploads Wan3 audio and video through scoped OSS, keeping the image inline", async () => {
    const config = workspace("wan3.0-video");
    const policy = reply({ data: { upload_dir: "dashscope-instant/test", upload_host: "https://dashscope-file-test.oss-cn-beijing.aliyuncs.com",
      policy: "policy", signature: "signature", oss_access_key_id: "access", max_file_size_mb: 100,
      x_oss_object_acl: "private", x_oss_forbid_overwrite: "true" } });
    const http = new ScriptedHttp(policy, reply({}), policy, reply({}), accepted(), succeeded());
    const { adapter } = adapterFor(config.selected, http, { ...config, disableTemporaryVideo: true });
    await adapter.generate(request(config.selected, {
      inputs: [input("reference_audio", "a"), input("reference_image", "i"), input("reference_video", "v")],
    }), new AbortController().signal);
    expect(http.requests[0]).toMatchObject({ path: "/api/v1/uploads", query: { action: "getPolicy", model: "wan3.0-video" } });
    expect(http.requests[4]).toMatchObject({
      headers: { "x-dashscope-ossresourceresolve": "enable" },
      json: { input: { media: [
        { type: "reference_audio", url: expect.stringMatching(/^oss:.*\.wav$/u) },
        { type: "reference_image", url: "data:image/png;base64,AQ==" },
        { type: "reference_video", url: expect.stringMatching(/^oss:.*\.mp4$/u) },
      ] } },
    });
  });

  it("keeps a failed Wan3 download recoverable without a second submit", async () => {
    const config = workspace("wan3.0-video");
    const materializer = new FailsOnceMaterializer(materializerFailure("DOWNLOAD_FAILED", false));
    const http = new ScriptedHttp(accepted(), succeeded(), succeeded());
    const first = adapterFor(config.selected, http, { ...config, materializer });
    await failure(first.adapter.generate(request(config.selected), new AbortController().signal), "DOWNLOAD_FAILED");
    expect(first.store.current?.state).toBe("polling");
    const recovered = adapterFor(config.selected, http, {
      ...config, materializer, store: first.store, recovery: first.store.current!,
    });
    await recovered.adapter.generate(request(config.selected), new AbortController().signal);
    expect(http.requests.map(item => item.method)).toEqual(["POST", "GET", "GET"]);
    expect(first.store.current).toBeUndefined();
  });

  it("supports the Prime-only 4K HDR canvas and preserves the old profile for recovery", async () => {
    const config = workspace("happywan-prime");
    const http = new ScriptedHttp(accepted(), succeeded());
    const { adapter } = adapterFor(config.selected, http, config);
    await adapter.generate(request(config.selected, {
      width: 4096, height: 2160, parameters: { dynamic_range: "hdr" },
    }), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({ parameters: { resolution: "4K", ratio: "DCI", dynamic_range: "hdr", output_format: "mp4" } });
    expect(config.selectedBinding.directVideo?.output_sizes).toContainEqual({ width: 4096, height: 2160 });
    const old = { ...config.selected, parameter_schema: workspace("happywan").selected.parameter_schema };
    const selectedProfile = { ...config.selectedProfile, models: [old] };
    const selectedBinding = dashScopeCatalog(selectedProfile)[0]!;
    expect(selectedBinding.parameters.parameter_schema).toEqual(old.parameter_schema);
    expect(() => adapterFor(old, http, { selectedProfile, selectedBinding })).not.toThrow();
    expect(() => selectedBinding.parameters.parse({ resolution: "4K" })).toThrow();
  });

  it.each([
    ["happywan-prime", { resolution: "4K", output_format: "mov" }, []],
    ["happywan-prime", { resolution: "720P", dynamic_range: "hdr" }, []],
    ["happywan-prime", { ratio: "UHD" }, []],
    ["happywan-prime", { ratio: "DCI", resolution: "4K" }, [input("first_frame", "i")]],
    ["happywan", { resolution: "4K" }, []],
    ["happywan-prime-us", { resolution: "4K" }, []],
  ] as const)("rejects incompatible %s parameters %j before submission", async (id, parameters, inputs) => {
    const config = workspace(id, id.endsWith("-us") ? "https://ws-demo.us-east-1.maas.aliyuncs.com" : "https://ws-demo.cn-beijing.maas.aliyuncs.com");
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(config.selected, http, config);
    await failure(adapter.generate(request(config.selected, { inputs, parameters }), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
});

describe("DashScope Video adapter", () => {
  it("rejects a reference video limit on a binding without a reference video role", () => {
    const value = binding(model(I2V_MODEL_ID));
    expect(() => verifyDirectMediaModelBinding({ ...value, directVideo: {
      max_reference_images: 0, max_reference_audio: 0, max_reference_videos: 1,
      frames_and_references: "separate", last_frame_requires_first: true, audio_reference_requires_image: false,
      native_audio: false, default_generate_audio: false, output_sizes: [{width:1280,height:720}], min_duration_seconds: 2, max_duration_seconds: 5,
    } })).toThrow();
  });
  it.each([
    [I2V_MODEL_ID, "first_clip", "first_clip"], [R2V_MODEL_ID, "reference_video", "reference_video"],
    ["wan2.7-videoedit", "first_clip", "video"],
  ] as const)("sends hosted and authored video URLs with the %s protocol", async (id, role, wire) => {
    const selected = model(id);
    const url = "https://files.example.com/source.mov?ticket=authorized";
    for (const local of [true, false]) {
      const http = new ScriptedHttp(reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }), succeeded());
      const upload = vi.fn(async () => [url]);
      const { adapter } = adapterFor(selected, http, { uploadTemporaryVideo: upload });
      await adapter.generate(request(selected, { source_media: [local ? input(role, "v") : { kind: role, url }] }), new AbortController().signal);
      expect(http.requests[0]!.json).toMatchObject({ input: { media: [{ type: wire, url }] } });
      expect(upload).toHaveBeenCalledTimes(Number(local));
      expect(http.requests[0]!.headers).not.toHaveProperty("x-dashscope-ossresourceresolve");
    }
  });
  it.each([
    ["disabled","CONFIG_INVALID","configure"],["rate-limited","RATE_LIMITED","connect"],
    ["capacity","QUOTA_EXCEEDED","connect"],["unavailable","UPSTREAM_UNAVAILABLE","connect"],
  ] as const)("keeps beacon.host %s failures distinct before any provider submission", async (reason, code, phase) => {
    const selected = model(R2V_MODEL_ID), http = new ScriptedHttp();
    const { adapter, store } = adapterFor(selected, http, { uploadTemporaryVideo: async () => { throw new TemporaryVideoUploadError(reason); } });
    await expect(adapter.generate(request(selected, {inputs:[input("reference_video","v")]}),new AbortController().signal))
      .rejects.toMatchObject({ failure:{code,phase,detail:expect.stringContaining("beacon.host"),retryable:false} });
    expect(http.requests).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });
  it("fails before submission when a local reference requires an unconfigured temporary host", async () => {
    const selected = model(R2V_MODEL_ID), http = new ScriptedHttp();
    const { adapter } = adapterFor(selected, http, { disableTemporaryVideo: true });
    await failure(adapter.generate(request(selected, { inputs: [input("reference_video", "v")] }), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
  it("checks the whole inline budget before uploading the first clip", async () => {
    const selected = model("wan2.7-videoedit");
    const http = new ScriptedHttp();
    const upload = vi.fn(async () => ["https://files.example.com/video.mp4"]);
    const { resolver, opens } = resourcesWithMediaTypes({}, { image: 13 * 1024 * 1024 });
    const { adapter } = adapterFor(selected, http, { resourceResolver: resolver, uploadTemporaryVideo: upload });
    const images = Array.from({length: 4}, (_, index) => input("reference_image", "i", index));
    await failure(adapter.generate(request(selected, { inputs: [input("first_clip", "v"), ...images] }),
      new AbortController().signal), "CONFIG_INVALID");
    expect(upload).not.toHaveBeenCalled();
    expect(opens()).toBe(0);
    expect(http.requests).toHaveLength(0);
  });
  it.each([
    { returned: [] },
    { returned: ["https://media.example.test/one.mp4", "https://media.example.test/two.mp4"] },
  ])("refuses a temporary publication whose URL count differs from its grant count", async ({returned}) => {
    const selected = model(R2V_MODEL_ID), http = new ScriptedHttp();
    const {adapter} = adapterFor(selected, http, {uploadTemporaryVideo: async () => returned});
    await failure(adapter.generate(request(selected, {inputs:[input("reference_video", "v")]}), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
  it.each(["data:video/mp4;base64,AQ==","http://files.example.com/media.mp4","https://name:secret@files.example.com/media.mp4"])("refuses invalid temporary upload result %s", async unsafe => {
    const selected = model(R2V_MODEL_ID), http = new ScriptedHttp();
    const { adapter } = adapterFor(selected, http, { uploadTemporaryVideo: async () => [unsafe] });
    await failure(adapter.generate(request(selected, { inputs: [input("reference_video", "v")] }), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    ["happywan", "cn-beijing"], ["happywan-prime", "cn-beijing"], ["happywan-prime-us", "us-east-1"],
  ])("submits %s and polls its regional workspace", async (id, region) => {
    const selected = listDashScopeModelDescriptors().find(item => item.model_id === id)!;
    const origin = `https://ws-demo.${region}.maas.aliyuncs.com`;
    const selectedProfile = { ...profile(selected), endpoint: { kind: "https" as const, origin, proxy: null } };
    const [selectedBinding] = dashScopeCatalog(selectedProfile);
    const http = new ScriptedHttp(reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }), succeeded());
    const { adapter } = adapterFor(selected, http, { selectedBinding: selectedBinding!, selectedProfile });
    await adapter.generate(request(selected, { parameters: { duration: 45 } }), new AbortController().signal);
    expect(http.requests.map(item => [item.method, item.origin, item.path])).toEqual([
      ["POST", origin, "/api/v1/services/aigc/video-generation/video-synthesis"],
      ["GET", origin, "/api/v1/tasks/task-video-1"],
    ]);
    expect(http.requests[0]?.json).toMatchObject({ model: id, parameters: { duration: 45 } });
    expect(() => adapterFor(selected, http, { selectedBinding: selectedBinding! })).toThrow();
  });
  it("sends a large HappyWan reference image through regional OSS", async () => {
    const selected = listDashScopeModelDescriptors().find(item => item.model_id === "happywan")!;
    const origin = "https://ws-demo.cn-beijing.maas.aliyuncs.com";
    const selectedProfile = { ...profile(selected), endpoint: { kind: "https" as const, origin, proxy: null } };
    const selectedBinding = dashScopeCatalog(selectedProfile)[0]!;
    const oss = "https://dashscope-file-test.oss-cn-beijing.aliyuncs.com";
    const http = new ScriptedHttp(
      reply({ data: { upload_dir: "dashscope-instant/test", upload_host: oss, policy: "policy", signature: "signature",
        oss_access_key_id: "access", max_file_size_mb: 32, x_oss_object_acl: "private", x_oss_forbid_overwrite: "true" } }),
      reply({}), reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }), succeeded(),
    );
    const { resolver } = resourcesWithMediaTypes({}, { image: 9 * 1024 * 1024 });
    const upload = vi.fn(async () => ["https://files.example.com/video.mp4"]);
    const { adapter } = adapterFor(selected, http, { selectedBinding, selectedProfile, resourceResolver: resolver, uploadTemporaryVideo: upload });
    await adapter.generate(request(selected, { inputs: [input("reference_image", "i")] }), new AbortController().signal);
    expect(http.requests.map(item => [item.method, item.origin])).toEqual([["GET", origin], ["POST", oss], ["POST", origin], ["GET", origin]]);
    expect(http.requests[2]?.json).toMatchObject({ input: { media: [{ type: "reference_image", url: expect.stringMatching(/^oss:/u) }] } });
    expect(upload).not.toHaveBeenCalled();
  });
  it.each([
    ["wan2.7-i2v", I2V_MODEL_ID, ["first_frame"]],
    ["wan2.7-r2v", R2V_MODEL_ID, ["reference_image"]],
    ["wan2.7-t2v", T2V_MODEL_ID, []],
  ] as const)("dispatches the current model alias %s", async (model_id, originalId, roles) => {
    const selectedModel = { ...model(originalId), model_id, version: "provider-managed" };
    const selectedBinding = dashScopeCatalog(profile(selectedModel))[0]!;
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http, { selectedBinding });
    const inputs = roles.map((kind) => input(kind, "i"));
    await expect(adapter.generate(request(selectedModel, { inputs }), new AbortController().signal))
      .resolves.toMatchObject({ adapter: ADAPTER });
    expect(http.requests[0]).toMatchObject({
      path: "/api/v1/services/aigc/video-generation/video-synthesis",
      json: { model: model_id, input: roles.length ? { media: roles.map((type) => ({ type })) } : { prompt: "motion" } },
    });
  });

  it("exports the strict DashScope video adapter and lifecycle schemas", () => {
    expect(DashScopeVideoAdapter).toBeTypeOf("function");
    expect(dashScopeVideoAsyncAcceptedResponseSchema).toBeDefined();
    expect(dashScopeVideoAsyncPollResponseSchema).toBeDefined();
    expect(dashScopeVideoCancelResponseSchema).toBeDefined();
  });

  it.each([
    ["text-to-video", {
      duration: 10,
      input_video_duration: 0,
      output_video_duration: 10,
      ratio: "16:9",
      SR: 720,
      video_count: 1,
    }],
    ["image-to-video", {
      duration: 15,
      input_video_duration: 0,
      output_video_duration: 15,
      SR: 720,
      video_count: 1,
    }],
    ["reference-to-video", {
      duration: 15,
      input_video_duration: 5,
      output_video_duration: 10,
      ratio: "3:4",
      SR: 1080,
      video_count: 1,
    }],
    ["video-edit", {
      duration: 10.04,
      input_video_duration: 5.02,
      output_video_duration: 5.02,
      SR: 720,
      video_count: 1,
    }],
  ] as const)("accepts the official Wan 2.7 %s successful poll shape", (_label, usage) => {
    expect(() => dashScopeVideoAsyncPollResponseSchema.parse({
      output: {
        end_time: "2026-04-03 00:11:57.286",
        orig_prompt: "motion",
        scheduled_time: "2026-04-03 00:08:13.408",
        submit_time: "2026-04-03 00:08:03.576",
        task_id: "task-video-1",
        task_status: "SUCCEEDED",
        video_url: "https://dashscope-result.example/video.mp4",
      },
      request_id: "request-video-1",
      usage,
    })).not.toThrow();
  });

  it.each([
    ["unknown output field", { output: { extra: true } }],
    ["unknown usage field", { usage: { extra: true } }],
    ["invalid duration", { usage: { duration: -1 } }],
    ["invalid video count", { usage: { video_count: 2 } }],
    ["invalid resolution tier", { usage: { SR: 721 } }],
    ["invalid ratio", { usage: { ratio: "2:1" } }],
  ] as const)("ignores non-authoritative receipt metadata with %s", (_label, patch) => {
    const official = {
      output: {
        orig_prompt: "motion",
        task_id: "task-video-1",
        task_status: "SUCCEEDED",
        video_url: "https://dashscope-result.example/video.mp4",
      },
      request_id: "request-video-1",
      usage: {
        duration: 10,
        input_video_duration: 0,
        output_video_duration: 10,
        ratio: "16:9",
        SR: 720,
        video_count: 1,
      },
    };
    const outputPatch = "output" in patch ? patch.output : {};
    const usagePatch = "usage" in patch ? patch.usage : {};
    expect(() => dashScopeVideoAsyncPollResponseSchema.parse({
      ...official,
      output: { ...official.output, ...outputPatch },
      usage: { ...official.usage, ...usagePatch },
    })).not.toThrow();
  });

  it("accepts success without usage but still requires the video URL and task ID", () => {
    const original = {task_id: "task-video-1", task_status: "SUCCEEDED"};
    expect(() => dashScopeVideoAsyncPollResponseSchema.parse({output: {...original, video_url: "https://cdn.example/video.mp4"}})).not.toThrow();
    expect(() => dashScopeVideoAsyncPollResponseSchema.parse({output: original})).toThrow();
    expect(() => dashScopeVideoAsyncPollResponseSchema.parse({output: {task_status: "SUCCEEDED", video_url: "https://cdn.example/video.mp4"}})).toThrow();
  });

  it("registers the exact immutable wan2.7-t2v async video binding", () => {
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
    expect(selectedBinding.protocol.input_roles).toEqual(["reference_audio"]);
  });

  it("registers all and only the characterized DashScope video model bindings", () => {
    const selectedModels = [
      model("wan2.6-i2v"),
      model(I2V_MODEL_ID),
      model(R2V_MODEL_ID),
      model(T2V_MODEL_ID),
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
    const registry=new ImmutableProviderRegistrySnapshot({concurrency:new ProviderConcurrencyRegistry(new TestClock()),http:{} as never,invocation_scopes_by_profile:{[selectedProfile.profile_id]:["agent-interactive","direct"]},registrations:[registration],snapshot:snapshot(selectedProfile)});
    expect(registry.productionCapabilities({provider_id:"dashscope",profile_id:selectedProfile.profile_id,model_id:I2V_MODEL_ID},"video")?.routes[1]?.id).toBe("first-frame-driving-audio");
    expect(registration.createVideo).toBeTypeOf("function");
    expect(() => createDashScopeRegistration(
      selectedProfile,
      selectedBindings.slice(0, -1),
      { video: {} } as never,
    )).toThrow(TypeError);
  });

  it("rejects widened and narrowed provider parameter schemas by canonical equality", () => {
    const t2v = parameterDefinitions(T2V_MODEL_ID);
    const i2v = parameterDefinitions(I2V_MODEL_ID);
    const r2v = parameterDefinitions(R2V_MODEL_ID);
    const edit = parameterDefinitions("wan2.7-videoedit");
    const cases: readonly [VideoModelId, DirectMediaParameterDefinitions][] = [
      [T2V_MODEL_ID, { ...t2v, duration: { default: 5, kind: "integer", maximum: 16, minimum: 2 } }],
      [T2V_MODEL_ID, { ...t2v, duration: { default: 5, kind: "integer", maximum: 15, minimum: 3 } }],
      [T2V_MODEL_ID, { ...t2v, resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P", "2160P"] } }],
      [T2V_MODEL_ID, { ...t2v, ratio: { default: "16:9", kind: "enum", values: ["16:9", "9:16", "1:1", "4:3"] } }],
      [I2V_MODEL_ID, { ...i2v, ratio: { kind: "enum", values: VIDEO_RATIOS } }],
      [I2V_MODEL_ID, { ...i2v, resolution: { default: "1080P", kind: "enum", values: ["1080P"] } }],
      [R2V_MODEL_ID, { ...r2v, duration: { default: 5, kind: "integer", maximum: 10, minimum: 2 } }],
      ["wan2.7-videoedit", { ...edit, duration: { default: 0, kind: "enum", values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } }],
    ];

    for (const [modelId, definitions] of cases) {
      const validator = createDirectMediaParameterValidator(definitions);
      const selectedModel = {
        ...model(modelId),
        parameter_schema: validator.parameter_schema,
      };
      expect(() => createDashScopeRegistration(
        profile(selectedModel),
        [binding(selectedModel, validator)],
        { video: {} } as never,
      )).toThrow(TypeError);
    }
  });

  it.each([
    [I2V_MODEL_ID, "wan2.7-i2v", I2V_VERSION],
    [R2V_MODEL_ID, "wan2.7-r2v", R2V_VERSION],
    [T2V_MODEL_ID, "wan2.7-t2v", T2V_VERSION],
  ] as const)("rejects mutable and synthetic identities for %s before adapter creation", (
    exactModelId,
    mutableModelId,
    exactVersion,
  ) => {
    const validator = parameters(exactModelId);
    const selectedModel: ModelDescriptor = {
      ...model(exactModelId),
      model_id: mutableModelId,
      parameter_schema: validator.parameter_schema,
      version: DEFAULT_VERSION,
    };
    const selectedBinding = createDirectMediaModelBinding({
      model: selectedModel,
      parameters: validator,
      profile_id: PROFILE_ID,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "video",
        input_roles: inputRoles(exactModelId),
        model_id: selectedModel.model_id,
        model_version: selectedModel.version,
        operation: "dashscope-video",
        output_policy: "dashscope-managed",
        protocol: protocolFor(exactModelId),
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

    const syntheticModel = {
      ...model(exactModelId),
      version: DEFAULT_VERSION,
    };
    const exactProtocol = binding(model(exactModelId)).protocol;
    const syntheticBinding = createDirectMediaModelBinding({
      model: syntheticModel,
      parameters: validator,
      profile_id: PROFILE_ID,
      protocol: createDirectMediaProtocolBinding({
        adapter: exactProtocol.adapter,
        capability: exactProtocol.capability,
        input_roles: exactProtocol.input_roles,
        model_id: exactProtocol.model_id,
        model_version: DEFAULT_VERSION,
        operation: exactProtocol.operation,
        output_policy: exactProtocol.output_policy,
        protocol: exactProtocol.protocol,
        provider_id: exactProtocol.provider_id,
        submission: exactProtocol.submission,
        supports_cancel: exactProtocol.supports_cancel,
        version: exactProtocol.version,
      }),
    });
    expect(exactVersion).not.toBe(DEFAULT_VERSION);
    expect(() => createDashScopeRegistration(
      profile(syntheticModel),
      [syntheticBinding],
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
      selection: {
        model_id: "wan2.7-r2v",
        profile_id: PROFILE_ID,
        provider_id: "dashscope",
      },
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    { modelId: T2V_MODEL_ID, roles: [], width: 1080, height: 1920, wire: { ratio: "9:16", resolution: "1080P" } },
    { modelId: R2V_MODEL_ID, roles: ["reference_image"], width: 960, height: 960, wire: { ratio: "1:1", resolution: "720P" } },
    { modelId: I2V_MODEL_ID, roles: ["first_frame"], width: 720, height: 1280, wire: { resolution: "720P" } },
    { modelId: "wan2.6-i2v", roles: ["first_frame"], width: 720, height: 1280, wire: { resolution: "720P" } },
  ] as const)("sends authored duration and canvas for $modelId", async ({ modelId, roles, width, height, wire }) => {
    const selected = model(modelId);
    const http = new ScriptedHttp(reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, {
      width, height, inputs: roles.map(role => input(role, "i")), minimum_duration_seconds: 8.25,
    }), new AbortController().signal);

    const body = http.requests[0]!.json;
    expect(body).toMatchObject({ parameters: { ...wire, duration: 9 } });
    if (modelId === I2V_MODEL_ID) expect(body).not.toHaveProperty("parameters.ratio");
  });

  it("rejects an inferred R2V duration above ten with a reference video before I/O", async () => {
    const selected = model(R2V_MODEL_ID);
    const http = new ScriptedHttp();
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const { adapter } = adapterFor(selected, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selected, {
      inputs: [input("reference_video", "v")], minimum_duration_seconds: 10.1,
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it("submits, persists, polls, and materializes immutable wan2.7-t2v exactly once", async () => {
    const selectedModel = model();
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" }, request_id: "request-video-1" }),
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" }, request_id: "request-video-1" }),
      reply({
        output: {
          end_time: "2026-08-02 18:00:02.000",
          orig_prompt: "motion",
          submit_time: "2026-08-02 18:00:00.000",
          task_id: "task-video-1",
          task_status: "SUCCEEDED",
          video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
        },
        request_id: "request-video-1",
        usage: {
          duration: 5,
          input_video_duration: 0,
          output_video_duration: 5,
          ratio: "16:9",
          SR: 720,
          video_count: 1,
        },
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
        model: T2V_MODEL_ID,
        parameters: {
          duration: 5,
          prompt_extend: true,
          ratio: "16:9",
          resolution: "720P",
          watermark: false,
        },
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

  it("maps one task-owned T2V reference audio resource to input.audio_url", async () => {
    const selectedModel = model(T2V_MODEL_ID);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [input("reference_audio", "a")],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: {
        audio_url: "data:audio/wav;base64,Aw==",
        prompt: "motion",
      },
      model: T2V_MODEL_ID,
      parameters: {
        duration: 5,
        prompt_extend: true,
        ratio: "16:9",
        resolution: "720P",
        watermark: false,
      },
    });
  });

  it("accepts BMP for a Wan 2.7 image input through resource preparation", async () => {
    const selectedModel = model(I2V_MODEL_ID);
    const media = resourcesWithMediaTypes({ image: "image/bmp" });
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: media.resolver });

    await adapter.generate(request(selectedModel, {
      inputs: [input("first_frame", "i")],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({
      input: {
        media: [{ type: "first_frame", url: "data:image/bmp;base64,AQ==" }],
      },
    });
    expect(media.opens()).toBe(1);
  });

  it.each([
    [
      "JPEG image/jpeg",
      I2V_MODEL_ID,
      [input("first_frame", "i", 0)],
      { image: "image/jpeg" },
      {
        media: [{ type: "first_frame", url: "data:image/jpeg;base64,AQ==" }],
        prompt: "motion",
      },
    ],
    [
      "WEBP image/webp",
      R2V_MODEL_ID,
      [input("reference_image", "i", 0)],
      { image: "image/webp" },
      {
        media: [{ type: "reference_image", url: "data:image/webp;base64,AQ==" }],
        prompt: "motion",
      },
    ],
    [
      "MOV video/quicktime",
      "wan2.7-videoedit",
      [input("first_clip", "v", 0)],
      { video: "video/quicktime" },
      {
        media: [{ type: "video", url: "https://files.example.com/fixture-video" }],
        prompt: "motion",
      },
    ],
    [
      "MP3 audio/mpeg",
      T2V_MODEL_ID,
      [input("reference_audio", "a", 0)],
      { audio: "audio/mpeg" },
      {
        audio_url: "data:audio/mpeg;base64,AQ==",
        prompt: "motion",
      },
    ],
  ] as const)("accepts official %s input through resource preparation", async (
    _label,
    modelId,
    inputs,
    mediaTypes,
    expectedInput,
  ) => {
    const selectedModel = model(modelId);
    const media = resourcesWithMediaTypes(mediaTypes);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: media.resolver });

    await adapter.generate(request(selectedModel, { inputs }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({ input: expectedInput });
    expect(media.opens()).toBe(1);
  });

  it.each([
    ["T2V custom AAC audio", T2V_MODEL_ID, [input("reference_audio", "a", 0)], { audio: "audio/aac" }],
    ["I2V GIF frame", I2V_MODEL_ID, [input("first_frame", "i", 0)], { image: "image/gif" }],
    ["I2V WebM clip", I2V_MODEL_ID, [input("first_clip", "v", 0)], { video: "video/webm" }],
    ["I2V AAC driving audio", I2V_MODEL_ID, [input("first_frame", "i", 0), input("driving_audio", "a", 1)], { audio: "audio/aac" }],
    ["R2V GIF reference", R2V_MODEL_ID, [input("reference_image", "i", 0)], { image: "image/gif" }],
    ["R2V WebM reference", R2V_MODEL_ID, [input("reference_video", "v", 0)], { video: "video/webm" }],
    ["R2V AAC reference voice", R2V_MODEL_ID, [input("reference_image", "i", 0), input("reference_audio", "a", 1)], { audio: "audio/aac" }],
    ["video-edit WebM clip", "wan2.7-videoedit", [input("first_clip", "v", 0)], { video: "video/webm" }],
    ["video-edit GIF reference", "wan2.7-videoedit", [input("first_clip", "v", 0), input("reference_image", "i", 1)], { image: "image/gif" }],
  ] as const)("rejects %s during resource preparation before provider network I/O", async (
    _label,
    modelId,
    inputs,
    mediaTypes,
  ) => {
    const selectedModel = model(modelId);
    const media = resourcesWithMediaTypes(mediaTypes);
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: media.resolver });

    await failure(adapter.generate(request(selectedModel, { inputs }), new AbortController().signal), "CONFIG_INVALID");

    expect(http.requests).toHaveLength(0);
  });

  it("rejects T2V custom audio above the provider 15 MiB ceiling before opening it", async () => {
    const selectedModel = model(T2V_MODEL_ID);
    const media = resourcesWithMediaTypes(
      { audio: "audio/mpeg" },
      { audio: (15 * 1024 * 1024) + 1 },
    );
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: media.resolver });

    await failure(adapter.generate(request(selectedModel, {
      inputs: [input("reference_audio", "a")],
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(media.opens()).toBe(0);
    expect(http.requests).toHaveLength(0);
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
      parameters: { duration: 5, resolution: "720P", shot_type: "single", watermark: false },
    });
  });

  it("builds immutable wan2.7-i2v media roles in characterized order", async () => {
    const selectedModel = model(I2V_MODEL_ID);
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
      model: I2V_MODEL_ID,
      parameters: {
        duration: 5,
        prompt_extend: true,
        resolution: "720P",
        watermark: false,
      },
    });
  });

  it("requires the resolver expected kind to match the resource role", async () => {
    const resolver = resources();
    const audio = request(model(I2V_MODEL_ID), {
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
            url: "https://files.example.com/fixture-video",
          },
        ],
        prompt: "motion",
      },
      model: R2V_MODEL_ID,
      parameters: {
        duration: 5,
        prompt_extend: true,
        ratio: "16:9",
        resolution: "720P",
        watermark: false,
      },
    });
  });

  it("accepts one R2V first frame plus five visual references without counting voices as subjects", async () => {
    const selectedModel = model(R2V_MODEL_ID);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [
        input("first_frame", "i", 0),
        input("reference_image", "i", 1),
        input("reference_audio", "a", 2),
        input("reference_image", "i", 3),
        input("reference_image", "i", 4),
        input("reference_image", "i", 5),
        input("reference_image", "i", 6),
      ],
      parameters: { duration: 15 },
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({
      input: {
        media: [
          { type: "first_frame", url: "data:image/png;base64,AQ==" },
          {
            reference_voice: "data:audio/wav;base64,Aw==",
            type: "reference_image",
            url: "data:image/png;base64,AQ==",
          },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
        ],
      },
      parameters: { duration: 15 },
    });
  });

  it("rejects R2V duration above ten when a reference video is present before I/O", async () => {
    const selectedModel = model(R2V_MODEL_ID);
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selectedModel, {
      inputs: [input("reference_video", "v")],
      parameters: { duration: 15 },
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it("maps one video-edit clip and up to four reference images", async () => {
    const selectedModel = model("wan2.7-videoedit");
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [
        input("first_clip", "v", 0),
        input("reference_image", "i", 1),
        input("reference_image", "i", 2),
        input("reference_image", "i", 3),
        input("reference_image", "i", 4),
      ],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: {
        media: [
          { type: "video", url: "https://files.example.com/fixture-video" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
          { type: "reference_image", url: "data:image/png;base64,AQ==" },
        ],
        prompt: "motion",
      },
      model: "wan2.7-videoedit",
      parameters: {
        audio_setting: "auto",
        duration: 0,
        prompt_extend: true,
        resolution: "1080P",
        watermark: false,
      },
    });
  });

  it("preserves the official first-clip plus last-frame I2V combination", async () => {
    const selectedModel = model(I2V_MODEL_ID);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      inputs: [input("first_clip", "v", 0), input("last_frame", "i", 1)],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({
      input: {
        media: [
          { type: "first_clip", url: "https://files.example.com/fixture-video" },
          { type: "last_frame", url: "data:image/png;base64,AQ==" },
        ],
      },
      model: I2V_MODEL_ID,
    });
  });

  it("forwards characterized optional t2v parameters without renaming", async () => {
    const selectedModel = model(T2V_MODEL_ID);
    const http = new ScriptedHttp(
      reply({ output: { task_id: "task-video-1", task_status: "PENDING" } }),
      succeeded(),
    );
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      parameters: {
        duration: 15,
        negative_prompt: "low quality",
        prompt_extend: true,
        ratio: "16:9",
        resolution: "1080P",
        seed: 42,
        watermark: true,
      },
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toEqual({
      input: { negative_prompt: "low quality", prompt: "motion" },
      model: T2V_MODEL_ID,
      parameters: {
        duration: 15,
        prompt_extend: true,
        ratio: "16:9",
        resolution: "1080P",
        seed: 42,
        watermark: true,
      },
    });
  });

  it.each([undefined, 8])("recovers a persisted task without resolving inputs or submitting again (minimum %s)", async (minimum) => {
    const selectedModel = model(I2V_MODEL_ID);
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const original = request(selectedModel, {
      inputs: [input("first_frame", "i")],
      ...(minimum === undefined ? {} : { minimum_duration_seconds: minimum, parameters: { duration: 5 } }),
    });
    const persisted = createDirectMediaTaskRecovery({
      request_digest: createHash("sha256").update(canonicalProviderJson(original)).digest("hex"),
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

    await adapter.generate(original, new AbortController().signal);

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
    const terminal = await failure(nestedAdapter.adapter.generate(request(selectedModel), new AbortController().signal), "UPSTREAM_REJECTED");
    expect(terminal.failure).toMatchObject({ detail: "DASHSCOPE_VIDEO_TERMINAL_FAILURE:invalid_request", retryable: false, phase: "poll" });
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
    ["text video with an unsupported image role", T2V_MODEL_ID, [input("first_frame", "i", 0)]],
    ["text video with repeated custom audio", T2V_MODEL_ID, [input("reference_audio", "a", 0), input("reference_audio", "a", 1)]],
    ["wan media without a source", I2V_MODEL_ID, []],
    ["wan media with both frame and clip", I2V_MODEL_ID, [input("first_frame", "i", 0), input("first_clip", "v", 1)]],
    ["wan clip with driving audio", I2V_MODEL_ID, [input("first_clip", "v", 0), input("driving_audio", "a", 1)]],
    ["reference model without a visual reference", R2V_MODEL_ID, [input("first_frame", "i", 0)]],
    ["orphan reference audio", R2V_MODEL_ID, [input("reference_audio", "a", 0), input("reference_video", "v", 1)]],
    ["reference voice attached to a first frame", R2V_MODEL_ID, [input("first_frame", "i", 0), input("reference_audio", "a", 1), input("reference_image", "i", 2)]],
    ["more than five R2V visual references", R2V_MODEL_ID, [
      input("reference_image", "i", 0),
      input("reference_image", "i", 1),
      input("reference_image", "i", 2),
      input("reference_video", "v", 3),
      input("reference_video", "v", 4),
      input("reference_video", "v", 5),
    ]],
    ["video edit without a clip", "wan2.7-videoedit", [input("reference_image", "i", 0)]],
    ["video edit with more than four reference images", "wan2.7-videoedit", [
      input("first_clip", "v", 0),
      input("reference_image", "i", 1),
      input("reference_image", "i", 2),
      input("reference_image", "i", 3),
      input("reference_image", "i", 4),
      input("reference_image", "i", 5),
    ]],
  ] as const)("rejects %s before resource resolution or network", async (_label, modelId, inputs) => {
    const selectedModel = model(modelId);
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: resolver });

    await failure(adapter.generate(request(selectedModel, { inputs }), new AbortController().signal), "CONFIG_INVALID");

    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it("rejects a video over its document upload limit before opening it", async () => {
    const selectedModel = model("wan2.7-videoedit");
    let opened = false;
    const tooLarge = 100 * 1024 * 1024 + 1;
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
