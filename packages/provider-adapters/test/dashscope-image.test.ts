import * as adapters from "../src/index.js";
import { listDashScopeModelDescriptors } from "../src/dashscope/catalog.js";
import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";
import { describe, expect, it, vi } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  selectImageGenerationSize,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDashScopeBindings as dashScopeCatalog,
  createDashScopeRegistration,
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  DashScopeImageAdapter,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  ProviderConcurrencyRegistry,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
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
const VERSION = "2026-01-01";

type ImageModelId = "wan2.6-t2i" | "wan2.7-image" | "wan2.7-image-pro";
type ImageProtocol =
  | "dashscope-image-2.6-sync"
  | "dashscope-image-2.7-sync"
  | "dashscope-image-2.7-async";

function parameterValidator(modelId: ImageModelId) {
  return createDirectMediaParameterValidator(modelId === "wan2.6-t2i" ? {
    watermark: { default: false, kind: "boolean" },
  } : {
    thinking_mode: { default: true, kind: "boolean" },
    watermark: { default: false, kind: "boolean" },
  });
}

function model(modelId: ImageModelId): ModelDescriptor {
  const parameters = parameterValidator(modelId);
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: modelId === "wan2.6-t2i" ? ["text"] : ["text", "image"],
    model_id: modelId,
    output_modalities: ["image"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: VERSION,
  };
}

function profile(selectedModels: readonly ModelDescriptor[]): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "dashscope",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://dashscope.aliyuncs.com",
      proxy: null,
    },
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

function visionModel(): ModelDescriptor {
  const parameters = createDirectMediaParameterValidator({
    enable_thinking: { default: false, kind: "boolean" },
  });
  return {
    adapter: ADAPTER,
    capabilities: ["vision"],
    input_modalities: ["text", "image", "video"],
    model_id: "qwen3.5-plus-2026-02-15",
    output_modalities: ["text", "json"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: "2026-02-15",
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4): ProviderConfigSnapshot {
  const imageModel = selectedProfile.models.find((entry) => entry.capabilities.includes("image"));
  if (imageModel === undefined) throw new Error("Expected an image model");
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: imageModel.model_id,
        profile_id: selectedProfile.profile_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 10,
    agent_defaults: {},
    schema_version: 6,
  });
}

function protocolFor(modelId: ImageModelId): ImageProtocol {
  if (modelId === "wan2.6-t2i") return "dashscope-image-2.6-sync";
  if (modelId === "wan2.7-image") return "dashscope-image-2.7-sync";
  return "dashscope-image-2.7-async";
}

function binding(
  selectedModel: ModelDescriptor,
  protocol: ImageProtocol = protocolFor(selectedModel.model_id as ImageModelId),
) {
  const parameters = parameterValidator(selectedModel.model_id as ImageModelId);
  const modelWithParameters = { ...selectedModel, parameter_schema: parameters.parameter_schema };
  const asynchronous = protocol === "dashscope-image-2.7-async";
  return createDirectMediaModelBinding({
    model: modelWithParameters,
    parameters,
    profile_id: PROFILE_ID,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: selectedModel.model_id === "wan2.6-t2i" ? [] : ["reference_image"],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: "dashscope-image",
      output_policy: "dashscope-managed",
      protocol,
      provider_id: selectedModel.provider_id,
      submission: asynchronous ? "async-task" : "synchronous",
      supports_cancel: asynchronous,
      version: "1.0.0",
    }),
  });
}

