import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";

import {
  ProviderOperationError,
  videoGenerationRequestSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type ProviderFailureCode,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  createVolcengineArkBindings as volcengineArkCatalog,
  createVolcengineArkRegistration,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  ProviderConcurrencyRegistry,
  SeedanceVideoAdapter,
  seedanceVideoAcceptedResponseSchema,
  seedanceVideoCancelResponseSchema,
  seedanceVideoParameterValidator,
  seedanceVideoPollResponseSchema,
  seedanceVideoRequestSchema,
  seedreamImageParameterValidator,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTransition,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type { ProviderHttpResponse, ProviderMediaHttpRequest, ProviderMediaHttpTransport } from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { DirectMediaOutputDownloadPolicy } from "@onepix/resources";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const MATERIALIZER_ADAPTER = { id: "direct-media-materializer", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedance-2-0-260128";
const VERSION = "260128";
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;

const PARAMETERS = createDirectMediaParameterValidator({
  duration: { kind: "integer", maximum: 15, minimum: 4 },
  frames: { kind: "integer", maximum: 289, minimum: 29 },
  generate_audio: { default: false, kind: "boolean" },
  ratio: { default: "adaptive", kind: "enum", values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
  resolution: { default: "720p", kind: "enum", values: ["480p", "720p"] },
  return_last_frame: { default: false, kind: "boolean" },
  seed: { kind: "integer", maximum: 4_294_967_295, minimum: -1 },
  watermark: { default: false, kind: "boolean" },
}, { exactly_one_of: ["duration", "frames"] });

const MODEL: ModelDescriptor = {
  adapter: ADAPTER, capabilities: ["video"], input_modalities: ["text", "image", "video"],
  model_id: MODEL_ID, output_modalities: ["video"], parameter_schema: PARAMETERS.parameter_schema,
  provider_id: "volcengine-ark", verified: true, version: VERSION,
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER, alias: "volcengine-ark", config: {},
  credential_kind: "bearer", credential_ref: CREDENTIAL_REF,
  display_name: "Volcengine Ark", enabled: true,
  endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
  limits: { concurrency: 2, connect_timeout_ms: 100, first_byte_timeout_ms: 100, idle_timeout_ms: 100,
    max_attempts: 2, retry_base_delay_ms: 1, retry_max_delay_ms: 10, total_timeout_ms: 1_000 },
  models: [MODEL], profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "volcengine-ark", result_origins: [],
  template_id: "volcengine-ark-media", template_version: 1,
};

function seedreamModel(): ModelDescriptor {
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: ["text", "image"],
    model_id: "doubao-seedream-5-0-260128",
    output_modalities: ["image"],
    parameter_schema: seedreamImageParameterValidator.parameter_schema,
    provider_id: "volcengine-ark",
    verified: true,
    version: VERSION,
  };
}

function binding(model = MODEL, overrides: Record<string, unknown> = {}) {
  return createDirectMediaModelBinding({
    model, parameters: PARAMETERS, profile_id: PROFILE.profile_id,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER, capability: "video", input_roles: ["first_frame", "reference_video"],
      model_id: model.model_id, model_version: model.version, operation: "ark-video",
      output_policy: "ark-managed", protocol: "ark-video-v3-async", provider_id: model.provider_id,
      submission: "async-task", supports_cancel: true, version: "1.0.0", ...overrides,
    } as never),
  });
}

function snapshot(profile = PROFILE): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: { video: {
      model_id: MODEL_ID,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    } },
    agent_defaults: {}, profiles: [profile], revision: 14, schema_version: 6,
  });
}

function request(overrides: Record<string, unknown> = {}) {
  return videoGenerationRequestSchema.parse({
    correlation_id: CORRELATION_ID, height: 720, inputs: [], parameters: { duration: 5 },
    prompt: "A paper kite rises into a clear sky",
    selection: {
      model_id: MODEL_ID,
      profile_id: PROFILE.profile_id,
      provider_id: PROFILE.provider_id,
    },
    task_id: TASK_ID, width: 1280, ...overrides,
  });
}

