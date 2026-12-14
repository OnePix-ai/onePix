import { TemporaryVideoUploadError } from "../src/direct-media/temporary-video-upload-error.js";
import { describe, expect, it, vi } from "vitest";
import { listDashScopeModelDescriptors } from "../src/dashscope/catalog.js";

import {
  ProviderOperationError,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  visionAnalysisRequestSchema,
} from "@onepix/model-ports";
import {
  createDashScopeBindings,
  createDashScopeRegistration,
  DashScopeVisionAdapter,
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  ProviderConcurrencyRegistry,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import {
  createProviderMediaHttpBoundary,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["vision"],
  input_modalities: ["text", "image", "video"],
  model_id: "qwen3.5-plus-2026-02-15",
  output_modalities: ["text", "json"],
  parameter_schema: {
    additionalProperties: false,
    properties: { enable_thinking: { default: false, type: "boolean" } },
    type: "object",
  },
  provider_id: "dashscope",
  verified: true,
  version: "2026-02-15",
};
const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER,
  alias: "dashscope",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "DashScope",
  enabled: true,
  endpoint: { kind: "https", origin: "https://dashscope.aliyuncs.com", proxy: null },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 100,
    idle_timeout_ms: 100,
    max_attempts: 1,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 100,
    total_timeout_ms: 1_000,
  },
  models: [MODEL],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "dashscope",
  result_origins: ["https://dashscope.aliyuncs.com"],
  template_id: "dashscope-media",
  template_version: 1,
};
const REQUEST = visionAnalysisRequestSchema.parse({
  correlation_id: "correlation_01j00000000000000000000000",
  inputs: [
    { kind: "image", resource: { digest: "a".repeat(64), id: "res_01j00000000000000000000000", schema_version: 1, task_id: "task_01j00000000000000000000000" } },
    { kind: "video", resource: { digest: "b".repeat(64), id: "res_01j00000000000000000000001", schema_version: 1, task_id: "task_01j00000000000000000000000" } },
  ],
  max_output_tokens: 128,
  prompt: "Describe the scene.",
  response_format: "text",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: MODEL.provider_id,
  },
  task_id: "task_01j00000000000000000000000",
  temperature: 0.2,
});
const SINGLE_INPUT_REQUEST = visionAnalysisRequestSchema.parse({
  ...REQUEST,
  inputs: [REQUEST.inputs[0]],
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #nextHandle = 1;

  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#nextHandle++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  fireNext(): void {
    const next = this.timers.entries().next().value as [number, () => void] | undefined;
    if (next === undefined) throw new Error("Expected a timer");
    next[1]();
  }
}

class ScriptedMediaHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly scripts: Array<ProviderHttpResponse | ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)>;

  constructor(...scripts: ScriptedMediaHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

const mediaBoundary = createProviderMediaHttpBoundary();

function binding(enableThinking = false, sourceModel = MODEL) {
  const parameters = createDirectMediaParameterValidator({
    enable_thinking: { default: enableThinking, kind: "boolean" },
  });
  const model = { ...sourceModel, parameter_schema: parameters.parameter_schema };
  return createDirectMediaModelBinding({
    model,
    parameters,
    profile_id: PROFILE.profile_id,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "vision",
      input_roles: ["reference_image", "reference_video"],
      model_id: model.model_id,
      model_version: model.version,
      operation: "dashscope-vision",
      output_policy: "none",
      protocol: "dashscope-vl-sync",
      provider_id: model.provider_id,
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
    }),
  });
}

function resourceResolver(): DirectMediaResourceResolver {
  return {
    async resolve({ expected_kind, resource, task_id }) {
      if (resource.task_id !== task_id) throw new Error("wrong task");
      const contentType = expected_kind === "image" ? "image/png" : "video/mp4";
      const bytes = new TextEncoder().encode(expected_kind === "image" ? "image-data" : "video-data");
      return {
        content_type: contentType,
        filename: `${resource.id}.${expected_kind === "image" ? "png" : "mp4"}`,
        grant: mediaBoundary.grantIssuer.issue({
          byte_length: bytes.byteLength,
          content_type: contentType,
          filename: `${resource.id}.${expected_kind === "image" ? "png" : "mp4"}`,
          kind: expected_kind,
          async *open() { yield bytes; },
        }),
        size: bytes.byteLength,
      };
    },
  };
}