function request(
  selectedModel: ModelDescriptor,
  overrides: Record<string, unknown> = {},
) {
  return imageGenerationRequestSchema.parse({
    correlation_id: CORRELATION_ID,
    height: 1280,
    inputs: [],
    parameters: {},
    prompt: "A precise ink drawing.",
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
  fireNext(): void {
    const entry = this.timers.entries().next().value as [number, () => void] | undefined;
    if (entry === undefined) throw new Error("Expected a timer");
    this.timers.delete(entry[0]);
    entry[1]();
  }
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

class RecordingMaterializer implements DirectMediaResultMaterializer {
  readonly requests: DirectMediaMaterializationRequest[] = [];

  async materialize(
    input: DirectMediaMaterializationRequest,
    _signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    return materializedImage(input);
  }
}

class CrossBundleMaterializationError extends TypeError {
  readonly kind = "download-policy-denied";

  constructor() {
    super("Direct media result materialization is invalid");
    this.name = "DirectMediaMaterializationError";
    Object.freeze(this);
  }
}

class FailsOnceMaterializer extends RecordingMaterializer {
  readonly #abort: AbortController | undefined;
  readonly #failure: Error;
  attempts = 0;

  constructor(abort?: AbortController, failure: Error = new TypeError("temporary materializer failure")) {
    super();
    this.#abort = abort;
    this.#failure = failure;
  }

  override async materialize(
    input: DirectMediaMaterializationRequest,
    _signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    this.attempts += 1;
    if (this.attempts === 1) {
      this.#abort?.abort();
      throw this.#failure;
    }
    return materializedImage(input);
  }
}

type PolicyMaterializerOptions = {
  readonly redirect?: string;
  readonly retrieval_status?: 403;
};

class PolicyMaterializer extends RecordingMaterializer {
  published = 0;
  readonly #policy: DirectMediaOutputDownloadPolicy;
  readonly #redirect: string | undefined;
  readonly #retrievalStatus: 403 | undefined;

  constructor(
    policy: DirectMediaOutputDownloadPolicy,
    options: PolicyMaterializerOptions = {},
  ) {
    super();
    this.#policy = policy;
    this.#redirect = options.redirect;
    this.#retrievalStatus = options.retrieval_status;
  }

  override async materialize(input: DirectMediaMaterializationRequest, signal: AbortSignal): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    if (signal.aborted || input.source.kind !== "url") throw new TypeError("materialization denied");
    const initial = this.#policy.review(input.source.url, ["93.184.216.34"]);
    if (this.#redirect !== undefined) {
      const redirect = this.#policy.canonicalizeRedirect(initial, initial, this.#redirect);
      this.#policy.reviewRedirect(initial, redirect.normalizedUrl, ["93.184.216.35"]);
    }
    if (this.#retrievalStatus === 403) {
      throw new TypeError(`retrieval denied for ${input.source.url}`);
    }
    this.published += 1;
    return materializedImage(input);
  }
}

function materializedImage(input: DirectMediaMaterializationRequest): DirectMediaMaterializedResult {
  return directMediaMaterializedResultSchema.parse({
    artifact: {
      digest: "d".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: input.task_id,
    },
    height: 777,
    kind: "image",
    mime_type: "image/png",
    task_id: input.task_id,
    width: 999,
  });
}

function directMediaPolicy(
  selectedBinding: ReturnType<typeof binding>,
): DirectMediaOutputDownloadPolicy {
  return new DirectMediaOutputDownloadPolicy({
    endpoint_origin: "https://dashscope.aliyuncs.com",
    policy_id: selectedBinding.protocol.output_policy,
    result_origins: [],
  });
}

const mediaBoundary = createProviderMediaHttpBoundary();

function resources(): DirectMediaResourceResolver {
  return {
    async resolve({ resource, task_id }) {
      if (resource.task_id !== task_id) throw new Error("wrong task");
      const bytes = new TextEncoder().encode(`image:${resource.id}`);
      const filename = `${resource.id}.png`;
      return {
        content_type: "image/png",
        filename,
        grant: mediaBoundary.grantIssuer.issue({
          byte_length: bytes.byteLength,
          content_type: "image/png",
          filename,
          kind: "image",
          async *open() { yield bytes; },
        }),
        size: bytes.byteLength,
      };
    },
  };
}

function reply(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ProviderHttpResponse {
  return { body: new TextEncoder().encode(JSON.stringify(body)), headers, status };
}

function rawReply(body: string, status = 200): ProviderHttpResponse {
  return { body: new TextEncoder().encode(body), headers: {}, status };
}

type SuccessDiscriminators = {
  readonly extra?: boolean;
  readonly finish?: "missing" | "stop" | "wrong";
  readonly finished?: "false" | "missing" | "true";
  readonly type?: "image" | "missing" | "wrong";
};

function syncSuccessBody(
  url = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png",
  discriminators: SuccessDiscriminators = {},
) {
  const type = discriminators.type ?? "image";
  const finish = discriminators.finish ?? "stop";
  const finished = discriminators.finished ?? "true";
  return {
    output: {
      choices: [{
        ...(finish === "missing" ? {} : { finish_reason: finish === "stop" ? "stop" : "length" }),
        message: {
          content: [{ image: url, ...(type === "missing" ? {} : { type: type === "image" ? "image" : "video" }) }],
          role: "assistant",
        },
      }],
      ...(finished === "missing" ? {} : { finished: finished === "true" }),
      ...(discriminators.extra === true ? { unexpected: true } : {}),
    },
    request_id: "request-image-1",
    usage: { characters: 0, image_count: 1, input_tokens: 8, output_tokens: 2, size: "768*768", total_tokens: 10 },
  };
}

function syncSuccess(
  url = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png",
  discriminators: SuccessDiscriminators = {},
) {
  return reply(syncSuccessBody(url, discriminators));
}

function accepted(taskId = "task-image-1") {
  return reply({ output: { task_id: taskId, task_status: "PENDING" }, request_id: "request-image-1" });
}

function pollBody(
  status: "PENDING" | "RUNNING" | "SUCCEEDED",
  url?: string,
  discriminators: SuccessDiscriminators = {},
) {
  const type = discriminators.type ?? "image";
  const finish = discriminators.finish ?? "stop";
  const finished = discriminators.finished ?? "true";
  return {
    output: {
      ...(status === "SUCCEEDED" ? {
        choices: [{
          ...(finish === "missing" ? {} : { finish_reason: finish === "stop" ? "stop" : "length" }),
          message: {
            content: [{
              image: url ?? "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/async.png",
              ...(type === "missing" ? {} : { type: type === "image" ? "image" : "video" }),
            }],
            role: "assistant",
          },
        }],
        end_time: "2026-08-02 18:00:02.000",
        ...(finished === "missing" ? {} : { finished: finished === "true" }),
        scheduled_time: "2026-08-02 18:00:01.000",
        submit_time: "2026-08-02 18:00:00.000",
        ...(discriminators.extra === true ? { unexpected: true } : {}),
      } : {}),
      task_id: "task-image-1",
      task_status: status,
    },
    request_id: "request-image-1",
    ...(status === "SUCCEEDED" ? {
      usage: { characters: 0, image_count: 1, input_tokens: 8, output_tokens: 2, size: "2048*2048", total_tokens: 10 },
    } : {}),
  };
}

function poll(
  status: "PENDING" | "RUNNING" | "SUCCEEDED",
  url?: string,
  discriminators: SuccessDiscriminators = {},
) {
  return reply(pollBody(status, url, discriminators));
}

function failedPoll(
  taskId = "task-image-1",
  placement: "output" | "top-level" = "output",
) {
  const failureFields = { code: "InvalidParameter", message: "Provider task failed" };
  return reply({
    ...(placement === "top-level" ? failureFields : {}),
    output: {
      ...(placement === "output" ? failureFields : {}),
      task_id: taskId,
      task_status: "FAILED",
    },
    request_id: "request-image-1",
  });
}

function reference(index: number) {
  return {
    kind: "reference_image" as const,
    resource: {
      digest: index.toString(16).padStart(64, "a").slice(-64),
      id: `res_01j0000000000000000000000${index}`,
      schema_version: 1 as const,
      task_id: TASK_ID,
    },
  };
}

function adapterFor(
  selectedModel: ModelDescriptor,
  http: ScriptedHttp,
  options: {
    clock?: TestClock;
    materializer?: RecordingMaterializer;
    recovery?: DirectMediaTaskRecovery;
    resourceResolver?: DirectMediaResourceResolver;
    store?: MemoryStore;
    selectedBinding?: ReturnType<typeof binding>;
  } = {},
) {
  const selectedProfile = profile([selectedModel]);
  const selectedBinding = options.selectedBinding ?? binding(selectedModel);
  const selectedSnapshot = snapshot(selectedProfile);
  const clock = options.clock ?? new TestClock();
  const materializer = options.materializer ?? new RecordingMaterializer();
  const store = options.store ?? new MemoryStore(options.recovery);
  const observeFailure = vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
    digest: "f".repeat(64),
    kind: "safe-failure" as const,
    task_id: recovery.identity.task_id,
  }));
  return {
    adapter: new DashScopeImageAdapter(selectedProfile, selectedModel, selectedBinding, {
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
        sleep: async (delayMs: number, signal: AbortSignal) => {
          if (signal.aborted) throw new Error("aborted");
          clock.nowMs += delayMs;
        },
      },
      store,
    }),
    clock,
    materializer,
    observeFailure,
    snapshot: selectedSnapshot,
    store,
  };
}