function firstFrame() {
  return { kind: "first_frame" as const, resource: {
    digest: "a".repeat(64), id: "res_01j0000000000000000000000i",
    schema_version: 1 as const, task_id: TASK_ID,
  } };
}

class Clock implements ProviderSemaphoreClock {
  nowMs = 0;
  now(): number { return this.nowMs; }
  setTimeout(_callback: () => void, _delayMs: number): unknown { return 1; }
  clearTimeout(_handle: unknown): void {}
}

class Http implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  constructor(readonly scripts: Array<ProviderHttpResponse | ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)> = []) {}
  async request(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const next = this.scripts.shift();
    if (next === undefined) throw new Error("Unexpected HTTP request");
    return typeof next === "function" ? next(input, signal) : next;
  }
}

class Store implements DirectMediaTaskBindingStore {
  current: DirectMediaTaskRecovery | undefined;
  readonly events: string[] = [];
  readonly completions: DirectMediaTaskCompletion[] = [];
  constructor(current?: DirectMediaTaskRecovery) { this.current = current; }
  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind"); this.current = createDirectMediaTaskRecovery(input); return this.current;
  }
  async require(identity: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    this.events.push("require");
    if (this.current === undefined || directMediaTaskIdentityKey(this.current) !== directMediaTaskIdentityKey(identity)) throw new Error("missing");
    return this.current;
  }
  async transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery> {
    this.events.push(`state:${input.next_state}`);
    if (this.current === undefined) throw new Error("missing");
    this.current = transitionDirectMediaTaskRecovery(this.current, input); return this.current;
  }
  async complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery> {
    this.events.push("complete");
    if (this.current === undefined) throw new Error("missing");
    this.completions.push(input); const value = this.current; this.current = undefined; return value;
  }
}

class Materializer {
  readonly requests: DirectMediaMaterializationRequest[] = [];
  constructor(
    readonly events: string[] = [],
    readonly policy?: DirectMediaOutputDownloadPolicy,
    readonly rejection?: ProviderOperationError,
  ) {}
  async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.events.push("materialize"); this.requests.push(input);
    if (this.policy !== undefined && input.source.kind === "url") this.policy.review(input.source.url, ["93.184.216.34"]);
    if (this.rejection !== undefined) throw this.rejection;
    return directMediaMaterializedResultSchema.parse({
      artifact: { digest: "d".repeat(64), id: "art_01j00000000000000000000000", kind: "video", schema_version: 1, task_id: input.task_id },
      duration_seconds: 5, height: 720, kind: "video", mime_type: "video/mp4", task_id: input.task_id, width: 1280,
    });
  }
}

const boundary = createProviderMediaHttpBoundary();
const resources: DirectMediaResourceResolver = { async resolve() {
  const bytes = Uint8Array.of(1);
  return { content_type: "image/png", filename: "first.png", size: 1,
    grant: boundary.grantIssuer.issue({ byte_length: 1, content_type: "image/png", filename: "first.png", kind: "image", async *open() { yield bytes; } }) };
} };

function response(body: unknown, status = 200): ProviderHttpResponse {
  return { body: new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)), headers: {}, status };
}
function accepted() { return response({ id: "cgt-1" }); }
function state(status: "queued" | "running" | "cancelled") {
  return response({ created_at: 1, id: "cgt-1", model: MODEL_ID, status, updated_at: 2 });
}
function succeeded(url = "https://result-01.tos-cn-beijing.volces.com/video.mp4?X-Tos-Signature=secret") {
  return response({ content: { video_url: url }, created_at: 1, duration: 5, framespersecond: 24,
    generate_audio: false, id: "cgt-1", model: MODEL_ID, ratio: "16:9", resolution: "720p", seed: 42,
    status: "succeeded", updated_at: 2, usage: { completion_tokens: 1000, total_tokens: 1000 } });
}