function resolvedResource(
  grant: ReturnType<typeof mediaBoundary.grantIssuer.issue>,
  overrides: Partial<{ content_type: string; filename: string; size: number }> = {},
) {
  return {
    content_type: overrides.content_type ?? grant.content_type,
    filename: overrides.filename ?? grant.filename,
    grant,
    size: overrides.size ?? grant.byte_length,
  };
}

function iteratorGrant(
  iterator: AsyncIterator<Uint8Array>,
  byteLength = 1,
) {
  return mediaBoundary.grantIssuer.issue({
    byte_length: byteLength,
    content_type: "image/png",
    filename: "input.png",
    kind: "image",
    open() {
      return { [Symbol.asyncIterator]: () => iterator };
    },
  });
}

function immediateGrant(kind: "image" | "video") {
  const bytes = Uint8Array.of(1);
  const contentType = kind === "image" ? "image/png" : "video/mp4";
  return mediaBoundary.grantIssuer.issue({
    byte_length: bytes.byteLength,
    content_type: contentType,
    filename: `input.${kind === "image" ? "png" : "mp4"}`,
    kind,
    async *open() { yield bytes; },
  });
}

function emptyAsyncIterable(): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: async (): Promise<IteratorResult<Uint8Array>> => ({ done: true, value: undefined }),
      };
    },
  };
}

function imageThenVideoResolver(imageGrant: ReturnType<typeof mediaBoundary.grantIssuer.issue>): DirectMediaResourceResolver {
  return {
    resolve: async ({ expected_kind }) => resolvedResource(
      expected_kind === "image" ? imageGrant : immediateGrant("video"),
    ),
  };
}

function reply(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ProviderHttpResponse {
  return { body: new TextEncoder().encode(JSON.stringify(body)), headers, status };
}

function rawReply(body: string | Uint8Array, status = 200): ProviderHttpResponse {
  return { body: typeof body === "string" ? new TextEncoder().encode(body) : body, headers: {}, status };
}

function completion(text = "scene", usage = { input_tokens: 4, output_tokens: 2, total_tokens: 6 }): ProviderHttpResponse {
  return reply({
    output: { choices: [{ message: { content: [{ text }], role: "assistant" } }] },
    usage,
  });
}

function adapterFor(
  http: ProviderMediaHttpTransport,
  options: { uploadTemporaryVideo?: import("../src/direct-media/index.js").TemporaryVideoUpload; clock?: ManualClock; model?: ModelDescriptor; profile?: SafeProviderProfileV4; protocol?: ReturnType<typeof binding>; resources?: DirectMediaResourceResolver } = {},
): { adapter: DashScopeVisionAdapter; clock: ManualClock } {
  const clock = options.clock ?? new ManualClock();
  const model = options.model ?? MODEL;
  return {
    adapter: new DashScopeVisionAdapter(options.profile ?? PROFILE, model, options.protocol ?? binding(), {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      resources: options.resources ?? resourceResolver(),
      ...(options.uploadTemporaryVideo && {uploadTemporaryVideo:options.uploadTemporaryVideo}),
      snapshot_id: SNAPSHOT_ID,
    }),
    clock,
  };
}

async function expectFailure(promise: Promise<unknown>, code: string, retryable: boolean): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, retryable } });
  return error as ProviderOperationError;
}

