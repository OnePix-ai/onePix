import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  type ModelDescriptor,
  type SafeProviderProfile,
  visionAnalysisRequestSchema,
} from "@onepix/model-ports";
import {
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
const PROFILE: SafeProviderProfile = {
  adapter: ADAPTER,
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
  selection: { model_id: MODEL.model_id, provider_id: MODEL.provider_id },
  task_id: "task_01j00000000000000000000000",
  temperature: 0.2,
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
  options: { clock?: ManualClock; profile?: SafeProviderProfile; protocol?: ReturnType<typeof binding>; resources?: DirectMediaResourceResolver } = {},
): { adapter: DashScopeVisionAdapter; clock: ManualClock } {
  const clock = options.clock ?? new ManualClock();
  return {
    adapter: new DashScopeVisionAdapter(options.profile ?? PROFILE, MODEL, options.protocol ?? binding(), {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      resources: options.resources ?? resourceResolver(),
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

  it("parses strict JSON response text and omits absent usage", async () => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      output: { choices: [{ message: { content: [{ text: '{"scene":{"quiet":true}}' }], role: "assistant" } }] },
    })));
    await expect(adapter.analyze({ ...REQUEST, response_format: "json" }, new AbortController().signal))
      .resolves.toEqual({ adapter: ADAPTER, diagnostics: [], response: { scene: { quiet: true } }, response_format: "json" });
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

  it("cancels a stalled resource resolution before it can reach the network", async () => {
    const controller = new AbortController();
    const resources: DirectMediaResourceResolver = {
      resolve: async () => new Promise(() => undefined),
    };
    const http = new ScriptedMediaHttp(completion());
    const { adapter } = adapterFor(http, { resources });
    const pending = adapter.analyze(REQUEST, controller.signal);
    controller.abort();
    const outcome = await Promise.race([
      pending.then(() => undefined, (error: unknown) => error),
      new Promise<undefined>((resolve) => setTimeout(resolve, 50)),
    ]);
    expect(outcome).toMatchObject({ failure: { code: "CANCELLED", retryable: false } });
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

  it("rejects an otherwise exact but unreviewed model snapshot", () => {
    const alternate = { ...MODEL, model_id: "qwen3.5-plus", version: "2026-02-16" };
    const profile = { ...PROFILE, models: [alternate] };
    expect(() => createDashScopeRegistration(profile, [binding(false, alternate)], {
      clock: new ManualClock(), http: new ScriptedMediaHttp(completion()), resources: resourceResolver(),
    })).toThrowError(TypeError);
  });
});