function materializerError(code: ProviderFailureCode, retryable: boolean): ProviderOperationError {
  return new ProviderOperationError({
    adapter: MATERIALIZER_ADAPTER, code, correlation_id: CORRELATION_ID,
    detail: "Direct media materializer failed", phase: "download",
    provider_id: "provider-core", retryable,
  });
}

function adapterFor(http: Http, options: { uploadTemporaryVideo?: TemporaryVideoUpload; clock?: Clock; materializer?: Materializer; recovery?: DirectMediaTaskRecovery;
  profile?: SafeProviderProfileV4; resolver?: DirectMediaResourceResolver; selectedBinding?: ReturnType<typeof binding>; store?: Store } = {}) {
  const clock = options.clock ?? new Clock();
  const profile = options.profile ?? PROFILE;
  const store = options.store ?? new Store(options.recovery);
  const materializer = options.materializer ?? new Materializer(store.events);
  const observeFailure = vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
    digest: "f".repeat(64), kind: "safe-failure" as const, task_id: recovery.identity.task_id,
  }));
  return { adapter: new SeedanceVideoAdapter(profile, MODEL, options.selectedBinding ?? binding(), {
    clock, concurrency: new ProviderConcurrencyRegistry(clock), materializer, media: http,
    observe_failure: observeFailure, poll_interval_ms: 1,
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
    ...(options.uploadTemporaryVideo && { uploadTemporaryVideo: options.uploadTemporaryVideo }),
    resources: options.resolver ?? resources, snapshot: snapshot(profile),
    sleeper: { sleep: async (ms: number) => { clock.nowMs += ms; } }, store,
  }), materializer, observeFailure, store };
}

async function fails(promise: Promise<unknown>, code: string, retryable?: boolean) {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, ...(retryable === undefined ? {} : { retryable }) } });
  return error as ProviderOperationError;
}