describe("DashScope Vision", () => {
  it.each([
    ["qwen4-max", true], ["qwen3.8-flash", true], ["qwen3.8-max-0902", true],
    ["qwen3.7-plus", true], ["qwen3.6-plus", true], ["qwen3.5-flash", true], ["qwen3-vl-plus", true],
    ["deepseek-v4.1-flash", false], ["deepseek-v4.1-flash-1017", false],
    ["kimi-k3.1-pro", false], ["kimi-k3", false], ["kimi-k2.7-code", true], ["kimi-k2.6", true], ["kimi-k2.5", true],
  ] as const)("routes %s through the native multimodal API with only its declared input kinds", async (modelId, video) => {
    const model = listDashScopeModelDescriptors().find(row => row.model_id === modelId)!;
    expect(model).toMatchObject({
      capabilities: ["vision"], input_modalities: video ? ["text", "image", "video"] : ["text", "image"],
    });
    const profile = { ...PROFILE, models: [model] };
    const bindings = createDashScopeBindings(profile);
    expect(bindings[0]?.protocol.input_roles).toEqual(video ? ["reference_image", "reference_video"] : ["reference_image"]);
    const http = new ScriptedMediaHttp(completion('{"scene":"sky"}'));
    const clock = new ManualClock();
    const resolve = vi.fn(resourceResolver().resolve);
    const registration = createDashScopeRegistration(profile, bindings, { clock, http, resources: { resolve } });
    const adapter = registration.createVision!(model, {
      concurrency: new ProviderConcurrencyRegistry(clock), http: {} as never, profile, snapshot_id: SNAPSHOT_ID,
    });
    const selection = { ...REQUEST.selection, model_id: modelId };
    const signal = new AbortController().signal;
    if (!video) {
      await expectFailure(adapter.analyze({ ...REQUEST, selection }, signal), "CAPABILITY_UNAVAILABLE", false);
      expect(resolve).not.toHaveBeenCalled();
      expect(http.requests).toHaveLength(0);
    }
    await expect(adapter.analyze({ ...(video ? REQUEST : SINGLE_INPUT_REQUEST), selection, response_format: "json" }, signal))
      .resolves.toMatchObject({ response: { scene: "sky" } });
    expect(http.requests[0]).toMatchObject({
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      json: { model: modelId, input: { messages: [{ content: expect.arrayContaining([
        { text: expect.stringMatching(/json/iu) },
        { image: expect.stringMatching(/^data:image\//u) },
      ]) }] } },
    });
    if (modelId.startsWith("kimi-")) expect(http.requests[0]?.json?.parameters).not.toHaveProperty("temperature");
    if (modelId === "kimi-k2.7-code") expect(http.requests[0]?.json?.parameters).not.toHaveProperty("enable_thinking", false);
  });

  it("preserves a beacon.host connectivity diagnosis before submitting vision media", async () => {
    const grant = mediaBoundary.grantIssuer.issue({kind:"video",content_type:"video/mp4",filename:"private.mp4",byte_length:21*1024*1024,
      async *open(): AsyncGenerator<Uint8Array> { throw new Error("Unreachable upload stream"); } });
    const http = new ScriptedMediaHttp();
    const {adapter} = adapterFor(http, {resources:{...resourceResolver(),resolveVideoUpload:async () => resolvedResource(grant)},
      uploadTemporaryVideo:async () => { throw new TemporaryVideoUploadError("unavailable"); }});
    await expect(adapter.analyze(REQUEST,new AbortController().signal)).rejects.toMatchObject({failure:{
      code:"UPSTREAM_UNAVAILABLE",phase:"connect",detail:"beacon.host could not complete the temporary video upload",retryable:false,
    }});
    expect(http.requests).toHaveLength(0);
  });
  it("dispatches qwen3.8-max through the native multimodal endpoint", async () => {
    const model = { ...MODEL, model_id: "qwen3.8-max", version: "provider-managed" };
    const profile = { ...PROFILE, models: [model, MODEL] };
    const http = new ScriptedMediaHttp(completion());
    const clock = new ManualClock();
    const registration = createDashScopeRegistration(profile, createDashScopeBindings(profile), {
      clock, http, resources: resourceResolver(),
    });
    const adapter = registration.createVision!(model, {
      concurrency: new ProviderConcurrencyRegistry(clock), http: {} as never, profile, snapshot_id: SNAPSHOT_ID,
    });
    await expect(adapter.analyze({
      ...REQUEST, selection: { ...REQUEST.selection, model_id: model.model_id },
    }, new AbortController().signal)).resolves.toMatchObject({ response: "scene" });
    expect(http.requests[0]).toMatchObject({
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      json: { model: model.model_id },
    });
  });

  it("sends the exact prompt-first ordered multimodal request and returns usage", async () => {
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http);

    await expect(adapter.analyze(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      diagnostics: [],
      response: "scene",
      response_format: "text",
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });

    const sent = http.requests[0]!;
    expect(sent).toMatchObject({
      credential: { credential_ref: PROFILE.credential_ref, placements: [{ kind: "bearer" }] },
      method: "POST",
      operation: "non-idempotent-submit",
      origin: PROFILE.endpoint.origin,
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      proxy: null,
      redirectPolicy: "reject",
    });
    expect(sent.json).toEqual({
      input: { messages: [{ content: [
        { text: REQUEST.prompt },
        { image: "data:image/png;base64,aW1hZ2UtZGF0YQ==" },
        { video: "data:video/mp4;base64,dmlkZW8tZGF0YQ==" },
      ], role: "user" }] },
      model: MODEL.model_id,
      parameters: {
        enable_thinking: false,
        max_tokens: REQUEST.max_output_tokens,
        result_format: "message",
        temperature: REQUEST.temperature,
      },
    });
  });

  it.each([
    '{"scene":{"quiet":true}}',
    '```json\n{"scene":{"quiet":true}}\n```',
    '\uFEFF```json\n{"scene":{"quiet":true}}\n```',
    '\uFEFF{"scene":{"quiet":true}}',
  ])("parses completed assistant JSON presentation %j and omits absent usage", async (text) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ message: { content: [{ text }], role: "assistant" } }] },
    })));
    await expect(adapter.analyze({ ...REQUEST, response_format: "json" }, new AbortController().signal))
      .resolves.toEqual({ adapter: ADAPTER, diagnostics: [], response: { scene: { quiet: true } }, response_format: "json" });
  });

  it.each([
    ["length", {}],
    ["content_filter", {}],
    ["tool_calls", {}],
    ["stop", { refusal: "Cannot comply" }],
    ["stop", { tool_calls: [{ id: "call", type: "function" }] }],
    ["stop", { audio: { data: "unsupported" } }],
  ])("rejects hostile termination %s even when JSON content is complete", async (finish_reason, extra) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ finish_reason, message: { ...extra, content: [{ text: '{"scene":"blue"}' }], role: "assistant" } }] },
    })));
    await expectFailure(adapter.analyze({ ...REQUEST, response_format: "json" }, new AbortController().signal), "OUTPUT_INVALID", false);
  });

  it.each([
    ["prose", 'Here is JSON:\n```json\n{}\n```'],
    ["multiple fences", '```json\n{}\n```\n```json\n{}\n```'],
    ["incomplete fence", '```json\n{"scene":"blue"}'],
    ["duplicate keys", '```json\n{"scene":"blue","scene":"red"}\n```'],
    ["nested prototype key", '{"scene":[{"__proto__":{}}]}'],
  ])("rejects %s in assistant JSON content", async (_name, text) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion(text)));
    await expectFailure(adapter.analyze({ ...REQUEST, response_format: "json" }, new AbortController().signal), "OUTPUT_INVALID", false);
  });

  it("keeps a BOM and JSON fence verbatim in text mode", async () => {
    const text = '\uFEFF```json\n{"scene":"blue"}\n```';
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion(text)));
    await expect(adapter.analyze(REQUEST, new AbortController().signal))
      .resolves.toMatchObject({ response: text, response_format: "text" });
  });

  it("accepts documented request and choice metadata without exposing it", async () => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ finish_reason: "stop", message: { content: [{ text: "scene" }], role: "assistant" } }] },
      request_id: "dashscope-request-01",
    })));
    await expect(adapter.analyze(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER, diagnostics: [], response: "scene", response_format: "text",
    });
  });

  it("accepts and discards bounded reasoning content for a thinking-enabled binding", async () => {
    const protocol = binding(true);
    const model = { ...MODEL, parameter_schema: protocol.parameters.parameter_schema };
    const profile = { ...PROFILE, models: [model] };
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{
        finish_reason: "stop",
        message: { content: [{ text: "scene" }], reasoning_content: "private chain", role: "assistant" },
      }] },
    })), { model, profile, protocol });
    await expect(adapter.analyze(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER, diagnostics: [], response: "scene", response_format: "text",
    });
  });

  it("derives total multimodal usage while discarding documented breakdown details", async () => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ finish_reason: "stop", message: { content: [{ text: "scene" }], role: "assistant" } }] },
      usage: {
        image_tokens: 12,
        input_tokens: 4,
        input_tokens_details: { image_tokens: 12, text_tokens: 4 },
        output_tokens: 2,
        output_tokens_details: { reasoning_tokens: 1, text_tokens: 1 },
        video_tokens: 0,
      },
    })));
    await expect(adapter.analyze(REQUEST, new AbortController().signal)).resolves.toMatchObject({
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
  });

  it("keeps the vision result and drops inconsistent optional accounting", async () => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ finish_reason: "stop", message: { content: [{ text: "scene" }], role: "assistant" } }] },
      model: "vision-serving-release", usage: { input_tokens: 4, output_tokens: 2, total_tokens: 7 },
    })));
    const result=await adapter.analyze(REQUEST, new AbortController().signal);
    expect(result).toMatchObject({response:"scene",reported_model_id:"vision-serving-release"});
    expect(result).not.toHaveProperty("usage");
  });

  it("rejects an exact selection or binding mismatch before resolving resources or networking", async () => {
    let resolves = 0;
    const resources = { resolve: async () => { resolves += 1; throw new Error("unreachable"); } } as DirectMediaResourceResolver;
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, { resources });
    await expectFailure(adapter.analyze({ ...REQUEST, selection: { ...REQUEST.selection, model_id: "other" } }, new AbortController().signal), "CAPABILITY_UNAVAILABLE", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i safely", async (status, code, retryable) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({ message: "secret" }, status)));
    await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), code, retryable);
  });

  it("holds its provider permit while the first request is in flight", async () => {
    const clock = new ManualClock();
    let releaseFirst!: () => void;
    const firstResponse = new Promise<ProviderHttpResponse>((resolve) => { releaseFirst = () => resolve(completion()); });
    const http = new ScriptedMediaHttp(
      async () => firstResponse,
      completion(),
    );
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const first = new DashScopeVisionAdapter(PROFILE, MODEL, binding(), { clock, concurrency, http, resources: resourceResolver(), snapshot_id: SNAPSHOT_ID });
    const second = new DashScopeVisionAdapter(PROFILE, MODEL, binding(), { clock, concurrency, http, resources: resourceResolver(), snapshot_id: SNAPSHOT_ID });
    const firstPending = first.analyze(REQUEST, new AbortController().signal);
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    const secondPending = second.analyze({ ...REQUEST, correlation_id: "correlation_01j00000000000000000000001" }, new AbortController().signal);
    expect(http.requests).toHaveLength(1);
    releaseFirst();
    await expect(Promise.all([firstPending, secondPending])).resolves.toHaveLength(2);
    expect(http.requests).toHaveLength(2);
  });

  it("does not automatically retry a retryable 5xx submit failure", async () => {
    const http = new ScriptedMediaHttp(reply({}, 500), completion());
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 3 } };
    const { adapter } = adapterFor(http, { profile });
    await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), "UPSTREAM_UNAVAILABLE", true);
    expect(http.requests).toHaveLength(1);
  });

  it("maps abort during a held request without leaking the prompt or media payload", async () => {
    const controller = new AbortController();
    const http = new ScriptedMediaHttp(async (_input, signal) => new Promise<ProviderHttpResponse>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("/private/path raw base64 aW1hZ2UtZGF0YQ==")), { once: true });
    }));
    const { adapter } = adapterFor(http);
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    controller.abort();
    const error = await expectFailure(pending, "CANCELLED", false);
    const serialized = JSON.stringify(error);
    for (const secret of [REQUEST.prompt, "aW1hZ2UtZGF0YQ==", "/private/path", PROFILE.endpoint.origin]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("cancels a stalled resource resolution through its child scope before networking", async () => {
    const controller = new AbortController();
    let childSignal: AbortSignal | undefined;
    const resources: DirectMediaResourceResolver = {
      resolve: async (_request, signal) => {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, { resources });
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    controller.abort();
    const outcome = await Promise.race([
      pending.then(() => undefined, (error: unknown) => error),
      new Promise<undefined>((resolve) => setTimeout(resolve, 50)),
    ]);
    expect(outcome).toMatchObject({ failure: { code: "CANCELLED", retryable: false } });
    expect(childSignal).not.toBe(controller.signal);
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
  });

  it("preserves CANCELLED when an abort-aware resolver rejects synchronously", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const resources: DirectMediaResourceResolver = {
      resolve: async (_request, signal) => new Promise((_resolve, reject) => {
        started = () => undefined;
        signal.addEventListener("abort", () => reject(new Error("resolver stopped")), { once: true });
      }),
    };
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { resources });
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(started).toBeTypeOf("function"));
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
  });

  it("preserves CANCELLED when resolver invocation aborts and throws synchronously", async () => {
    const controller = new AbortController();
    const resources = {
      get resolve() {
        controller.abort();
        throw new Error("resolver invocation failed");
      },
    } as unknown as DirectMediaResourceResolver;
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { resources });
    await expectFailure(adapter.analyze(REQUEST, controller.signal), "CANCELLED", false);
  });

  it("does not read a synchronous-throwing resolver when already aborted", async () => {
    const controller = new AbortController();
    let resolveReads = 0;
    const resources = {
      get resolve() {
        resolveReads += 1;
        throw new Error("must not read");
      },
    } as unknown as DirectMediaResourceResolver;
    controller.abort();
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { resources });
    await expectFailure(adapter.analyze(REQUEST, controller.signal), "CANCELLED", false);
    expect(resolveReads).toBe(0);
  });

  it("maps a stalled grant next call to CANCELLED and invokes iterator return", async () => {
    const controller = new AbortController();
    const iterator = {
      next: vi.fn(async () => new Promise<IteratorResult<Uint8Array>>(() => undefined)),
      return: vi.fn(async () => ({ done: true, value: undefined })),
    } as AsyncIterator<Uint8Array>;
    const grant = iteratorGrant(iterator);
    const resources = imageThenVideoResolver(grant);
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { resources });
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(iterator.next).toHaveBeenCalledOnce());
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
    expect(iterator.return).toHaveBeenCalledOnce();
  });

  it("preserves CANCELLED when best-effort iterator return throws synchronously", async () => {
    const controller = new AbortController();
    const iterator = {
      next: vi.fn(async () => new Promise<IteratorResult<Uint8Array>>(() => undefined)),
      return: vi.fn(() => { throw new Error("cleanup failed"); }),
    } as AsyncIterator<Uint8Array>;
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), {
      resources: imageThenVideoResolver(iteratorGrant(iterator)),
    });
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(iterator.next).toHaveBeenCalledOnce());
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
    expect(iterator.return).toHaveBeenCalledOnce();
  });

  it("preserves CANCELLED when the iterator return property getter throws", async () => {
    const controller = new AbortController();
    const iterator = {
      next: vi.fn(async () => new Promise<IteratorResult<Uint8Array>>(() => undefined)),
    } as AsyncIterator<Uint8Array>;
    Object.defineProperty(iterator, "return", { get: () => { throw new Error("return getter failed"); } });
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), {
      resources: imageThenVideoResolver(iteratorGrant(iterator)),
    });
    const pending = adapter.analyze(REQUEST, controller.signal);
    await vi.waitFor(() => expect(iterator.next).toHaveBeenCalledOnce());
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
  });

  it("preserves CANCELLED when iterator next invocation aborts and throws synchronously", async () => {
    const controller = new AbortController();
    const iterator = {
      next: () => { controller.abort(); throw new Error("next failed"); },
      return: vi.fn(async () => ({ done: true, value: undefined })),
    } as AsyncIterator<Uint8Array>;
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), {
      resources: imageThenVideoResolver(iteratorGrant(iterator)),
    });
    await expectFailure(adapter.analyze(REQUEST, controller.signal), "CANCELLED", false);
    expect(iterator.return).toHaveBeenCalledOnce();
  });

  it("preserves CANCELLED when async iterator acquisition aborts and throws synchronously", async () => {
    const controller = new AbortController();
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1, content_type: "image/png", filename: "input.png", kind: "image",
      open() {
        const iterable = {} as AsyncIterable<Uint8Array>;
        Object.defineProperty(iterable, Symbol.asyncIterator, {
          get() { controller.abort(); throw new Error("iterator acquisition failed"); },
        });
        return iterable;
      },
    });
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), {
      resources: imageThenVideoResolver(grant),
    });
    await expectFailure(adapter.analyze(REQUEST, controller.signal), "CANCELLED", false);
  });

  it("skips an ordinary grant open when a single-input scope is already expired", async () => {
    const clock = new ManualClock();
    const open = vi.fn(() => emptyAsyncIterable());
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1, content_type: "image/png", filename: "input.png", kind: "image",
      open,
    });
    const resources: DirectMediaResourceResolver = {
      resolve: async () => {
        clock.nowMs = PROFILE.limits.total_timeout_ms;
        return resolvedResource(grant);
      },
    };
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { clock, resources });
    await expectFailure(adapter.analyze(SINGLE_INPUT_REQUEST, new AbortController().signal), "TIMEOUT", true);
    expect(open).not.toHaveBeenCalled();
  });

  it("skips an ordinary grant open for an already-aborted single-input request", async () => {
    const open = vi.fn(() => emptyAsyncIterable());
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1, content_type: "image/png", filename: "input.png", kind: "image", open,
    });
    const controller = new AbortController();
    controller.abort();
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), {
      resources: { resolve: async () => resolvedResource(grant) },
    });
    await expectFailure(adapter.analyze(SINGLE_INPUT_REQUEST, controller.signal), "CANCELLED", false);
    expect(open).not.toHaveBeenCalled();
  });

  it("maps a stalled grant next call to TIMEOUT and aborts its child scope", async () => {
    const clock = new ManualClock();
    let childSignal: AbortSignal | undefined;
    const iterator = {
      next: vi.fn(async () => new Promise<IteratorResult<Uint8Array>>(() => undefined)),
      return: vi.fn(async () => ({ done: true, value: undefined })),
    } as AsyncIterator<Uint8Array>;
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1, content_type: "image/png", filename: "input.png", kind: "image",
      open(signal) { childSignal = signal; return { [Symbol.asyncIterator]: () => iterator }; },
    });
    const resources = imageThenVideoResolver(grant);
    const { adapter } = adapterFor(new ScriptedMediaHttp(completion()), { clock, resources });
    const pending = adapter.analyze(REQUEST, new AbortController().signal);
    await vi.waitFor(() => expect(iterator.next).toHaveBeenCalledOnce());
    clock.fireNext();
    await expectFailure(pending, "TIMEOUT", true);
    expect(childSignal?.aborted).toBe(true);
    expect(iterator.return).toHaveBeenCalledOnce();
  });

  it("returns an iterator after a malformed chunk without networking", async () => {
    const iterator = {
      next: vi.fn(async () => ({ done: false, value: Uint8Array.of(1, 2) })),
      return: vi.fn(async () => ({ done: true, value: undefined })),
    } as AsyncIterator<Uint8Array>;
    const grant = iteratorGrant(iterator);
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, { resources: imageThenVideoResolver(grant) });
    await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), "CONFIG_INVALID", false);
    expect(iterator.return).toHaveBeenCalledOnce();
    expect(http.requests).toHaveLength(0);
  });

  it("rejects resolver metadata that disagrees with its grant before opening it", async () => {
    const grant = iteratorGrant({
      next: vi.fn(async () => ({ done: true, value: undefined })),
      return: vi.fn(async () => ({ done: true, value: undefined })),
    } as AsyncIterator<Uint8Array>);
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, {
      resources: { resolve: async () => resolvedResource(grant, { content_type: "video/mp4" }) },
    });
    await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    ["content type", { content_type: "image/jpeg" }],
    ["filename", { filename: "other.png" }],
    ["size", { size: 2 }],
  ] as const)("rejects resolved %s that disagrees with its grant", async (_label, override) => {
    const grant = immediateGrant("image");
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, {
      resources: { resolve: async () => resolvedResource(grant, override) },
    });
    await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects encoded JSON over the shared media budget before opening grants", async () => {
    let opens = 0;
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 20 * 1024 * 1024, content_type: "image/png", filename: "large.png", kind: "image",
      async *open() { opens += 1; },
    });
    const oversized = visionAnalysisRequestSchema.parse({
      ...REQUEST,
      inputs: [0, 1, 2, 3].map((index) => ({
        kind: "image",
        resource: { digest: String(index).repeat(64), id: `res_01j0000000000000000000000${index}`, schema_version: 1, task_id: REQUEST.task_id },
      })),
    });
    const http = new ScriptedMediaHttp(completion());
    let resolveCalls = 0;
    const { adapter } = adapterFor(http, { resources: { resolve: async () => {
      resolveCalls += 1;
      return resolvedResource(grant);
    } } });
    await expectFailure(adapter.analyze(oversized, new AbortController().signal), "CONFIG_INVALID", false);
    expect(opens).toBe(0);
    expect(resolveCalls).toBe(3);
    expect(http.requests).toHaveLength(0);
  });
});