async function failure(promise: Promise<unknown>, code: string): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

describe("DashScope binding catalog", () => {
  it("builds exact Vision and Image bindings in provider order", () => {
    const selectedModels = [
      model("wan2.7-image-pro"),
      model("wan2.6-t2i"),
      visionModel(),
      model("wan2.7-image"),
    ];
    const catalog = dashScopeCatalog(profile(selectedModels));

    expect(Object.isFrozen(catalog)).toBe(true);
    expect(catalog.map((entry) => entry.protocol.model_id)).toEqual([
      "qwen3.5-plus-2026-02-15",
      "wan2.6-t2i",
      "wan2.7-image",
      "wan2.7-image-pro",
    ]);
    expect(catalog.map((entry) => ({
      input_roles: entry.protocol.input_roles,
      operation: entry.protocol.operation,
      output_policy: entry.protocol.output_policy,
      protocol: entry.protocol.protocol,
      submission: entry.protocol.submission,
      supports_cancel: entry.protocol.supports_cancel,
    }))).toEqual([
      { input_roles: ["reference_image", "reference_video"], operation: "dashscope-vision", output_policy: "none", protocol: "dashscope-vl-sync", submission: "synchronous", supports_cancel: false },
      { input_roles: [], operation: "dashscope-image", output_policy: "dashscope-managed", protocol: "dashscope-image-2.6-sync", submission: "synchronous", supports_cancel: false },
      { input_roles: ["reference_image"], operation: "dashscope-image", output_policy: "dashscope-managed", protocol: "dashscope-image-2.7-sync", submission: "synchronous", supports_cancel: false },
      { input_roles: ["reference_image"], operation: "dashscope-image", output_policy: "dashscope-managed", protocol: "dashscope-image-2.7-async", submission: "async-task", supports_cancel: true },
    ]);
    expect(catalog.map((entry) => entry.parameters.parse({}))).toEqual([
      { enable_thinking: false },
      { watermark: false },
      { thinking_mode: true, watermark: false },
      { thinking_mode: true, watermark: false },
    ]);
    expect(catalog.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it("rejects Image schema, version, modalities, unknown models, duplicates, and wrong identity", () => {
    const exact = model("wan2.7-image");
    const invalidProfiles: SafeProviderProfileV4[] = [
      profile([{ ...exact, parameter_schema: {} }]),
      profile([{ ...exact, version: "2026-01-02" }]),
      profile([{ ...exact, input_modalities: ["text"] }]),
      profile([{ ...exact, model_id: "wan2.8-image" }]),
      profile([exact, exact]),
      { ...profile([exact]), adapter: { id: "dashscope-other", version: "1.0.0" } },
      { ...profile([exact]), provider_id: "dashscope-other" },
    ];

    for (const invalid of invalidProfiles) {
      expect(() => dashScopeCatalog(invalid)).toThrow(TypeError);
    }
  });

  it("builds a disabled Image catalog without a credential reference", () => {
    const { credential_ref: _credentialRef, ...selectedProfile } = profile([model("wan2.6-t2i")]);

    expect(dashScopeCatalog({ ...selectedProfile, enabled: false })).toHaveLength(1);
  });
});

describe("Bailian Qwen Image", () => {
  function qwen(modelId: string) {
    const selected = listDashScopeModelDescriptors().find(entry => entry.model_id === modelId);
    expect(selected).toMatchObject({ capabilities: ["image"], input_modalities: ["text", "image"] });
    return selected!;
  }

  it.each([
    ["qwen-image-3.0-pro", 3], ["qwen-image-3.0", 3],
    ["qwen-image-2.1-pro", 10], ["qwen-image-2.1-turbo", 10],
  ] as const)("registers %s and edits up to %i ordered images with a recoverable task", async (id, count) => {
    const selected = qwen(id);
    const pinned = profile([selected]);
    const catalog = dashScopeCatalog(pinned);
    const url = "https://dashscope-result-sz.oss-cn-shenzhen.aliyuncs.com/image.png";
    const http = new ScriptedHttp(accepted(), poll("RUNNING"), poll("SUCCEEDED", url, { finished: "missing" }));
    const clock = new TestClock();
    const materializer = new RecordingMaterializer();
    const store = new MemoryStore();
    const selectedSnapshot = snapshot(pinned);
    const registration = createDashScopeRegistration(pinned, catalog, {
      clock, http, resources: resources(),
      image: {
        materializer, store, snapshot: selectedSnapshot, resources: resources(),
        poll_interval_ms: 1, sleeper: { sleep: async () => undefined },
        observe_failure: vi.fn(),
      },
    });
    expect(registration.production_capabilities?.[id]?.routes[0]?.inputs[0]).toMatchObject({
      role: "reference_image", min: 0, max: count, max_bytes: 10 * 1024 ** 2,
    });
    expect(registration.image_configurations?.[id]?.dimensions).toMatchObject({
      min_pixels: 512 ** 2, max_pixels: 2048 ** 2, max_aspect_ratio: 8,
    });
    expect(catalog[0]?.protocol).toMatchObject({
      submission: "async-task", protocol: "dashscope-qwen-image-async", input_roles: ["reference_image"],
    });
    const { adapter } = adapterFor(selected, http, { selectedBinding: catalog[0]!, store, materializer });
    const params = {
      prompt_extend: true, prompt_extend_mode: "direct", enable_thinking: false, seed: 0,
      ...(count === 3 ? { negative_prompt: "blur" } : {}), watermark: true,
    };
    const inputs = Array.from({ length: count }, (_, i) => reference(i));
    await adapter.generate(request(selected, {
      inputs, width: 512, height: 512, parameters: params,
    }), new AbortController().signal);
    expect(http.requests.map(req => [req.method, req.path])).toEqual([
      ["POST", "/api/v1/services/aigc/image-generation/generation"],
      ["GET", "/api/v1/tasks/task-image-1"], ["GET", "/api/v1/tasks/task-image-1"],
    ]);
    expect(http.requests[0]?.headers).toMatchObject({ "x-dashscope-async": "enable" });
    expect(http.requests[0]?.json).toEqual({
      input: { messages: [{ role: "user", content: [
        ...inputs.map(({ resource }) => ({
          image: "data:image/png;base64," + Buffer.from("image:" + resource.id).toString("base64"),
        })),
        { text: "A precise ink drawing." },
      ] }] },
      model: id, parameters: { ...params, n: 1, size: "512*512" },
    });
    expect(store.events).toContain("bind");
    expect(materializer.requests[0]?.source).toEqual({ kind: "url", url });
  });

  it("allows agent prompt enhancement for text-to-image and resumes download without resubmitting", async () => {
    const selected = qwen("qwen-image-3.0");
    const selectedBinding = dashScopeCatalog(profile([selected]))[0]!;
    const http = new ScriptedHttp(accepted(), poll("SUCCEEDED", undefined, { finished: "missing" }));
    const { adapter, store } = adapterFor(selected, http, { selectedBinding, materializer: new FailsOnceMaterializer() });
    const input = request(selected, { parameters: { prompt_extend_mode: "agent" } });
    await failure(adapter.generate(input, new AbortController().signal), "UPSTREAM_UNAVAILABLE");
    expect(http.requests[0]?.json).toMatchObject({
      input: { messages: [{ role: "user", content: [{ text: input.prompt }] }] },
      parameters: { prompt_extend: true, prompt_extend_mode: "agent", enable_thinking: true, watermark: false },
    });
    const second = new ScriptedHttp(poll("SUCCEEDED", undefined, { finished: "missing" }));
    await adapterFor(selected, second, {
      selectedBinding, store, recovery: store.current!,
    }).adapter.downloadAccepted(new AbortController().signal);
    expect(second.requests.map(r => [r.method, r.path])).toEqual([["GET", "/api/v1/tasks/task-image-1"]]);
  });

  it("rejects unsupported options, input counts and dimensions before submit", async () => {
    const http = new ScriptedHttp();
    const selected = qwen("qwen-image-3.0-pro");
    const { adapter } = adapterFor(selected, http, { selectedBinding: dashScopeCatalog(profile([selected]))[0]! });
    for (const overrides of [
      { inputs: [reference(1)], parameters: { prompt_extend_mode: "agent" } },
      { inputs: [reference(1), reference(2), reference(3), reference(4)] },
      { width: 511, height: 512 }, { width: 2049, height: 2048 }, { width: 2400, height: 299 },
      { parameters: { seed: 2147483648 } }, { parameters: { n: 2 } },
      { parameters: { response_format: "b64_json" } },
    ]) {
      await failure(adapter.generate(request(selected, overrides), new AbortController().signal), "CONFIG_INVALID");
    }
    const turbo = qwen("qwen-image-2.1-turbo");
    expect(() => dashScopeCatalog(profile([turbo]))[0]!.parameters.parse({ negative_prompt: "blur" })).toThrow();
    expect(http.requests).toHaveLength(0);
  });
});

describe("DashScope Image adapter", () => {
  it.each(["sync", "async"] as const)("retains the %s result's reported model as telemetry", async (mode) => {
    const modelId = mode === "sync" ? "wan2.6-t2i" : "wan2.7-image-pro";
    const selected = model(modelId);
    const operations = mode === "sync"
      ? [reply({ ...syncSuccessBody(), model: "actual-revision" })]
      : [accepted(), reply({ ...pollBody("SUCCEEDED"), model: "actual-revision" })];
    const { adapter } = adapterFor(selected, new ScriptedHttp(...operations));
    const result = await adapter.generate(request(selected), new AbortController().signal);
    expect(result).toMatchObject({ reported_model_id: "actual-revision" });
  });
  it.each(["sync", "async"] as const)("decodes the %s image independent of optional usage while honoring explicit failures", async mode => {
    const selected = model(mode === "sync" ? "wan2.6-t2i" : "wan2.7-image-pro");
    const body = mode === "sync" ? syncSuccessBody(undefined, {extra: true}) : pollBody("SUCCEEDED", undefined, {extra: true});
    const run = (data: unknown) => {
      const http = new ScriptedHttp(...(mode === "sync" ? [] : [accepted()]), reply(data));
      return adapterFor(selected, http).adapter.generate(request(selected), new AbortController().signal);
    };
    await expect(run({...body, usage: {total_tokens: 6, future_count: 2}})).resolves.toMatchObject({artifact: {kind:"image"}});
    await failure(run({...body, error: {code: "rejected"}}), "OUTPUT_INVALID");
  });
  it("routes wan2.6-t2i through its exact synchronous binding and maps one output", async () => {
    const selectedModel = model("wan2.6-t2i");
    const http = new ScriptedHttp(reply({
      output: {
        choices: [{
          finish_reason: "stop",
          message: {
            content: [{
              image: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png",
              type: "image",
            }],
            role: "assistant",
          },
        }],
        finished: true,
      },
      request_id: "request-image-1",
      usage: {
        image_count: 1,
        input_tokens: 0,
        output_tokens: 0,
        size: "1280*1280",
        total_tokens: 0,
      },
    }));
    const { adapter, materializer } = adapterFor(selectedModel, http);

    const result = await adapter.generate(request(selectedModel, {
      parameters: { watermark: true },
    }), new AbortController().signal);

    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
      path: "/api/v1/services/aigc/multimodal-generation/generation",
    });
    expect(http.requests[0]!.json).toEqual({
      input: { messages: [{ content: [{ text: "A precise ink drawing." }], role: "user" }] },
      model: "wan2.6-t2i",
      parameters: { n: 1, size: "1280*1280", watermark: true },
    });
    expect(materializer.requests).toEqual([{
      expected_kind: "image",
      source: { kind: "url", url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png" },
      task_id: TASK_ID,
    }]);
    expect(result).toMatchObject({ adapter: ADAPTER, height: 777, mime_type: "image/png", task_id: TASK_ID, width: 999 });
  });

  it("orders 2.7 reference data URLs before prompt and fixes count/sequential output", async () => {
    const selectedModel = model("wan2.7-image");
    const http = new ScriptedHttp(syncSuccess());
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      height: 768,
      inputs: [reference(0), reference(1)],
      parameters: { thinking_mode: false, watermark: true },
      width: 768,
    }), new AbortController().signal);

    const body = http.requests[0]!.json as {
      input: { messages: Array<{ content: Array<{ image?: string; text?: string }> }> };
      parameters: unknown;
    };
    expect(body.input.messages[0]!.content.map((entry) => Object.keys(entry)[0])).toEqual(["image", "image", "text"]);
    expect(body.input.messages[0]!.content[0]!.image).toMatch(/^data:image\/png;base64,/u);
    expect(body.parameters).toEqual({
      enable_sequential: false,
      n: 1,
      size: "768*768",
      thinking_mode: false,
      watermark: true,
    });
  });

  it("submits wan2.7-image-pro asynchronously, binds before polling, and completes durably", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const http = new ScriptedHttp(accepted(), poll("SUCCEEDED"));
    const { adapter, materializer, store } = adapterFor(selectedModel, http);

    const result = await adapter.generate(request(selectedModel, {
      height: 2048,
      width: 2048,
    }), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/services/aigc/image-generation/generation",
      "GET /api/v1/tasks/task-image-1",
    ]);
    expect(http.requests[0]!.headers).toMatchObject({ "x-dashscope-async": "enable" });
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
    expect(materializer.requests[0]!.source).toEqual({
      kind: "url",
      url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/async.png",
    });
    expect(result).toMatchObject({ height: 777, width: 999 });
    expect(store.completions[0]!.observation).toMatchObject({ kind: "output" });
  });

  it("recovers an accepted async task without another submission", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const selectedProfile = profile([selectedModel]);
    const selectedBinding = binding(selectedModel);
    const persisted = createDirectMediaTaskRecovery({
      request_digest: createHash("sha256").update(canonicalProviderJson(request(selectedModel))).digest("hex"),
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "task-image-1",
      model: selectedModel,
      profile: selectedProfile,
      protocol: selectedBinding.protocol,
      snapshot: snapshot(selectedProfile),
      task_id: TASK_ID,
    });
    const store = new MemoryStore(persisted);
    const http = new ScriptedHttp(poll("SUCCEEDED"));
    const resourceResolver = { resolve: vi.fn(async () => { throw new Error("recovery must not resolve input"); }) };
    const { adapter } = adapterFor(selectedModel, http, {
      recovery: persisted,
      resourceResolver,
      selectedBinding,
      store,
    });

    const invalid = { ...request(selectedModel), prompt: "x".repeat(5001) };
    const error = await adapter.generate(invalid, new AbortController().signal).catch((reason: unknown) => reason);
    const read = Reflect.get(adapters, "readDashScopeImageLocalRejection");
    expect(read).toBeTypeOf("function");
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(read(error, invalid)).toBeUndefined();
    expect(http.requests).toHaveLength(0);

    await adapter.generate(request(selectedModel), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/v1/tasks/task-image-1",
    ]);
    expect(resourceResolver.resolve).not.toHaveBeenCalled();
    expect(store.events).toEqual(["require", "state:polling", "complete"]);
  });

  it("cancels only a confirmed queued async task", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const controller = new AbortController();
    const http = new ScriptedHttp(
      accepted(),
      async () => {
        controller.abort();
        return poll("PENDING");
      },
      reply({ request_id: "request-image-1" }),
    );
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), controller.signal), "CANCELLED");

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/services/aigc/image-generation/generation",
      "GET /api/v1/tasks/task-image-1",
      "POST /api/v1/tasks/task-image-1/cancel",
    ]);
    expect(store.events.at(-1)).toBe("complete");
  });

  it.each([
    ["missing request_id", reply({})],
    ["extra cancel fields", reply({ request_id: "request-image-1", task_id: "task-image-1" })],
    ["legacy mismatched identity", reply({
      output: { task_id: "another-task", task_status: "CANCELED" },
      request_id: "request-image-1",
    })],
    ["non-success status", reply({ request_id: "request-image-1" }, 500)],
  ])("treats %s as an unsafe queued cancellation", async (_label, cancelResponse) => {
    const selectedModel = model("wan2.7-image-pro");
    const controller = new AbortController();
    const http = new ScriptedHttp(
      accepted(),
      async () => {
        controller.abort();
        return poll("PENDING");
      },
      cancelResponse,
    );
    const { adapter, observeFailure, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), controller.signal), "CANCEL_UNSAFE");

    expect(store.current?.state).toBe("detached");
    expect(store.completions).toHaveLength(0);
    expect(observeFailure).not.toHaveBeenCalled();
  });

  it("detaches a running async task without attempting unsafe cancellation", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const controller = new AbortController();
    const http = new ScriptedHttp(accepted(), async () => {
      controller.abort();
      return poll("RUNNING");
    });
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), controller.signal), "CANCEL_UNSAFE");

    expect(http.requests).toHaveLength(2);
    expect(store.current?.state).toBe("detached");
  });

  it("rejects unsupported dimensions and inputs before any network request", async () => {
    const t2i = model("wan2.6-t2i");
    const t2iHttp = new ScriptedHttp();
    const { adapter: t2iAdapter } = adapterFor(t2i, t2iHttp);
    await failure(t2iAdapter.generate(request(t2i, { inputs: [reference(0)] }), new AbortController().signal), "CONFIG_INVALID");
    await failure(t2iAdapter.generate(request(t2i, { height: 512, width: 512 }), new AbortController().signal), "CONFIG_INVALID");
    await failure(t2iAdapter.generate(request(t2i, { prompt: "x".repeat(2_101) }), new AbortController().signal), "CONFIG_INVALID");
    expect(t2iHttp.requests).toHaveLength(0);

    const standard = model("wan2.7-image");
    const standardHttp = new ScriptedHttp();
    const { adapter: standardAdapter } = adapterFor(standard, standardHttp);
    await failure(standardAdapter.generate(request(standard, { height: 2048, width: 4096 }), new AbortController().signal), "CONFIG_INVALID");
    await failure(standardAdapter.generate(request(standard, { inputs: Array.from({ length: 10 }, (_, index) => reference(index)) }), new AbortController().signal), "CONFIG_INVALID");
    expect(standardHttp.requests).toHaveLength(0);

    const pro = model("wan2.7-image-pro");
    const proHttp = new ScriptedHttp();
    const { adapter: proAdapter } = adapterFor(pro, proHttp);
    await failure(proAdapter.generate(request(pro, { height: 4096, inputs: [reference(0)], width: 4096 }), new AbortController().signal), "CONFIG_INVALID");
    expect(proHttp.requests).toHaveLength(0);
  });

  it("rejects duplicate/malformed output and duplicate JSON keys", async () => {
    const selectedModel = model("wan2.7-image");
    const duplicateOutput = reply({
      output: { choices: [{ message: { content: [
        { image: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/a.png" },
        { image: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/b.png" },
      ], role: "assistant" } }] },
    });
    const materializer = new RecordingMaterializer();
    const first = adapterFor(selectedModel, new ScriptedHttp(duplicateOutput), { materializer });
    await failure(first.adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "OUTPUT_INVALID");

    const duplicateKey = rawReply('{"output":{"choices":[],"choices":[]}}');
    const second = adapterFor(selectedModel, new ScriptedHttp(duplicateKey), { materializer });
    await failure(second.adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "OUTPUT_INVALID");
    expect(materializer.requests).toHaveLength(0);
  });

  it("validates result URLs before invoking the materializer", async () => {
    const selectedModel = model("wan2.7-image");
    const materializer = new RecordingMaterializer();
    const http = new ScriptedHttp(syncSuccess(
      "http://user:secret@dashscope-result.example/image.png",
    ));
    const { adapter } = adapterFor(selectedModel, http, { materializer });

    await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "OUTPUT_INVALID");
    expect(materializer.requests).toHaveLength(0);
  });

  it("does not retry a transmitted synchronous or asynchronous 5xx submission", async () => {
    const syncModel = model("wan2.7-image");
    const syncHttp = new ScriptedHttp(reply({}, 503));
    const { adapter: syncAdapter } = adapterFor(syncModel, syncHttp);
    await failure(syncAdapter.generate(request(syncModel, { height: 768, width: 768 }), new AbortController().signal), "UPSTREAM_UNAVAILABLE");
    expect(syncHttp.requests).toHaveLength(1);

    const asyncModel = model("wan2.7-image-pro");
    const asyncHttp = new ScriptedHttp(reply({}, 503));
    const { adapter: asyncAdapter } = adapterFor(asyncModel, asyncHttp);
    await failure(asyncAdapter.generate(request(asyncModel), new AbortController().signal), "SUBMISSION_UNKNOWN");
    expect(asyncHttp.requests).toHaveLength(1);
  });

  it("retains the accepted job when asynchronous success output is malformed", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const malformed = reply({
      output: {
        choices: [{ message: { content: [
          { image: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/a.png" },
          { image: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/b.png" },
        ], role: "assistant" } }],
        task_id: "task-image-1",
        task_status: "SUCCEEDED",
      },
    });
    const http = new ScriptedHttp(accepted(), malformed);
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), new AbortController().signal), "OUTPUT_INVALID");
    expect(store.events).toEqual(["bind", "state:polling"]);
    expect(store.current).toMatchObject({ state: "polling", identity: { external_task_ref: "task-image-1" } });
    expect(store.completions).toHaveLength(0);
  });

  it("maps the official asynchronous FAILED body to a confirmed rejection", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const http = new ScriptedHttp(accepted(), failedPoll());
    const { adapter, observeFailure, store } = adapterFor(selectedModel, http);

    const error = await failure(adapter.generate(request(selectedModel), new AbortController().signal), "UPSTREAM_REJECTED");

    expect(error.failure.retryable).toBe(false);
    expect(observeFailure).toHaveBeenCalledOnce();
    expect(store.current).toBeUndefined();
  });

  it.each([
    ["a mismatched task", failedPoll("another-task")],
    ["top-level failure fields", failedPoll("task-image-1", "top-level")],
  ])("rejects FAILED output with %s", async (_label, providerFailure) => {
    const selectedModel = model("wan2.7-image-pro");
    const http = new ScriptedHttp(accepted(), providerFailure);
    const { adapter, store } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel), new AbortController().signal), "OUTPUT_INVALID");

    expect(store.current).toMatchObject({ state: "polling", identity: { external_task_ref: "task-image-1" } });
    expect(store.completions).toHaveLength(0);
  });

  it.each([
    ["missing content type", { type: "missing" }],
    ["wrong content type", { type: "wrong" }],
    ["missing finish reason", { finish: "missing" }],
    ["wrong finish reason", { finish: "wrong" }],
    ["missing finished flag", { finished: "missing" }],
    ["false finished flag", { finished: "false" }],
  ] as const)("rejects synchronous success with %s", async (_label, discriminators) => {
    const selectedModel = model("wan2.7-image");
    const materializer = new RecordingMaterializer();
    const { adapter } = adapterFor(selectedModel, new ScriptedHttp(syncSuccess(
      "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png",
      discriminators,
    )), { materializer });

    await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "OUTPUT_INVALID");
    expect(materializer.requests).toHaveLength(0);
  });

  it.each([
    ["missing content type", { type: "missing" }],
    ["wrong content type", { type: "wrong" }],
    ["missing finish reason", { finish: "missing" }],
    ["wrong finish reason", { finish: "wrong" }],
    ["missing finished flag", { finished: "missing" }],
    ["false finished flag", { finished: "false" }],
  ] as const)("rejects asynchronous success with %s", async (_label, discriminators) => {
    const selectedModel = model("wan2.7-image-pro");
    const materializer = new RecordingMaterializer();
    const { adapter, store } = adapterFor(selectedModel, new ScriptedHttp(
      accepted(),
      poll("SUCCEEDED", undefined, discriminators),
    ), { materializer });

    await failure(adapter.generate(request(selectedModel), new AbortController().signal), "OUTPUT_INVALID");
    expect(materializer.requests).toHaveLength(0);
    expect(store.current).toMatchObject({ state: "polling", identity: { external_task_ref: "task-image-1" } });
    expect(store.completions).toHaveLength(0);
  });

  it("retains an accepted binding when async materialization is cancelled and resumes without submit", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const controller = new AbortController();
    const materializer = new FailsOnceMaterializer(controller);
    const store = new MemoryStore();
    const first = adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("SUCCEEDED")), {
      materializer,
      store,
    });

    const error = await failure(first.adapter.generate(request(selectedModel), controller.signal), "CANCELLED");

    expect(error.failure.retryable).toBe(true);
    expect(store.current?.state).toBe("polling");
    expect(store.completions).toHaveLength(0);
    expect(first.observeFailure).not.toHaveBeenCalled();

    const recovery = store.current!;
    const recoveryHttp = new ScriptedHttp(poll("SUCCEEDED"));
    const resumed = adapterFor(selectedModel, recoveryHttp, { materializer, recovery, store });
    await resumed.adapter.generate(request(selectedModel), new AbortController().signal);

    expect(recoveryHttp.requests.map(({ method }) => method)).toEqual(["GET"]);
    expect(materializer.attempts).toBe(2);
    expect(store.completions).toHaveLength(1);
  });

  it("retains an accepted binding for transient async materialization failure and rematerializes on recovery", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const materializer = new FailsOnceMaterializer();
    const store = new MemoryStore();
    const first = adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("SUCCEEDED")), {
      materializer,
      store,
    });

    const error = await failure(first.adapter.generate(request(selectedModel), new AbortController().signal), "UPSTREAM_UNAVAILABLE");

    expect(error.failure).toMatchObject({ phase: "download", retryable: true });
    expect(store.current?.state).toBe("polling");
    expect(store.completions).toHaveLength(0);
    expect(first.observeFailure).not.toHaveBeenCalled();

    const recovery = store.current!;
    const recoveryHttp = new ScriptedHttp(poll("SUCCEEDED"));
    const resumed = adapterFor(selectedModel, recoveryHttp, { materializer, recovery, store });
    await resumed.adapter.generate(request(selectedModel), new AbortController().signal);

    expect(recoveryHttp.requests.map(({ method }) => method)).toEqual(["GET"]);
    expect(materializer.attempts).toBe(2);
    expect(store.completions).toHaveLength(1);
  });

  it("makes a synchronous materialization failure terminal after one generation", async () => {
    const selectedModel = model("wan2.7-image");
    const materializer = new FailsOnceMaterializer(
      undefined,
      new CrossBundleMaterializationError(),
    );
    const http = new ScriptedHttp(syncSuccess());
    const { adapter } = adapterFor(selectedModel, http, { materializer });

    const error = await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "UPSTREAM_UNAVAILABLE");

    expect(error.failure).toMatchObject({
      detail: "DASHSCOPE_IMAGE_MATERIALIZATION_FAILED:host=dashscope-result[.]oss-cn-hangzhou[.]aliyuncs[.]com:kind=download-policy-denied",
      phase: "download",
      retryable: false,
    });
    expect(http.requests).toHaveLength(1);
  });

  it("aborts a stalled resource resolution at the child deadline", async () => {
    const selectedModel = model("wan2.7-image");
    const clock = new TestClock();
    let childSignal: AbortSignal | undefined;
    const stalled: DirectMediaResourceResolver = {
      resolve: async (_input, signal) => {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http, { clock, resourceResolver: stalled });
    const pending = adapter.generate(request(selectedModel, {
      height: 768,
      inputs: [reference(0)],
      width: 768,
    }), new AbortController().signal);
    await Promise.resolve();
    await Promise.resolve();
    clock.fireNext();

    await failure(pending, "TIMEOUT");
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
  });

  it("cancels async resource preflight before submission or binding", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const controller = new AbortController();
    let childSignal: AbortSignal | undefined;
    const stalled: DirectMediaResourceResolver = {
      resolve: async (_input, signal) => {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedHttp();
    const store = new MemoryStore();
    const { adapter } = adapterFor(selectedModel, http, { resourceResolver: stalled, store });
    const pending = adapter.generate(request(selectedModel, { inputs: [reference(0)] }), controller.signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    controller.abort();

    const error = await failure(pending, "CANCELLED");

    expect(error.failure.phase).toBe("cancel");
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });

  it("times out async resource preflight before submission or binding", async () => {
    const selectedModel = model("wan2.7-image-pro");
    const clock = new TestClock();
    let childSignal: AbortSignal | undefined;
    const stalled: DirectMediaResourceResolver = {
      resolve: async (_input, signal) => {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedHttp();
    const store = new MemoryStore();
    const { adapter } = adapterFor(selectedModel, http, { clock, resourceResolver: stalled, store });
    const pending = adapter.generate(request(selectedModel, { inputs: [reference(0)] }), new AbortController().signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    clock.fireNext();

    const error = await failure(pending, "TIMEOUT");

    expect(error.failure.phase).toBe("connect");
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });

  it("materializes an official signed OSS URL through dashscope-managed policy", async () => {
    const selectedModel = model("wan2.7-image");
    const selectedBinding = binding(selectedModel);
    const materializer = new PolicyMaterializer(directMediaPolicy(selectedBinding));
    const signedUrl = "https://result-01.oss-cn-beijing.aliyuncs.com/image.png?Expires=1785686400&OSSAccessKeyId=key&Signature=signed";
    const { adapter } = adapterFor(selectedModel, new ScriptedHttp(syncSuccess(signedUrl)), {
      materializer,
      selectedBinding,
    });

    await adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal);

    expect(materializer.published).toBe(1);
    expect(materializer.requests[0]!.source).toEqual({ kind: "url", url: signedUrl });
  });

  it("does not publish an otherwise valid signed OSS URL when retrieval rejects an expired signature", async () => {
    const selectedModel = model("wan2.7-image");
    const selectedBinding = binding(selectedModel);
    const materializer = new PolicyMaterializer(directMediaPolicy(selectedBinding), {
      retrieval_status: 403,
    });
    const expiredUrl = "https://result-01.oss-cn-beijing.aliyuncs.com/image.png?Expires=1&OSSAccessKeyId=expired-key&Signature=expired-secret";
    const { adapter } = adapterFor(selectedModel, new ScriptedHttp(syncSuccess(expiredUrl)), {
      materializer,
      selectedBinding,
    });

    const error = await failure(adapter.generate(
      request(selectedModel, { height: 768, width: 768 }),
      new AbortController().signal,
    ), "UPSTREAM_UNAVAILABLE");

    expect(error.failure).toMatchObject({ phase: "download", retryable: false });
    expect(JSON.stringify(error)).not.toContain("expired-key");
    expect(JSON.stringify(error)).not.toContain("expired-secret");
    expect(materializer.requests[0]!.source).toEqual({ kind: "url", url: expiredUrl });
    expect(materializer.published).toBe(0);
  });

  it.each([
    ["evil suffix", "https://result-01.oss-cn-beijing.aliyuncs.com.evil.test/image.png"],
    ["unsupported region", "https://result-01.oss-cn-chengdu.aliyuncs.com/image.png"],
    ["credentials", "https://user:secret@result-01.oss-cn-beijing.aliyuncs.com/image.png"],
    ["fragment", "https://result-01.oss-cn-beijing.aliyuncs.com/image.png#secret"],
  ])("does not publish a DashScope output rejected for %s", async (_label, providerUrl) => {
    const selectedModel = model("wan2.7-image");
    const selectedBinding = binding(selectedModel);
    const materializer = new PolicyMaterializer(directMediaPolicy(selectedBinding));
    const { adapter } = adapterFor(selectedModel, new ScriptedHttp(syncSuccess(providerUrl)), {
      materializer,
      selectedBinding,
    });

    await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal),
      providerUrl.includes("@") || providerUrl.includes("#") ? "OUTPUT_INVALID" : "UPSTREAM_UNAVAILABLE");

    expect(materializer.published).toBe(0);
  });

  it("does not publish a redirect outside dashscope-managed policy", async () => {
    const selectedModel = model("wan2.7-image");
    const selectedBinding = binding(selectedModel);
    const materializer = new PolicyMaterializer(
      directMediaPolicy(selectedBinding),
      { redirect: "https://evil.test/final.png" },
    );
    const { adapter } = adapterFor(selectedModel, new ScriptedHttp(syncSuccess(
      "https://result-01.oss-cn-beijing.aliyuncs.com/start.png",
    )), { materializer, selectedBinding });

    await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), "UPSTREAM_UNAVAILABLE");

    expect(materializer.requests).toHaveLength(1);
    expect(materializer.published).toBe(0);
  });

  it("requires dashscope-managed output policy and exact protocol identity", () => {
    const selectedModel = model("wan2.7-image");
    const exact = binding(selectedModel);
    const { digest: _digest, ...body } = exact.protocol;
    const wrongPolicy = createDirectMediaModelBinding({
      model: selectedModel,
      parameters: exact.parameters,
      profile_id: PROFILE_ID,
      protocol: createDirectMediaProtocolBinding({ ...body, output_policy: "same-origin" }),
    });
    expect(() => adapterFor(selectedModel, new ScriptedHttp(), { selectedBinding: wrongPolicy })).toThrow(TypeError);

    const asyncByNameOnly = binding(selectedModel, "dashscope-image-2.7-async");
    expect(() => adapterFor(selectedModel, new ScriptedHttp(), { selectedBinding: asyncByNameOnly })).toThrow(TypeError);
  });

  it("maps HTTP status safely and never exposes provider response secrets", async () => {
    const selectedModel = model("wan2.7-image");
    for (const [status, code] of [[401, "AUTHENTICATION_FAILED"], [403, "PERMISSION_DENIED"], [429, "RATE_LIMITED"], [503, "UPSTREAM_UNAVAILABLE"]] as const) {
      const http = new ScriptedHttp(rawReply('{"secret":"sk-do-not-leak"}', status));
      const { adapter } = adapterFor(selectedModel, http);
      const error = await failure(adapter.generate(request(selectedModel, { height: 768, width: 768 }), new AbortController().signal), code);
      expect(JSON.stringify(error)).not.toContain("sk-do-not-leak");
    }
  });

  it("honors an already-aborted signal without resolving resources or sending", async () => {
    const selectedModel = model("wan2.7-image");
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http);
    const controller = new AbortController();
    controller.abort();

    await failure(adapter.generate(request(selectedModel, { inputs: [reference(0)] }), controller.signal), "CANCELLED");
    expect(http.requests).toHaveLength(0);
  });

  it("registers Vision and all exact Image bindings while rejecting incomplete sets", () => {
    const visionParameters = createDirectMediaParameterValidator({
      enable_thinking: { default: false, kind: "boolean" },
    });
    const visionModel: ModelDescriptor = {
      adapter: ADAPTER,
      capabilities: ["vision"],
      input_modalities: ["text", "image", "video"],
      model_id: "qwen3.5-plus-2026-02-15",
      output_modalities: ["text", "json"],
      parameter_schema: visionParameters.parameter_schema,
      provider_id: "dashscope",
      verified: true,
      version: "2026-02-15",
    };
    const images = [model("wan2.6-t2i"), model("wan2.7-image"), model("wan2.7-image-pro")];
    const allModels = [visionModel, ...images];
    const selectedProfile = profile(allModels);
    const visionBinding = createDirectMediaModelBinding({
      model: visionModel,
      parameters: visionParameters,
      profile_id: PROFILE_ID,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "vision",
        input_roles: ["reference_image", "reference_video"],
        model_id: visionModel.model_id,
        model_version: visionModel.version,
        operation: "dashscope-vision",
        output_policy: "none",
        protocol: "dashscope-vl-sync",
        provider_id: "dashscope",
        submission: "synchronous",
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
    const allBindings = [visionBinding, ...images.map((entry) => binding(entry))];
    const http = new ScriptedHttp();
    const clock = new TestClock();
    const selectedSnapshot = snapshot(selectedProfile);
    const dependencies = {
      clock,
      http,
      image: {
        materializer: new RecordingMaterializer(),
        observe_failure: vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
          digest: "f".repeat(64), kind: "safe-failure" as const, task_id: recovery.identity.task_id,
        })),
        poll_interval_ms: 1,
        resources: resources(),
        snapshot: selectedSnapshot,
        sleeper: { sleep: async () => undefined },
        store: new MemoryStore(),
      },
      resources: resources(),
    };

    const registration = createDashScopeRegistration(selectedProfile, allBindings, dependencies);
    expect(registration.descriptor.capabilities).toEqual(["vision", "image"]);
    expect(registration.createVision).toBeTypeOf("function");
    expect(registration.createImage).toBeTypeOf("function");
    const canvas = { width: 1280, height: 720 };
    const legacy = registration.image_configurations?.["wan2.6-t2i"];
    const sync = registration.image_configurations?.["wan2.7-image"];
    expect(legacy?.dimensions).toMatchObject({ min_pixels: 1280 ** 2, max_pixels: 1440 ** 2, max_aspect_ratio: 4 });
    expect(sync?.dimensions).toMatchObject({ min_pixels: 768 ** 2, max_pixels: 2048 ** 2, max_aspect_ratio: 8 });
    expect(registration.image_configurations?.["wan2.7-image-pro"]).toBeUndefined();
    const selected = selectImageGenerationSize(canvas, legacy);
    expect(selected.width * selected.height).toBeGreaterThanOrEqual(1280 ** 2);
    expect(() => selectImageGenerationSize(canvas, legacy, canvas)).toThrow("image_generation_dimensions_unavailable");
    expect(selectImageGenerationSize(canvas, sync)).toEqual(canvas);
    expect(() => createDashScopeRegistration(selectedProfile, allBindings.slice(0, -1), dependencies)).toThrow(TypeError);
    expect(() => createDashScopeRegistration(selectedProfile, [...allBindings, allBindings[1]!], dependencies)).toThrow(TypeError);
  });
});