describe("Volcengine Ark binding catalog", () => {
  it("builds exact Seedream and Seedance bindings in provider order", () => {
    const catalog = volcengineArkCatalog({
      ...PROFILE,
      models: [MODEL, seedreamModel()],
    });

    expect(catalog.map((entry) => entry.protocol.model_id)).toEqual([
      "doubao-seedream-5-0-260128",
      MODEL_ID,
    ]);
    expect(catalog.map((entry) => entry.parameters)).toEqual([
      seedreamImageParameterValidator,
      seedanceVideoParameterValidator,
    ]);
    expect(catalog.map((entry) => ({
      input_roles: entry.protocol.input_roles,
      operation: entry.protocol.operation,
      output_policy: entry.protocol.output_policy,
      protocol: entry.protocol.protocol,
      submission: entry.protocol.submission,
      supports_cancel: entry.protocol.supports_cancel,
    }))).toEqual([
      { input_roles: ["reference_image"], operation: "ark-image", output_policy: "base64-only", protocol: "ark-image-v3-sync", submission: "synchronous", supports_cancel: false },
      { input_roles: ["first_frame", "reference_video"], operation: "ark-video", output_policy: "ark-managed", protocol: "ark-video-v3-async", submission: "async-task", supports_cancel: true },
    ]);
    expect(catalog.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it("rejects unknown models, duplicates, and wrong adapter/provider identity", () => {
    const invalidProfiles: SafeProviderProfileV4[] = [
      { ...PROFILE, models: [{ ...MODEL, model_id: "doubao-seedance-unknown" }] },
      { ...PROFILE, models: [MODEL, MODEL] },
      { ...PROFILE, adapter: { id: "volcengine-other", version: "1.0.0" } },
      { ...PROFILE, provider_id: "volcengine-other" },
      { ...PROFILE, models: [{ ...MODEL, adapter: { id: "volcengine-other", version: "1.0.0" } }] },
      { ...PROFILE, models: [{ ...MODEL, provider_id: "volcengine-other" }] },
    ];

    for (const invalid of invalidProfiles) {
      expect(() => volcengineArkCatalog(invalid)).toThrow(TypeError);
    }
  });
});

describe("Seedance Video", () => {
  it.each(["succeeded", "running", "cancelled"] as const)(
    "downloads an accepted cloud task with one GET and leaves generation untouched when %s",
    async status => {
      const selectedBinding = binding();
      const accepted = createDirectMediaTaskRecovery({
        credential_ref: CREDENTIAL_REF, external_task_ref: "cgt-1", model: MODEL,
        request_digest: createHash("sha256").update(canonicalProviderJson(request())).digest("hex"),
        profile: PROFILE, protocol: selectedBinding.protocol, snapshot: snapshot(), task_id: TASK_ID,
      });
      const recovery = transitionDirectMediaTaskRecovery(accepted, {
        identity: accepted.identity, expected_state: "submitted", next_state: "polling",
      });
      const http = new Http([status === "succeeded" ? succeeded() : state(status), succeeded()]);
      const resolver = { resolve: vi.fn(async () => { throw new Error("no input resolution"); }) };
      const result = adapterFor(http, {recovery, selectedBinding, resolver});
      const download = result.adapter.downloadAccepted(new AbortController().signal);
      if (status === "succeeded") {
        await expect(download).resolves.toMatchObject({task_id: TASK_ID, kind: "video", artifact: {task_id: TASK_ID}});
      } else {
        await expect(download).rejects.toThrow();
      }
      expect(http.requests).toMatchObject([{method: "GET", path: "/api/v3/contents/generations/tasks/cgt-1"}]);
      expect(result.materializer.requests).toHaveLength(status === "succeeded" ? 1 : 0);
      expect(result.store.events).toEqual(status === "succeeded" ? ["require", "materialize"] : ["require"]);
      expect(result.observeFailure).not.toHaveBeenCalled();
      expect(resolver.resolve).not.toHaveBeenCalled();
    },
  );


  it("uses a five-second default for new tasks with no duration override", async () => {
    const http = new Http([accepted(), succeeded()]);
    const {adapter} = adapterFor(http);
    await adapter.generate(request({parameters: {}}), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({duration: 5});
  });

  it("submits exact public reference video URLs and uploads only selected local videos", async () => {
    const authored = "https://assets.example.org/reference.mp4?signature=abcdef";
    const hosted = "https://selected-video.beacon.host/video-1.mp4";
    const grant = boundary.grantIssuer.issue({ byte_length: 1, content_type: "video/mp4", filename: "selected.mp4", kind: "video", async *open() { yield Uint8Array.of(1); } });
    const resolveVideoUpload = vi.fn(async () => ({ grant, size: 1, filename: "selected.mp4", content_type: "video/mp4" }));
    const upload = vi.fn(async () => [hosted]);
    const http = new Http([accepted(), succeeded()]);
    const { adapter } = adapterFor(http, { resolver: { ...resources, resolveVideoUpload }, uploadTemporaryVideo: upload });
    await adapter.generate(request({ source_media: [
      { kind: "reference_video", url: authored },
      { kind: "reference_video", resource: firstFrame().resource },
    ] }), new AbortController().signal);
    expect(resolveVideoUpload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(http.requests[0]?.json).toMatchObject({ content: [
      { type: "text" },
      { type: "video_url", role: "reference_video", video_url: { url: authored } },
      { type: "video_url", role: "reference_video", video_url: { url: hosted } },
    ] });
  });

  it("rejects a local reference video before submitting when temporary hosting is unavailable", async () => {
    const http = new Http([]);
    const { adapter } = adapterFor(http);
    await fails(adapter.generate(request({inputs:[{kind:"reference_video",resource:firstFrame().resource}]}), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
  it("exports strict Ark schemas and registers the exact Seedance binding", () => {
    expect(SeedanceVideoAdapter).toBeTypeOf("function");
    expect(seedanceVideoAcceptedResponseSchema).toBeDefined();
    expect(seedanceVideoPollResponseSchema).toBeDefined();
    expect(seedanceVideoCancelResponseSchema).toBeDefined();
    expect(seedanceVideoRequestSchema).toBeDefined();
    expect(seedanceVideoParameterValidator.parameter_schema).toEqual(PARAMETERS.parameter_schema);
    expect(seedanceVideoParameterValidator.parameter_schema).toMatchObject({
      oneOf: [{ required: ["duration"] }, { required: ["frames"] }],
    });
    expect(seedanceVideoParameterValidator.parse({ duration: 5 })).toMatchObject({ duration: 5 });
    expect(seedanceVideoParameterValidator.parse({ frames: 33 })).toMatchObject({ frames: 33 });
    expect(() => seedanceVideoParameterValidator.parse({})).toThrow();
    expect(() => seedanceVideoParameterValidator.parse({ duration: 5, frames: 33 })).toThrow();
    const registration = createVolcengineArkRegistration(PROFILE, [binding()], {
      clock: new Clock(), materializer: new Materializer(), media: new Http(), resources,
      video: { observe_failure: async ({ recovery }) => ({ digest: "f".repeat(64), kind: "safe-failure", task_id: recovery.identity.task_id }),
        poll_interval_ms: 1, snapshot: snapshot(), sleeper: { sleep: async () => undefined }, store: new Store() },
    });
    expect(registration.descriptor.capabilities).toEqual(["video"]);
    expect(registration.production_capabilities?.[MODEL_ID]?.routes.find(route => route.id === "reference-video"))
      .toMatchObject({ inputs: [{ role: "source_video", min: 1, max: 3 }], lip_sync: "none" });
    expect(registration.createVideo).toBeTypeOf("function");
    expect(registration.directMediaBindings?.[0]?.protocol).toMatchObject({
      capability: "video", model_id: MODEL_ID, operation: "ark-video", output_policy: "ark-managed",
      protocol: "ark-video-v3-async", submission: "async-task", supports_cancel: true,
    });
  });

  it("submits, persists, polls, materializes, then completes in order", async () => {
    const http = new Http([accepted(), state("queued"), succeeded()]);
    const { adapter, materializer, store } = adapterFor(http);
    await expect(adapter.generate(request({ parameters: { duration: 5, ratio: "16:9", seed: 42 } }), new AbortController().signal)).resolves.toMatchObject({ task_id: TASK_ID });
    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v3/contents/generations/tasks", "GET /api/v3/contents/generations/tasks/cgt-1", "GET /api/v3/contents/generations/tasks/cgt-1",
    ]);
    expect(http.requests[0]!.json).toEqual({ content: [{ text: request().prompt, type: "text" }], duration: 5,
      generate_audio: false, model: MODEL_ID, ratio: "16:9", resolution: "720p", return_last_frame: false, seed: 42, watermark: false });
    expect(store.events).toEqual(["bind", "state:polling", "materialize", "complete"]);
    expect(materializer.requests[0]).toMatchObject({ expected_kind: "video", task_id: TASK_ID,
      source: { kind: "url", url: "https://result-01.tos-cn-beijing.volces.com/video.mp4?X-Tos-Signature=secret" } });
  });

  it("adds optional first_frame after text and forwards duration and video options", async () => {
    const http = new Http([accepted(), succeeded()]);
    await adapterFor(http).adapter.generate(request({ inputs: [firstFrame()], parameters: { duration: 5, generate_audio: true,
      ratio: "9:16", resolution: "480p", return_last_frame: true, seed: -1, watermark: true } }), new AbortController().signal);
    expect(http.requests[0]!.json).toEqual({
      content: [{ text: request().prompt, type: "text" }, { image_url: { url: "data:image/png;base64,AQ==" }, role: "first_frame", type: "image_url" }],
      duration: 5, generate_audio: true, model: MODEL_ID, ratio: "9:16", resolution: "480p", return_last_frame: true, seed: -1, watermark: true,
    });
  });

  it.each([
    ["without a minimum duration", {}],
    ["with a minimum duration", { minimum_duration_seconds: 8 }],
  ])("rejects explicit Seedance 2.0 frames %s before resources or network", async (_label, overrides) => {
    const resolver = { resolve: vi.fn(resources.resolve) };
    const http = new Http([accepted(), succeeded()]);
    const value = request({ inputs: [firstFrame()], parameters: { frames: 193 }, ...overrides });
    await fails(adapterFor(http, { resolver }).adapter.generate(value, new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });

  it.each([["duration plus frames", { duration: 5, frames: 33 }], ["invalid frame cadence", { frames: 30 }]])
  ("rejects %s before resources or network", async (_label, parameters) => {
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new Http();
    await fails(adapterFor(http, { resolver }).adapter.generate(request({ inputs: [firstFrame()], parameters }), new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolver.resolve).not.toHaveBeenCalled(); expect(http.requests).toHaveLength(0);
  });

  it.each([
    ["duration", {}],
    ["historical frames", { parameters: { frames: 193 }, minimum_duration_seconds: 8 }],
    ["default duration", { parameters: {} }],
  ])("recovers an exact accepted %s request without resolving or submitting", async (_label, overrides) => {
    const value = request({ inputs: [firstFrame()], ...overrides });
    const selectedBinding = binding();
    const recovery = createDirectMediaTaskRecovery({ credential_ref: CREDENTIAL_REF, external_task_ref: "cgt-1", model: MODEL,
      request_digest: createHash("sha256").update(canonicalProviderJson(value)).digest("hex"),
      profile: PROFILE, protocol: selectedBinding.protocol, snapshot: snapshot(), task_id: TASK_ID });
    const resolver = { resolve: vi.fn(async () => { throw new Error("no resolve"); }) };
    const store = new Store(recovery); const http = new Http([succeeded()]);
    await adapterFor(http, { recovery, resolver, selectedBinding, store }).adapter.generate(value, new AbortController().signal);
    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /api/v3/contents/generations/tasks/cgt-1"]);
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it("DELETE-cancels queued tasks but detaches running tasks", async () => {
    const queuedController = new AbortController();
    const queuedHttp = new Http([accepted(), async () => { queuedController.abort(); return state("queued"); }, response({})]);
    await fails(adapterFor(queuedHttp).adapter.generate(request(), queuedController.signal), "CANCELLED", false);
    expect(queuedHttp.requests.map(({ method }) => method)).toEqual(["POST", "GET", "DELETE"]);

    const runningController = new AbortController(); const runningStore = new Store();
    const runningHttp = new Http([accepted(), async () => { runningController.abort(); return state("running"); }]);
    await fails(adapterFor(runningHttp, { store: runningStore }).adapter.generate(request(), runningController.signal), "CANCEL_UNSAFE", false);
    expect(runningHttp.requests.map(({ method }) => method)).toEqual(["POST", "GET"]);
    expect(runningStore.current?.state).toBe("detached");
  });

  it.each([
    ["cancelled", { created_at: 1, id: "cgt-1", model: MODEL_ID, status: "cancelled", updated_at: 2 }, "CANCELLED"],
    ["failed", { created_at: 1, error: { code: "Rejected", message: "secret failure" }, id: "cgt-1", model: MODEL_ID, status: "failed", updated_at: 2 }, "UPSTREAM_REJECTED"],
    ["expired", { created_at: 1, error: { message: "secret expiry" }, id: "cgt-1", model: MODEL_ID, status: "expired", updated_at: 2 }, "UPSTREAM_REJECTED"],
  ])("accepts strict %s terminal schema", async (_label, terminal, code) => {
    const result = adapterFor(new Http([accepted(), response(terminal)]));
    const error = await fails(result.adapter.generate(request(), new AbortController().signal), code, false);
    expect(result.observeFailure).toHaveBeenCalledOnce(); expect(result.store.completions).toHaveLength(1);
    expect(JSON.stringify(error)).not.toContain("secret");
  });

  it.each([
    ["missing accepted id", [{}]],
    ["mismatched id", [{ id: "cgt-1" }, { created_at: 1, id: "other", model: MODEL_ID, status: "queued", updated_at: 2 }]],
    ["success without content", [{ id: "cgt-1" }, { created_at: 1, id: "cgt-1", model: MODEL_ID, status: "succeeded", updated_at: 2 }]],
  ])("rejects malformed %s with redacted OUTPUT_INVALID", async (_label, bodies) => {
    const expectedCode = _label === "missing accepted id" ? "SUBMISSION_UNKNOWN" : "OUTPUT_INVALID";
    const error = await fails(adapterFor(new Http(bodies.map((body) => response(body)))).adapter.generate(request(), new AbortController().signal), expectedCode, false);
    expect(JSON.stringify(error)).not.toContain("secret.invalid");
  });

  it("accepts the accepted task's completed video with backend model and optional billing details", async () => {
    const success = response({ id: "cgt-1", model: "runtime-release-19", status: "succeeded",
      content: { video_url: "https://result-01.tos-cn-beijing.volces.com/video.mp4", extra: true },
      frames: 120, duration: 5, usage: { completion_tokens: 25, details: {} } });
    const result = await adapterFor(new Http([accepted(), success])).adapter.generate(request(), new AbortController().signal);
    expect(result.reported_model_id).toBe("runtime-release-19");
  });

  it("bounds unknown task states and retains the original polling identity", async () => {
    const unknown = { created_at: 1, id: "cgt-1", model: MODEL_ID, status: "processing", updated_at: 2 };
    const http = new Http([accepted(), response(unknown), response(unknown)]);
    const result = adapterFor(http);

    const error = await fails(
      result.adapter.generate(request(), new AbortController().signal),
      "OUTPUT_INVALID",
      false,
    );

    expect(http.requests.map(({ method }) => method)).toEqual(["POST", "GET", "GET"]);
    expect(result.store.events).toEqual(["bind", "state:polling"]);
    expect(result.store.current?.identity.external_task_ref).toBe("cgt-1");
    expect(result.observeFailure).not.toHaveBeenCalled();
    expect(JSON.stringify(error)).not.toContain("processing");
  });

  it("fails a recovered task on its first unknown state without submitting or polling again", async () => {
    const selectedBinding = binding();
    const recovery = createDirectMediaTaskRecovery({
      request_digest:createHash("sha256").update(canonicalProviderJson(request())).digest("hex"),
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "cgt-1",
      model: MODEL,
      profile: PROFILE,
      protocol: selectedBinding.protocol,
      snapshot: snapshot(),
      task_id: TASK_ID,
    });
    const store = new Store(recovery);
    const unknown = { created_at: 1, id: "cgt-1", model: MODEL_ID, status: "processing", updated_at: 2 };
    const http = new Http([response(unknown), succeeded()]);
    const result = adapterFor(http, { recovery, selectedBinding, store });

    await fails(
      result.adapter.generate(request(), new AbortController().signal),
      "OUTPUT_INVALID",
      false,
    );

    expect(http.requests.map(({ method }) => method)).toEqual(["GET"]);
    expect(result.materializer.requests).toHaveLength(0);
    expect(result.observeFailure).not.toHaveBeenCalled();
    expect(store.events).toEqual(["require", "state:polling"]);
  });

  it.each([[401, "AUTHENTICATION_FAILED", false], [403, "PERMISSION_DENIED", false], [500, "SUBMISSION_UNKNOWN", false]] as const)
  ("maps HTTP %i safely without resubmission", async (status, code, retryable) => {
    const http = new Http([response({ message: "provider-secret" }, status)]);
    const error = await fails(adapterFor(http).adapter.generate(request(), new AbortController().signal), code, retryable);
    expect(http.requests).toHaveLength(1); expect(JSON.stringify(error)).not.toContain("provider-secret");
  });

  it("bounds retries of explicit rate-limit responses and omits provider messages", async () => {
    const http = new Http(Array.from({length: PROFILE.limits.max_attempts}, () => response({message:"provider-secret"}, 429)));
    const error = await fails(adapterFor(http).adapter.generate(request(),new AbortController().signal),"RATE_LIMITED",true);
    expect(http.requests).toHaveLength(PROFILE.limits.max_attempts);
    expect(JSON.stringify(error)).not.toContain("provider-secret");
  });

  it("bounds queued polling by the deadline", async () => {
    const clock = new Clock(); const http = new Http([accepted(), state("queued"), state("queued")]);
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, total_timeout_ms: 3 } };
    await fails(adapterFor(http, { clock, profile }).adapter.generate(request(), new AbortController().signal), "TIMEOUT", true);
    expect(http.requests.filter(({ method }) => method === "POST")).toHaveLength(1);
  });

  it("DELETE-cancels an owned task aborted after binding and before its first poll", async () => {
    const controller = new AbortController();
    const store = new Store();
    const bind = store.bind.bind(store);
    store.bind = async (input) => {
      const persisted = await bind(input);
      controller.abort();
      return persisted;
    };
    const http = new Http([accepted(), response({})]);
    const result = adapterFor(http, { store });

    await fails(result.adapter.generate(request(), controller.signal), "CANCELLED", false);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v3/contents/generations/tasks",
      "DELETE /api/v3/contents/generations/tasks/cgt-1",
    ]);
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
  });

  it("does not DELETE an accepted task when its ownership binding fails", async () => {
    const controller = new AbortController();
    const store = new Store();
    store.bind = async () => {
      controller.abort();
      throw new Error("binding failed");
    };
    const http = new Http([accepted()]);

    await fails(adapterFor(http, { store }).adapter.generate(request(), controller.signal), "SUBMISSION_UNKNOWN", false);

    expect(http.requests.map(({ method }) => method)).toEqual(["POST"]);
    expect(store.events).toEqual([]);
  });

  it("uses ark-managed output policy first and preserves retryable DOWNLOAD_FAILED", async () => {
    const policy = new DirectMediaOutputDownloadPolicy({ endpoint_origin: PROFILE.endpoint.origin, policy_id: "ark-managed", result_origins: [] });
    const url = "https://result-01.tos-cn-beijing.volces.com/video.mp4?X-Tos-Credential=key&X-Tos-Signature=secret";
    const source = materializerError("DOWNLOAD_FAILED", true);
    const denied = new Materializer([], policy, source); const result = adapterFor(new Http([accepted(), succeeded(url)]), { materializer: denied });
    const error = await fails(result.adapter.generate(request(), new AbortController().signal), "DOWNLOAD_FAILED", true);
    expect(error.failure.phase).toBe("download"); expect(JSON.stringify(error)).not.toContain("Signature=secret");
    expect(result.store.current?.state).toBe("polling"); expect(result.store.completions).toHaveLength(0);
  });

  it.each(["DOWNLOAD_FAILED", "OUTPUT_REJECTED", "OUTPUT_INVALID"] as const)
  ("durably completes and preserves nonretryable materializer %s", async (code) => {
    const source = materializerError(code, false);
    const store = new Store();
    const result = adapterFor(new Http([accepted(), succeeded()]), {
      materializer: new Materializer(store.events, undefined, source),
      store,
    });

    const error = await fails(result.adapter.generate(request(), new AbortController().signal), code, false);

    expect(error.failure).toEqual(source.failure);
    expect(result.observeFailure).toHaveBeenCalledOnce();
    expect(result.store.events).toEqual(["bind", "state:polling", "materialize", "complete"]);
  });
});