describe("DashScope Vision hostile output and registration", () => {
  it.each([
    ["duplicate response keys", '{"output":{"choices":[]},"output":{"choices":[]}}'],
    ["oversized body", new Uint8Array(1024 * 1024 + 1)],
    ["missing choice", JSON.stringify({ output: { choices: [] } })],
    ["mixed content", JSON.stringify({ output: { choices: [{ message: { content: [{ text: "scene" }, { image: "https://secret.invalid" }], role: "assistant" } }] } })],
    ["missing first text", JSON.stringify({ output: { choices: [{ message: { content: [{}], role: "assistant" } }] } })],
  ])("maps %s to a redacted OUTPUT_INVALID", async (_name, body) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(rawReply(body)));
    const error = await expectFailure(adapter.analyze(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(error.failure.detail).toBe("Provider output was invalid");
    expect(JSON.stringify(error)).not.toContain("secret");
  });

  it("registers only exact DashScope Vision direct-media bindings", () => {
    const exactBinding = binding();
    const registration = createDashScopeRegistration(PROFILE, [exactBinding], {
      clock: new ManualClock(),
      http: new ScriptedMediaHttp(completion()),
      resources: resourceResolver(),
    });
    expect(registration.descriptor).toMatchObject({ adapter: ADAPTER, capabilities: ["vision"], provider_id: "dashscope" });
    expect(registration.directMediaBindings).toEqual([exactBinding]);
    expect(() => createDashScopeRegistration(PROFILE, [], {
      clock: new ManualClock(), http: new ScriptedMediaHttp(completion()), resources: resourceResolver(),
    })).toThrowError(TypeError);
  });

  it("pins verified bindings instead of retaining caller-owned binding objects", () => {
    const callerOwned = { ...binding() };
    const registration = createDashScopeRegistration(PROFILE, [callerOwned], {
      clock: new ManualClock(), http: new ScriptedMediaHttp(completion()), resources: resourceResolver(),
    });
    expect(registration.directMediaBindings?.[0]).not.toBe(callerOwned);
    callerOwned.protocol = { ...callerOwned.protocol, protocol: "tampered" } as never;
    expect(registration.directMediaBindings?.[0]?.protocol.protocol).toBe("dashscope-vl-sync");
  });

  it("rejects an otherwise exact but unreviewed model snapshot", () => {
    const alternate = { ...MODEL, model_id: "qwen3.5-plus", version: "2026-02-16" };
    const profile = { ...PROFILE, models: [alternate] };
    expect(() => createDashScopeRegistration(profile, [binding(false, alternate)], {
      clock: new ManualClock(), http: new ScriptedMediaHttp(completion()), resources: resourceResolver(),
    })).toThrowError(TypeError);
  });
  it("rejects a video role incorrectly attached to an image-only DeepSeek model", () => {
    const model = listDashScopeModelDescriptors().find(row => row.model_id === "deepseek-v4.1-flash")!;
    const profile = { ...PROFILE, models: [model] };
    const exact = createDashScopeBindings(profile)[0]!;
    const { digest: _digest, ...body } = exact.protocol;
    const invalid = createDirectMediaModelBinding({
      model, parameters: exact.parameters, profile_id: profile.profile_id,
      protocol: createDirectMediaProtocolBinding({ ...body, input_roles: ["reference_image", "reference_video"] }),
    });
    expect(() => createDashScopeRegistration(profile, [invalid], {
      clock: new ManualClock(), http: new ScriptedMediaHttp(), resources: resourceResolver(),
    })).toThrowError(TypeError);
  });
});
