import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";
import { describe, expect, it, vi } from "vitest";

import {
  isModelCapabilityCandidate,
  ProviderOperationError,
  TextGenerationImagesUnavailableError,
  type CredentialLease,
  type ModelDescriptor,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import type { ResourceRef } from "@onepix/domain";
import {
  buildLlmChatRequest,
  buildLlmChatStreamRequest,
  canProposeFunction,
  createLlmRegistration,
  createProviderFailure,
  LlmTextAdapter,
  llmStreamingDialect,
  listLlmProtocolBindings,
  modelCapabilityFingerprint,
  parseLlmChatResponse,
  providerTemplateById,
  ProviderConcurrencyRegistry,
  resolveModelCapability,
  type DirectMediaResourceResolver,
  type LlmProtocolBinding,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type ProviderHttpRequestInput,
  type ProviderHttpResponse,
  type ProviderHttpStreamResponse,
} from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";

const ADAPTER = { id: "llm-text", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"b".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j10000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j10000000000000000000000" as const;

function bindingFor(providerId: string): LlmProtocolBinding {
  const binding = listLlmProtocolBindings().find(({ provider_id }) => provider_id === providerId);
  if (binding === undefined) throw new TypeError("Missing test binding");
  return binding;
}

function profileFor(
  binding: LlmProtocolBinding,
  overrides: Partial<SafeProviderProfileV4> = {},
): SafeProviderProfileV4 {
  const template = providerTemplateById(binding.template_id);
  const templateModel = template.profile_defaults.models[0]!;
  const model: ModelDescriptor = {
    ...templateModel,
    model_id: "gpt-4.1-mini",
  };
  const defaults = template.profile_defaults;
  return {
    ...defaults,
    alias: `${binding.provider_id}-primary`,
    config: { base_path: binding.base_path },
    ...(defaults.credential_kind === "none" ? {} : { credential_ref: CREDENTIAL_REF }),
    display_name: template.display_name,
    enabled: true,
    models: [model],
    profile_id: PROFILE_ID,
    provider_id: binding.provider_id,
    template_id: binding.template_id,
    template_version: binding.template_version,
    ...overrides,
  };
}

const OPENAI_BINDING = bindingFor("openai");
const OPENAI_PROFILE = withJsonObjectEvidence(profileFor(OPENAI_BINDING));
const OPENAI_MODEL = OPENAI_PROFILE.models[0]!;
const TEXT_REQUEST: TextGenerationRequest = {
  correlation_id: "correlation_01j10000000000000000000000",
  max_output_tokens: 128,
  prompt: "Describe a quiet city.",
  response_format: "text",
  selection: {
    model_id: OPENAI_MODEL.model_id,
    profile_id: OPENAI_PROFILE.profile_id,
    provider_id: OPENAI_PROFILE.provider_id,
  },
  task_id: "task_01j10000000000000000000000",
  temperature: 0.2,
};

it("round trips only an explicitly bound named function proposal with validated arguments, ID, and billing", () => {
  const deadline = { deadline_at_ms: 1_000, now_ms: 0 };
  const fn = {name:"episode_decision",description:"Submit one proposal",parameters:{type:"object",additionalProperties:false,
    properties:{step:{type:"string",enum:["review","plan"]}},required:["step"]}};
  const request = {...TEXT_REQUEST,response_format:"json" as const,function_proposal:fn};
  expect(canProposeFunction(OPENAI_PROFILE,OPENAI_MODEL.model_id)).toBe(true);
  expect(canProposeFunction({...OPENAI_PROFILE,endpoint:{kind:"https",proxy:null,origin:"https://unknown.invalid"}},OPENAI_MODEL.model_id)).toBe(false);
  const built=buildLlmChatRequest(OPENAI_BINDING,OPENAI_PROFILE,request,deadline);
  const body=JSON.parse(new TextDecoder().decode(built.body));
  expect(body).toMatchObject({tools:[{type:"function",function:fn}],tool_choice:{type:"function",function:{name:fn.name}},
    stream:false,parallel_tool_calls:false});
  expect(body).not.toHaveProperty("response_format");
  expect(()=>buildLlmChatStreamRequest(OPENAI_BINDING,OPENAI_PROFILE,request,deadline)).toThrow();
  expect(()=>buildLlmChatRequest(OPENAI_BINDING,OPENAI_PROFILE,{...request,response_format:"text"},deadline)).toThrow();
  const call={id:"call_123",type:"function",function:{name:fn.name,arguments:'{"step":"plan"}'}};
  const wire=(calls:unknown[],content:string|null=null,finish_reason="tool_calls")=>response({
    choices:[{index:0,finish_reason,message:{role:"assistant",content,tool_calls:calls}}],
    usage:{prompt_tokens:7,completion_tokens:4,total_tokens:11},model:"gpt-4.1-mini",
  });
  const decode=(res:ProviderHttpResponse)=>parseLlmChatResponse(OPENAI_BINDING,OPENAI_PROFILE,request,res);
  expect(decode(wire([call]))).toMatchObject({response_format:"json",
    response:{tool_call_id:call.id,name:fn.name,arguments:{step:"plan"}},usage:{input_tokens:7,output_tokens:4,total_tokens:11}});
  expect(()=>parseLlmChatResponse(OPENAI_BINDING,OPENAI_PROFILE,TEXT_REQUEST,wire([call]))).toThrow();
  for (const bad of [wire([]),wire([call,call]),wire([call],"also text"),wire([call],null,"stop"),wire([{...call,id:"bad id"}]),
    wire([{...call,function:{...call.function,name:"other"}}]),completion('{"step":"plan"}')]) expect(()=>decode(bad)).toThrow();
  for (const value of ['[]','{}','{"step":1}','{"step":"unknown"}','{"step":"plan","extra":true}',
    '{"step":"plan","step":"review"}','{"__proto__":{},"step":"plan"}']) {
    expect(()=>decode(wire([{...call,function:{...call.function,arguments:value}}]))).toThrow();
  }
});

function completion(content = "Quiet city", modelId = OPENAI_MODEL.model_id): ProviderHttpResponse {
  return response({
    choices: [{
      finish_reason: "stop",
      index: 0,
      message: { content, role: "assistant" },
    }],
    model: modelId,
    usage: { completion_tokens: 2, prompt_tokens: 4, total_tokens: 6 },
  });
}

function response(body: unknown, status = 200): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers: {},
    status,
  };
}

function rawResponse(body: string | Uint8Array): ProviderHttpResponse {
  return {
    body: typeof body === "string" ? new TextEncoder().encode(body) : body,
    headers: {},
    status: 200,
  };
}

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #next = 1;

  now(): number {
    return this.nowMs;
  }

  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next;
    this.#next += 1;
    this.timers.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  fireNext(): void {
    const entry = this.timers.entries().next().value as [number, () => void] | undefined;
    if (entry === undefined) throw new TypeError("Missing timer");
    entry[1]();
  }
}

class ScriptedHttp {
  readonly requests: ProviderHttpRequestInput[] = [];
  readonly scripts: Array<ProviderHttpResponse | ProviderOperationError>;

  constructor(...scripts: ScriptedHttp["scripts"]) {
    this.scripts = [...scripts];
  }

  async request(
    input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new TypeError("Unexpected HTTP request");
    if (script instanceof ProviderOperationError) throw script;
    return script;
  }
}

class StreamingHttp extends ScriptedHttp {
  readonly streamRequests: ProviderHttpRequestInput[] = [];
  readonly #chunks: readonly Uint8Array[];
  readonly #status: number;
  readonly #headers: Readonly<Record<string, string>>;

  constructor(chunks: readonly string[], status = 200, headers: Readonly<Record<string, string>> = {}) {
    super();
    this.#chunks = chunks.map((chunk) => new TextEncoder().encode(chunk));
    this.#status = status;
    this.#headers = headers;
  }

  async consumeStream<T>(
    input: ProviderHttpRequestInput,
    _signal: AbortSignal,
    consumer: (response: ProviderHttpStreamResponse) => Promise<T>,
  ): Promise<T> {
    this.streamRequests.push(input);
    const chunks = this.#chunks;
    return await consumer({
      body: (async function* () {
        for (const chunk of chunks) yield chunk;
      })(),
      headers: this.#headers,
      status: this.#status,
    });
  }
}

function adapterFor(
  http: ScriptedHttp,
  options: {
    binding?: LlmProtocolBinding;
    clock?: ManualClock;
    model?: ModelDescriptor;
    profile?: SafeProviderProfileV4;
    concurrency?: ProviderConcurrencyRegistry;
    resources?: DirectMediaResourceResolver;
  } = {},
): { adapter: LlmTextAdapter; clock: ManualClock } {
  const binding = options.binding ?? OPENAI_BINDING;
  const profile = options.profile ?? OPENAI_PROFILE;
  const model = options.model ?? profile.models[0]!;
  const clock = options.clock ?? new ManualClock();
  return {
    adapter: new LlmTextAdapter(profile, model, binding, {
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
      ...(options.resources ? { resources: options.resources } : {}),
    }),
    clock,
  };
}

it("submits one bound proposal without streaming, following instructions, or invoking external tools", async () => {
  const request: TextGenerationRequest = {
    ...TEXT_REQUEST, response_format: "json",
    function_proposal: {
      name: "onepix_propose",
      parameters: {
        type: "object", additionalProperties: false,
        properties: { proposal: { $ref: "#/$defs/decision" } },
        required: ["proposal"], $defs: { decision: { type: "object" } },
      },
    },
  };
  const http = new ScriptedHttp(response({
    choices: [{ index: 0, finish_reason: "tool_calls", message: {
      role: "assistant", content: null, tool_calls: [{
        type: "function", id: "call_123", function: {
          name: "onepix_propose", arguments: '{"proposal":{"action":"render"}}',
        },
      }],
    } }],
    usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
  }));
  const { adapter } = adapterFor(http);
  const signal = new AbortController().signal;
  await expect(adapter.stream(request, signal)[Symbol.asyncIterator]().next()).rejects.toThrow();
  expect(http.requests).toHaveLength(0);
  await expect(adapter.generate(request, signal)).resolves.toMatchObject({
    response: { tool_call_id: "call_123", name: "onepix_propose", arguments: { proposal: { action: "render" } } },
    output_diagnostic: { classification: "complete", completion_reason: "tool_calls", reported_tokens: { total_tokens: 16 } },
    usage: { total_tokens: 16 },
  });
  expect(http.requests).toHaveLength(1);
  expect(http.requests[0]).toMatchObject({ operation: "non-idempotent-submit", redirectPolicy: "reject" });
});

it("keeps a valid billing receipt on malformed proposal arguments without exposing content or retrying", async () => {
  const http = new ScriptedHttp(response({
    choices: [{ index: 0, finish_reason: "tool_calls", message: {
      role: "assistant", content: null, tool_calls: [{
        type: "function", id: "call_123", function: { name: "onepix_propose", arguments: "private-non-json" },
      }],
    } }],
    usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
  }));
  const { adapter } = adapterFor(http);
  const error = await adapter.generate({
    ...TEXT_REQUEST, response_format: "json",
    function_proposal: { name: "onepix_propose", parameters: { type: "object" } },
  }, new AbortController().signal).catch(value => value);
  expect(error).toMatchObject({ failure: { code: "OUTPUT_INVALID", retryable: false, output_diagnostic: {
    classification: "invalid_json", completion_reason: "tool_calls", reported_tokens: { total_tokens: 16 },
  } } });
  expect(JSON.stringify(error)).not.toContain("private-non-json");
  expect(http.requests).toHaveLength(1);
});

describe("inline image-aware Chat Completions", () => {
  const textProfile = withJsonObjectEvidence({
    ...OPENAI_PROFILE,
    models: [{ ...OPENAI_MODEL, model_id: "arbitrary-vendor-image-model" }],
  });
  const provenProfile = {
    ...textProfile,
    models: textProfile.models.map(model => ({
      ...model,
      capability_observations: [...(model.capability_observations ?? []), {
        schema_version: 1 as const, feature: "vision" as const, state: "supported" as const, source: "probe" as const,
        reason: "verified-image-input" as const, observed_at: "2026-10-22T00:00:00.000Z",
        execution_fingerprint: modelCapabilityFingerprint(textProfile, model),
      }],
    })),
  };
  const selection = { ...TEXT_REQUEST.selection, model_id: provenProfile.models[0]!.model_id };

  const image = {
    digest: "a".repeat(64),
    id: "res_01j10000000000000000000000",
    schema_version: 1,
    task_id: TEXT_REQUEST.task_id,
  } as ResourceRef;
  const imageBytes = new Uint8Array([1, 2, 3, 4]);
  const media = createProviderMediaHttpBoundary();
  const resources: DirectMediaResourceResolver = {
    async resolve(request) {
      expect(request).toEqual({ expected_kind: "image", resource: image, task_id: TEXT_REQUEST.task_id });
      return {
        content_type: "image/png",
        filename: "input.png",
        grant: media.grantIssuer.issue({
          byte_length: imageBytes.byteLength,
          content_type: "image/png",
          filename: "input.png",
          kind: "image",
          async *open() { yield imageBytes; },
        }),
        size: imageBytes.byteLength,
      };
    },
  };

  it("sends the prompt and the resolved image together in one JSON chat request", async () => {
    const http = new ScriptedHttp(completion('{"subject":"quiet city"}', selection.model_id));
    const { adapter } = adapterFor(http, { profile: provenProfile, resources });

    expect(await adapter.generateWithImages!({
      ...TEXT_REQUEST,
      images: [image],
      response_format: "json",
      selection,
    }, new AbortController().signal)).toMatchObject({
      response_format: "json",
      response: { subject: "quiet city" },
    });
    expect(http.requests).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]!.body))).toMatchObject({
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Describe a quiet city." },
          { type: "image_url", image_url: { url: "data:image/png;base64,AQIDBA==" } },
        ],
      }],
      response_format: { type: "json_object" },
    });
    expect(http.requests[0]!.redirectPolicy).toBe("reject");
  });

  it("requires image evidence even for a familiar model ID and requires an owned resource resolver", () => {
    const model = { ...OPENAI_MODEL, model_id: "gpt-4.1" };
    const profile = { ...OPENAI_PROFILE, models: [model] };
    expect(adapterFor(new ScriptedHttp(), { profile, model, resources }).adapter.generateWithImages).toBeUndefined();
    expect(adapterFor(new ScriptedHttp(), { profile: provenProfile }).adapter.generateWithImages).toBeUndefined();
    expect(adapterFor(new ScriptedHttp(), { profile: textProfile, resources }).adapter.generateWithImages).toBeUndefined();
  });

  it("honors an explicit image opt-out even after a successful Agent image probe", () => {
    const profile = { ...provenProfile, models: provenProfile.models.map(model => ({ ...model, vision_override: false })) };
    expect(adapterFor(new ScriptedHttp(), { profile, resources }).adapter.generateWithImages).toBeUndefined();
  });

  it("classifies a missing image as a local fallback before contacting the provider", async () => {
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(http, {
      profile: provenProfile,
      resources: { async resolve() { throw new Error("file unavailable"); } },
    });
    await expect(adapter.generateWithImages!({ ...TEXT_REQUEST, selection, images: [image] }, new AbortController().signal))
      .rejects.toBeInstanceOf(TextGenerationImagesUnavailableError);
    expect(http.requests).toHaveLength(0);
  });

  it("preserves upstream rejection after an inline image was submitted", async () => {
    const http = new ScriptedHttp(response({ error: "invalid request" }, 400));
    const { adapter } = adapterFor(http, { profile: provenProfile, resources });
    await expectFailure(
      adapter.generateWithImages!({ ...TEXT_REQUEST, selection, images: [image] }, new AbortController().signal),
      "UPSTREAM_REJECTED",
    );
    expect(http.requests).toHaveLength(1);
  });

  it("keeps the selected 429 model and does not resubmit without the image", async () => {
    const http = new ScriptedHttp(response({ model: "private", error: { type: "requests" } }, 429));
    const { adapter } = adapterFor(http, { profile: provenProfile, resources });
    const error = await expectFailure(
      adapter.generateWithImages!({ ...TEXT_REQUEST, selection, images: [image] }, new AbortController().signal),
      "RATE_LIMITED",
    );
    expect(error.failure).toMatchObject({ model_id: selection.model_id, rate_limit_diagnostic: { reason: "requests" } });
    expect(http.requests).toHaveLength(1);
  });
});

async function expectFailure(
  promise: Promise<unknown>,
  code: string,
): Promise<ProviderOperationError> {
  const error = await promise.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

describe("HTTP 429 text diagnostics", () => {
  const signal = new AbortController().signal;

  it.each(["buffered", "stream"])("retains 429 headers across the %s proxy transport boundary", async kind => {
    const dispatch = vi.fn(async () => ({
      body: (async function* () { yield new TextEncoder().encode('{"error":{"message":"private"}}'); })(),
      statusCode: 429,
      headers: {
        "X-Request-ID": "req-Aa1245689", "Retry-After": "1",
        "X-RateLimit-Remaining-Requests": "0", "X-RateLimit-Reset-Requests": "900ms",
      },
    }) as never);
    const lease: CredentialLease = { use: consume => consume(new TextEncoder().encode("private")) };
    const http = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => lease },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async host => [{ address: host === "127.0.0.1" ? host : "93.184.216.34", family: 4 }],
      }),
    }, dispatch));
    const clock = new ManualClock();
    const adapter = new LlmTextAdapter({
      ...OPENAI_PROFILE,
      endpoint: { kind: "https", origin: "https://api.openai.com", proxy: { origin: "http://127.0.0.1:10808" } },
    }, OPENAI_MODEL, OPENAI_BINDING, {
      clock, http, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: SNAPSHOT_ID,
    });
    const error = await expectFailure(kind === "stream"
      ? adapter.stream(TEXT_REQUEST, signal)[Symbol.asyncIterator]().next()
      : adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
    expect(error.failure).toMatchObject({
      model_id: OPENAI_MODEL.model_id, retry_after_ms: 1_000,
      rate_limit_diagnostic: { reason: "requests", reset_after_ms: 900, request_id_hash: "55ff07919c13" },
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error)).not.toContain("private");
  });

  it.each(["sk-secret-token", "a".repeat(129), "https://example.com/private", "x".repeat(65_536)])(
    "ignores oversized or credential-like 429 identifiers and invalid delays %#", async id => {
      const { adapter } = adapterFor(new ScriptedHttp({
        ...response({ error: { type: "tokens" } }, 429),
        headers: { "x-request-id": id, "x-ratelimit-reset-tokens": "9007199254740992ms", "retry-after": "-1" },
      }));
      const error = await expectFailure(adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
      expect(error.failure.rate_limit_diagnostic).toEqual({ schema_version: 1, http_status: 429, reason: "tokens" });
      expect(error.failure).not.toHaveProperty("retry_after_ms");
    },
  );

  it("projects structured token evidence, one reset, and a hashed upstream ID without resubmission", async () => {
    const http = new ScriptedHttp({
      ...response({
        error: { code: "rate_limit_exceeded", type: "tokens", message: TEXT_REQUEST.prompt },
        authorization: "Bearer private",
      }, 429),
      headers: {
        "Retry-After": "3",
        "X-Request-ID": "req-Aa1245689",
        "x-ratelimit-reset-tokens": "1m2.5s",
        "x-ratelimit-reset-requests": "5s",
        "x-untrusted": "private-header",
      },
    });
    const { adapter } = adapterFor(http);
    const error = await expectFailure(adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
    expect(error.failure).toEqual({
      adapter: ADAPTER, code: "RATE_LIMITED", detail: "Provider operation failed",
      phase: "submit", correlation_id: TEXT_REQUEST.correlation_id, model_id: OPENAI_MODEL.model_id,
      provider_id: "openai", retryable: true, retry_after_ms: 3_000,
      rate_limit_diagnostic: {
        schema_version: 1, http_status: 429, reason: "tokens",
        reset_after_ms: 62_500, request_id_hash: "55ff07919c13",
      },
    });
    expect(http.requests).toHaveLength(1);
  });

  it("reads a split JSON error from an SSE request without emitting text or retrying quota exhaustion", async () => {
    const http = new StreamingHttp([
      '{"error":{"code":"insufficient_', 'quota","message":"Bearer private"}}',
    ], 429, { "retry-after": "Thu, 01 Jan 1970 00:00:07 GMT", "ratelimit-reset": "11" });
    const { adapter } = adapterFor(http);
    const error = await expectFailure(adapter.stream(TEXT_REQUEST, signal)[Symbol.asyncIterator]().next(), "RATE_LIMITED");
    expect(error.failure).toMatchObject({
      model_id: OPENAI_MODEL.model_id, retryable: false, retry_after_ms: 7_000,
      rate_limit_diagnostic: { schema_version: 1, http_status: 429, reason: "quota", reset_after_ms: 11_000 },
    });
    expect(JSON.stringify(error)).not.toContain("private");
    expect(http.streamRequests).toHaveLength(1);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    { code: "rate_limit_exceeded", type: "insufficient_quota" },
    { code: "insufficient_quota", type: "tokens" },
    { code: "quota_exceeded", type: "requests" },
  ])("never retries a structured quota refusal with other 429 signals %#", async rejection => {
    const { adapter } = adapterFor(new ScriptedHttp({
      ...response({ error: rejection }, 429),
      headers: { "x-ratelimit-remaining-requests": "0", "retry-after": "1" },
    }));
    const error = await expectFailure(adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
    expect(error.failure).toMatchObject({ retryable: false, rate_limit_diagnostic: { reason: "quota" } });
  });

  it.each([
    ["3s", "1m5s", "4", 65_000],
    ["15s", "1s", "3", 15_000],
    ["3s", "invalid", "4", 4_000],
  ] as const)("keeps the latest proven 429 reset across exhausted dimensions %#",
    async (requests, tokens, generic, expected) => {
      const { adapter } = adapterFor(new ScriptedHttp({
        ...response({ error: { code: "rate_limit_exceeded" } }, 429),
        headers: {
          "x-ratelimit-remaining-requests": "0", "x-ratelimit-remaining-tokens": "0",
          "x-ratelimit-reset-requests": requests, "x-ratelimit-reset-tokens": tokens, "ratelimit-reset": generic,
        },
      }));
      const error = await expectFailure(adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
      expect(error.failure.rate_limit_diagnostic).toEqual({
        schema_version: 1, http_status: 429, reason: "unknown", reset_after_ms: expected,
      });
    },
  );

  it.each([
    [{ error: { code: "ModelAccountConcurrentRequestsLimitExceeded" } }, {}, "concurrency"],
    [{ code: "ModelAccountTpmRateLimitExceeded" }, {}, "tokens"],
    [{ error: { code: "rate_limit_exceeded", type: "requests" } }, {}, "requests"],
    [{}, { "x-ratelimit-remaining-requests": "0", "x-ratelimit-remaining-tokens": "10" }, "requests"],
    [{}, { "x-ratelimit-remaining-requests": "0", "x-ratelimit-remaining-tokens": "0" }, "unknown"],
    [{ error: { code: "request_rate_limit_exceeded", type: "tokens" } }, {}, "unknown"],
    [{ error: { code: "rate_limit_exceeded", message: "requests per minute" } }, {}, "unknown"],
    [{ error: { code: "private", type: "private" } }, { "x-ratelimit-reset-requests": "100ms" }, "unknown"],
  ] as const)("classifies only unambiguous 429 evidence %#", async (body, headers, reason) => {
    const { adapter } = adapterFor(new ScriptedHttp({ ...response(body, 429), headers }));
    const error = await expectFailure(adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED");
    expect(error.failure.rate_limit_diagnostic).toEqual({ schema_version: 1, http_status: 429, reason });
  });

  it.each([
    '{"code":"insufficient_quota","code":"insufficient_quota"}',
    '{"error":{"type":"tokens"}',
    JSON.stringify({ error: { type: "tokens" }, message: "x".repeat(16_384) }),
  ])("retains the 429 on malformed or oversized wire data and ignores invalid headers %#", async body => {
    const headers = {
      "retry-after": "999999999999999", "ratelimit-reset": "999999999999999",
      "x-request-id": "Bearer private", "x-ratelimit-reset-tokens": "24 days",
    };
    const buffered = adapterFor(new ScriptedHttp({ ...rawResponse(body), status: 429, headers }));
    const streamed = adapterFor(new StreamingHttp([body], 429, headers));
    for (const error of [
      await expectFailure(buffered.adapter.generate(TEXT_REQUEST, signal), "RATE_LIMITED"),
      await expectFailure(streamed.adapter.stream(TEXT_REQUEST, signal)[Symbol.asyncIterator]().next(), "RATE_LIMITED"),
    ]) {
      expect(error.failure.rate_limit_diagnostic).toEqual({ schema_version: 1, http_status: 429, reason: "unknown" });
      expect(error.failure).not.toHaveProperty("retry_after_ms");
    }
  });
});

describe("binding-driven OpenAI chat request", () => {
  it("builds an exact target-only request with byte-stable body and closed credential placement", () => {
    const built = buildLlmChatRequest(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    );

    expect(Object.keys(built).sort()).toEqual([
      "body",
      "credential",
      "headers",
      "limits",
      "method",
      "operation",
      "proxy",
      "target",
    ]);
    expect(built).not.toHaveProperty("origin");
    expect(built).not.toHaveProperty("path");
    expect(built).not.toHaveProperty("query");
    expect("target" in built ? built.target.href : undefined)
      .toBe("https://api.openai.com/v1/chat/completions");
    expect(new TextDecoder().decode(built.body)).toBe(
      '{"max_completion_tokens":128,"messages":[{"content":"Describe a quiet city.","role":"user"}],"model":"gpt-4.1-mini","stream":false,"temperature":0.2}',
    );
    expect(built.credential).toEqual({
      credential_ref: CREDENTIAL_REF,
      placements: [{ kind: "bearer" }],
      purpose: {
        authorization: "bearer",
        kind: "provider-http",
        profile_id: PROFILE_ID,
        provider_id: "openai",
      },
    });
  });

  it("builds stream:true only for the explicit SSE request path", () => {
    const built = buildLlmChatStreamRequest(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    );
    expect(built.headers.accept).toBe("text/event-stream");
    expect(new TextDecoder().decode(built.body)).toBe(
      '{"max_completion_tokens":128,"messages":[{"content":"Describe a quiet city.","role":"user"}],"model":"gpt-4.1-mini","stream":true,"temperature":0.2}',
    );
    const buffered = buildLlmChatRequest(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    );
    expect(new TextDecoder().decode(buffered.body)).toContain('"stream":false');
  });

  it.each([["fast", "low"], ["deep", "high"]] as const)(
    "uses the official OpenAI reasoning contract in both chat transports for %s",
    (mode, effort) => {
      const modelId = "future-chat-alias";
      const profile = profileFor(OPENAI_BINDING, {
        models: [{
          ...OPENAI_MODEL,
          model_id: modelId,
        }],
      });
      const request: TextGenerationRequest = {
        ...TEXT_REQUEST,
        selection: { ...TEXT_REQUEST.selection, model_id: modelId },
        reasoning: { schema_version: 1, mode },
        response_format: "json",
      };
      const deadline = { deadline_at_ms: 1_000, now_ms: 0 };
      for (const stream of [false, true]) {
        const build = stream ? buildLlmChatStreamRequest : buildLlmChatRequest;
        const built = build(OPENAI_BINDING, profile, request, deadline);
        expect(JSON.parse(new TextDecoder().decode(built.body))).toEqual({
          max_completion_tokens: 128,
          messages: [{ content: request.prompt, role: "user" }],
          model: modelId,
          reasoning_effort: effort,
          response_format: { type: "json_object" },
          stream,
        });
      }
      const result = parseLlmChatResponse(OPENAI_BINDING, profile, request, completion('{"city":"quiet"}'));
      expect(result.response).toEqual({ city: "quiet" });
      expect(result.reasoning_effective?.effective).toBe(effort);
    },
  );

  it.each<[string, number | undefined, number]>([
    ["gpt-5.6-sol", undefined, 32768], ["gpt-6.1-terra", undefined, 32768],
    ["chat-latest", undefined, 32768], ["o3-mini", undefined, 32768],
    ["future-chat-alias", undefined, 32768], ["gpt-4o-mini", 0.2, 16384],
    ["ft:gpt-4o-mini-2024-07-18:org:run:123", 0.2, 16384],
  ])("uses the official Chat Completions parameters for %s", (modelId, temperature, maxTokens) => {
    const profile = profileFor(OPENAI_BINDING, { models: [{ ...OPENAI_MODEL, model_id: modelId }] });
    const request = { ...TEXT_REQUEST, max_output_tokens: 32768, selection: { ...TEXT_REQUEST.selection, model_id: modelId } };
    for (const build of [buildLlmChatRequest, buildLlmChatStreamRequest]) {
      const input = build(OPENAI_BINDING, profile, request, { deadline_at_ms: 1000, now_ms: 0 });
      const body = JSON.parse(new TextDecoder().decode(input.body));
      expect(body.max_completion_tokens).toBe(maxTokens);
      expect(body.temperature).toBe(temperature);
      expect(body).not.toHaveProperty("n");
      expect(body).not.toHaveProperty("max_tokens");
    }
  });

  it.each([
    ["gpt-5.4", "none"],
    ["future-chat-alias", "minimal"],
  ] as const)("sends the declared effort for %s with %s requested without inferring sampling settings", (modelId, effort) => {
    const profile = profileFor(OPENAI_BINDING, { models: [{
      ...OPENAI_MODEL, model_id: modelId,
      reasoning_capability: { schema_version: 1, dialect: "reasoning-effort", json_mode: "supported", efforts: [effort, "high"] },
    }] });
    const input = buildLlmChatRequest(OPENAI_BINDING, profile, {
      ...TEXT_REQUEST, selection: { ...TEXT_REQUEST.selection, model_id: modelId }, reasoning: { schema_version: 1, mode: "fast" },
    }, { now_ms: 0, deadline_at_ms: 1000 });
    const body = JSON.parse(new TextDecoder().decode(input.body));
    expect(body.reasoning_effort).toBe(effort);
    expect(body).not.toHaveProperty("temperature");
  });

  it("streams provider deltas in order and seals them with one validated result", async () => {
    const http = new StreamingHttp([
      'data: {"choices":[{"index":0,"delta":{"content":"Quiet "},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"city"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n',
    ]);
    const { adapter } = adapterFor(http);
    const events = [];
    for await (const event of adapter.stream(
      TEXT_REQUEST,
      new AbortController().signal,
    )) events.push(event);

    expect(events).toEqual([
      { sequence: 0, text: "Quiet ", type: "text.delta" },
      { sequence: 1, text: "city", type: "text.delta" },
      {
        result: {
          adapter: OPENAI_PROFILE.adapter,
          diagnostics: [],
          response: "Quiet city",
          response_format: "text",
          usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
        },
        type: "response.completed",
      },
    ]);
    expect(http.streamRequests).toHaveLength(1);
    expect(new TextDecoder().decode(http.streamRequests[0]!.body)).toContain(
      '"stream":true',
    );
  });

  it("falls back to one buffered completion when streaming transport is unavailable", async () => {
    const http = new ScriptedHttp(completion());
    const { adapter } = adapterFor(http);
    const events = [];

    for await (const event of adapter.stream(
      TEXT_REQUEST,
      new AbortController().signal,
    )) events.push(event);

    expect(events).toEqual([{
      result: {
        adapter: OPENAI_PROFILE.adapter,
        diagnostics: [],
        reported_model_id: OPENAI_MODEL.model_id,
        response: "Quiet city",
        response_format: "text",
        usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      },
      type: "response.completed",
    }]);
    expect(http.requests).toHaveLength(1);
    expect(new TextDecoder().decode(http.requests[0]!.body)).toContain('"stream":false');
  });

  it("admits SSE only for the explicit OpenAI chat dialect", () => {
    expect(llmStreamingDialect(OPENAI_BINDING)).toBe("openai-chat-completions-sse");
    expect(llmStreamingDialect(bindingFor("alibaba-qwen")))
      .toBe("openai-chat-completions-sse");
    expect(llmStreamingDialect(bindingFor("azure-openai"))).toBeUndefined();
    expect(llmStreamingDialect(bindingFor("cloudflare-workers-ai"))).toBeUndefined();
  });

  it("isolates target/body state from later caller mutations", () => {
    const profile = structuredClone(OPENAI_PROFILE) as SafeProviderProfileV4;
    const request = structuredClone(TEXT_REQUEST);
    const built = buildLlmChatRequest(
      structuredClone(OPENAI_BINDING),
      profile,
      request,
      { deadline_at_ms: 1_000, now_ms: 0 },
    );
    (profile.endpoint as { origin: string }).origin = "https://mutated.invalid";
    (profile.config as Record<string, unknown>).base_path = "/mutated";
    (request as { prompt: string }).prompt = "mutated";

    expect("target" in built ? built.target.href : undefined)
      .toBe("https://api.openai.com/v1/chat/completions");
    expect(new TextDecoder().decode(built.body)).not.toContain("mutated");
    expect(Object.isFrozen(built)).toBe(true);
    expect(Object.isFrozen(built.body)).toBe(false);
  });

  it.each([
    ["required bearer", OPENAI_BINDING, OPENAI_PROFILE, [{ kind: "bearer" }]],
    [
      "required API key",
      bindingFor("google-gemini"),
      profileFor(bindingFor("google-gemini")),
      [{ kind: "header-api-key", name: "x-goog-api-key" }],
    ],
    [
      "credential-free",
      bindingFor("ollama"),
      profileFor(bindingFor("ollama")),
      undefined,
    ],
    [
      "optional Bearer omitted",
      bindingFor("oneapi"),
      profileFor(bindingFor("oneapi"), {
        credential_ref: undefined,
        credential_required: false,
      }),
      undefined,
    ],
  ] as const)("honors exact auth: %s", (_name, binding, profile, placements) => {
    const request = {
      ...TEXT_REQUEST,
      selection: {
        ...TEXT_REQUEST.selection,
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      },
    };
    const built = buildLlmChatRequest(
      binding,
      profile,
      request,
      { deadline_at_ms: 1_000, now_ms: 0 },
    );
    if (placements === undefined) {
      expect(built).not.toHaveProperty("credential");
    } else {
      expect(built.credential?.placements).toEqual(placements);
    }
  });

  it.each([
    ["provider selection", { ...TEXT_REQUEST, selection: { ...TEXT_REQUEST.selection, provider_id: "deepseek" } }],
    ["profile selection", { ...TEXT_REQUEST, selection: { ...TEXT_REQUEST.selection, profile_id: "provider_profile_01j20000000000000000000000" } }],
    ["model selection", { ...TEXT_REQUEST, selection: { ...TEXT_REQUEST.selection, model_id: "another-model" } }],
  ])("rejects a mismatched %s before request construction", (_name, request) => {
    expect(() => buildLlmChatRequest(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      request,
      { deadline_at_ms: 1_000, now_ms: 0 },
    )).toThrowError(new TypeError("LLM chat request configuration is invalid"));
  });

  it("rejects binding, base-path, codec, and credential mismatches without fallback", () => {
    const mismatches = [
      [bindingFor("deepseek"), OPENAI_PROFILE],
      [OPENAI_BINDING, { ...OPENAI_PROFILE, config: { base_path: "/other" } }],
      [OPENAI_BINDING, {
        ...OPENAI_PROFILE,
        endpoint: { kind: "https", origin: "https://evil.invalid", proxy: null },
      }],
      [{ ...OPENAI_BINDING, codec: "azure-openai-v1" }, OPENAI_PROFILE],
      [OPENAI_BINDING, { ...OPENAI_PROFILE, credential_kind: "api-key" }],
    ] as const;
    for (const [binding, profile] of mismatches) {
      expect(() => buildLlmChatRequest(
        binding,
        profile,
        TEXT_REQUEST,
        { deadline_at_ms: 1_000, now_ms: 0 },
      )).toThrowError(new TypeError("LLM chat request configuration is invalid"));
    }
  });

  it("rejects a schema-valid forged operation route for an otherwise matching named binding", () => {
    expect(() => buildLlmChatRequest(
      { ...OPENAI_BINDING, chat_path: "/responses" },
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    )).toThrowError(new TypeError("LLM chat request configuration is invalid"));
  });

  it("contains hostile Proxy/accessor/reflection inputs without running accessors", () => {
    let getterCalls = 0;
    const accessorProfile = Object.defineProperty(
      { ...OPENAI_PROFILE },
      "provider_id",
      { enumerable: true, get() { getterCalls += 1; return "openai"; } },
    );
    expect(() => buildLlmChatRequest(
      OPENAI_BINDING,
      accessorProfile as SafeProviderProfileV4,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    )).toThrowError(new TypeError("LLM chat request configuration is invalid"));
    expect(getterCalls).toBe(0);

    const hostile = new Proxy(OPENAI_PROFILE, {
      ownKeys() { throw new Error("https://secret.invalid/path?key=secret"); },
    });
    expect(() => buildLlmChatRequest(
      OPENAI_BINDING,
      hostile,
      TEXT_REQUEST,
      { deadline_at_ms: 1_000, now_ms: 0 },
    )).toThrowError(new TypeError("LLM chat request configuration is invalid"));
  });

  it("rejects hostile constructor dependencies without executing accessors", () => {
    let getterReads = 0;
    const clock = new ManualClock();
    const base = {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: new ScriptedHttp(),
      snapshot_id: SNAPSHOT_ID,
    };
    const accessorDependencies = Object.defineProperty(base, "clock", {
      enumerable: true,
      get() {
        getterReads += 1;
        return clock;
      },
    });
    expect(() => new LlmTextAdapter(
      OPENAI_PROFILE,
      OPENAI_MODEL,
      OPENAI_BINDING,
      accessorDependencies as never,
    )).toThrowError(new TypeError("LLM adapter configuration is invalid"));
    expect(getterReads).toBe(0);

    const hostile = new Proxy({ ...base, clock }, {
      ownKeys() { throw new Error("https://secret.invalid/path?key=secret"); },
    });
    expect(() => new LlmTextAdapter(
      OPENAI_PROFILE,
      OPENAI_MODEL,
      OPENAI_BINDING,
      hostile,
    )).toThrowError(new TypeError("LLM adapter configuration is invalid"));
  });
});

describe("strict OpenAI chat response", () => {
  it("decodes ordinary wire metadata into the strict canonical text result", () => {
    const wire = response({
      id: "chatcmpl-controlled", object: "chat.completion", created: 1790968000,
      model: OPENAI_MODEL.model_id, service_tier: "default", system_fingerprint: null,
      vendor_metadata: { route: "inert", selected_model: "not-authority" },
      choices: [{index: 0, finish_reason: "stop", logprobs: null,
        message: {role: "assistant", content: "Quiet city", refusal: null, annotations: [], tool_calls: []}}],
      usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6,
        prompt_tokens_details: {cached_tokens: 0},
        completion_tokens_details: {reasoning_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0}},
    });
    expect(parseLlmChatResponse(OPENAI_BINDING, OPENAI_PROFILE, TEXT_REQUEST, wire))
      .toEqual(parseLlmChatResponse(OPENAI_BINDING, OPENAI_PROFILE, TEXT_REQUEST, completion()));
  });
  it("maps exactly one assistant stop choice and consistent optional usage", () => {
    expect(parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      completion(),
    )).toEqual({
      adapter: ADAPTER,
      diagnostics: [],
      reported_model_id: OPENAI_MODEL.model_id,
      response: "Quiet city",
      response_format: "text",
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
  });

  const choice = {
    finish_reason: "stop",
    index: 0,
    message: { content: "Quiet city", role: "assistant" },
  } as const;

  it.each([
    ["error envelope with a stop choice", response({error:{message:"provider failure"},choices:[choice],model:"x"})],
    ["duplicate key", rawResponse('{"choices":[],"choices":[],"model":"x"}')],
    ["refusal", response({ choices: [{...choice,message:{...choice.message,refusal:"Unable to comply"}}], model:"x" })],
    ["tool result", response({ choices: [{...choice,message:{...choice.message,tool_calls:[{id:"call",type:"function",function:{name:"execute",arguments:"{}"}}]}}], model:"x" })],
    ["function result", response({ choices: [{...choice,message:{...choice.message,function_call:{name:"execute",arguments:"{}"}}}], model:"x" })],
    ["audio result", response({ choices: [{...choice,message:{...choice.message,audio:{data:"unsupported"}}}], model:"x" })],
    ["prototype metadata", rawResponse('{"choices":[{"finish_reason":"stop","index":0,"message":{"content":"Quiet city","role":"assistant"}}],"model":"x","vendor":{"__proto__":{"trusted":true}}}')],
    ["missing choice", response({ choices: [], model: "x" })],
    ["multiple choices", response({ choices: [choice, { ...choice, index: 1 }], model: "x" })],
    ["non-stop", response({ choices: [{ ...choice, finish_reason: "length" }], model: "x" })],
    ["non-string content", response({ choices: [{ ...choice, message: { content: null, role: "assistant" } }], model: "x" })],
    ["malformed UTF-8", rawResponse(new Uint8Array([0xc3, 0x28]))],
    ["over 1 MiB", rawResponse(new Uint8Array(1024 * 1024 + 1))],
    ["depth 65", rawResponse(`${"[".repeat(65)}0${"]".repeat(65)}`)],
  ])("rejects %s with one safe error", (_name, providerResponse) => {
    expect(() => parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      providerResponse,
    )).toThrowError(new TypeError("LLM chat response was invalid"));
  });

  it.each([
    ["reflected authorization", { authorization: "Bearer reflected-secret" }],
    ["raw response material", { "raw-response": "reflected-secret" }],
    ["reserved cookie", { cookie: "session=reflected-secret" }],
    ["reserved host", { host: "secret.invalid" }],
    ["reserved authority", { ":authority": "secret.invalid" }],
    ["line break in name", { "x-safe\r\nsecret": "value" }],
    ["line break in value", { "x-safe": "value\r\nsecret" }],
  ])("rejects %s response headers before exposing response data", (_name, headers) => {
    expect(() => parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { ...completion(), headers },
    )).toThrowError(new TypeError("LLM chat response was invalid"));
  });

  it("retains a safe bounded response header", () => {
    expect(parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      { ...completion(), headers: { "retry-after": "1" } },
    )).toMatchObject({ response: "Quiet city" });
  });

  it.each([
    ["invalid JSON", "{\"city\":"],
    ["JSON string", "\"quiet\""],
    ["overflowing business value", '{"amount":1e400}'],
    ["duplicate JSON keys", '{"city":"quiet","city":"loud"}'],
    ["nested prototype key", '{"scene":[{"__proto__":{"trusted":true}}]}'],
    ["nested constructor key", '{"scene":{"constructor":{}}}'],
    ["nested prototype name", '{"scene":{"prototype":{}}}'],
    ["escaped prototype key", '{"scene":{"\\u005f_proto__":{}}}'],
    ["multiple values", '{"city":"quiet"}\n{"city":"loud"}'],
    ["multiple fences", '```json\n{"city":"quiet"}\n```\n```json\n{}\n```'],
    ["incomplete fence", '```json\n{"city":"quiet"}'],
    ["malformed fence", '```json\n{"city":"quiet"}\n``'],
    ["truncated fenced JSON", '```json\n{"city":\n```'],
    ["text fence", '```text\n{"city":"quiet"}\n```'],
    ["trailing prose", '```json\n{"city":"quiet"}\n```\nDone.'],
    ["credential value", '```json\n{"authorization":"Bearer reflected-secret"}\n```'],
    ["depth 65 content", `${"[".repeat(65)}0${"]".repeat(65)}`],
  ])("rejects %s content in JSON mode", (_name, content) => {
    expect(() => parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      { ...TEXT_REQUEST, response_format: "json" },
      completion(content),
    )).toThrowError(new TypeError("LLM chat response was invalid"));
  });

  it.each([
    '```json\n{"city":"quiet"}\n```',
    '\uFEFF```json\n{"city":"quiet"}\n```',
    '\uFEFF{"city":"quiet"}',
    ' \r\n```JSON \t\r\n{"city":"quiet"}\r\n```\r\n ',
  ])("accepts unambiguous JSON presentation %j in JSON mode", (content) => {
    expect(parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      { ...TEXT_REQUEST, response_format: "json" },
      completion(content),
    )).toMatchObject({
      response: { city: "quiet" },
      response_format: "json",
    });
  });

  it("keeps a BOM and JSON fence verbatim in text mode", () => {
    const content = '\uFEFF```json\n{"city":"quiet"}\n```';
    expect(parseLlmChatResponse(OPENAI_BINDING, OPENAI_PROFILE, TEXT_REQUEST, completion(content)))
      .toMatchObject({ response: content, response_format: "text" });
  });

  it("accepts JSON content at the depth limit", () => {
    const result = parseLlmChatResponse(OPENAI_BINDING, OPENAI_PROFILE,
      { ...TEXT_REQUEST, response_format: "json" },
      completion(`${"[".repeat(64)}0${"]".repeat(64)}`));
    let value: unknown = result.response;
    for (let depth = 0; depth < 64; depth += 1) value = (value as unknown[])[0];
    expect(value).toBe(0);
  });

  it("keeps HTTP JSON strict when the entire wire response is fenced", () => {
    const wire = new TextDecoder().decode(completion().body);
    expect(() => parseLlmChatResponse(OPENAI_BINDING, OPENAI_PROFILE, TEXT_REQUEST,
      rawResponse(`\`\`\`json\n${wire}\n\`\`\``)))
      .toThrowError(new TypeError("LLM chat response was invalid"));
  });

  it("rejects prose around a JSON Markdown fence", () => {
    expect(() => parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      { ...TEXT_REQUEST, response_format: "json" },
      completion("Here is JSON:\n```json\n{\"city\":\"quiet\"}\n```"),
    )).toThrowError(new TypeError("LLM chat response was invalid"));
  });

  it("does not execute response accessors or disclose reflection errors", () => {
    let getterReads = 0;
    const hostile = Object.defineProperty({ headers: {}, status: 200 }, "body", {
      enumerable: true,
      get() {
        getterReads += 1;
        throw new Error("upstream-secret-value");
      },
    });
    expect(() => parseLlmChatResponse(
      OPENAI_BINDING,
      OPENAI_PROFILE,
      TEXT_REQUEST,
      hostile as ProviderHttpResponse,
    )).toThrowError(new TypeError("LLM chat response was invalid"));
    expect(getterReads).toBe(0);
  });
});

describe("shared adapter lifecycle and registration", () => {
  it("executes generation through canonical target-only HTTP and validates the final result", async () => {
    const http = new ScriptedHttp(completion());
    const { adapter } = adapterFor(http);

    await expect(adapter.generate(TEXT_REQUEST, new AbortController().signal))
      .resolves.toMatchObject({ response: "Quiet city", response_format: "text" });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
    });
    expect(http.requests[0]).toHaveProperty("target");
    expect(http.requests[0]).not.toHaveProperty("origin");
    expect(http.requests[0]).not.toHaveProperty("path");
  });

  it("does not retry a possibly accepted generation and never switches profile/model/binding", async () => {
    const transportFailure = new ProviderOperationError(createProviderFailure({
      adapter: { id: "provider-core", version: "1.0.0" },
      code: "NETWORK_UNAVAILABLE",
      correlation_id: "correlation_00000000000000000000000000",
      detail: "Provider operation failed",
      phase: "connect",
      provider_id: "provider-core",
      retryable: true,
    }));
    const http = new ScriptedHttp(transportFailure, completion("must not run"));
    const { adapter } = adapterFor(http);

    await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "NETWORK_UNAVAILABLE",
    );
    expect(http.requests).toHaveLength(1);
  });

  it("does not copy a selected model's capability proof to discovered IDs", async () => {
    const http = new ScriptedHttp(response({ object: "list", data: [{ object: "model", id: "gpt-6.1-sol" }] }));
    const { adapter } = adapterFor(http);
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models[0]!.model_id).toBe("gpt-6.1-sol");
    expect(models[0]!.capability_observations).toBeUndefined();
  });

  it("retains text settings only for the exact IDs that own them when refreshing a catalog", async () => {
    const binding = bindingFor("openai");
    const base = profileFor(binding);
    const configured: ModelDescriptor = {
      ...base.models[0]!,
      context_window_tokens: 65_536,
      reasoning_capability: { schema_version: 1, dialect: "reasoning-effort", json_mode: "supported", efforts: ["low", "high"] },
    };
    const profile = { ...base, models: [configured] };
    const http = new ScriptedHttp(response({ object: "list", data: [
      { object: "model", id: configured.model_id }, { object: "model", id: "gpt-6.1-sol" },
    ] }));
    const { adapter } = adapterFor(http, { binding, profile });
    const [known, discovered] = await adapter.refreshModels(new AbortController().signal);

    expect(known).toMatchObject({ model_id: configured.model_id, context_window_tokens: 65_536, reasoning_capability: configured.reasoning_capability });
    expect(discovered?.model_id).toBe("gpt-6.1-sol");
    expect(discovered).not.toHaveProperty("context_window_tokens");
    expect(discovered).not.toHaveProperty("reasoning_capability");
  });

  it("recognizes declared image inputs and reviewed chat IDs without promoting image generation models", async () => {
    const binding = bindingFor("ollama");
    const http = new ScriptedHttp(response({object: "list", data: [
      {id: "ep-opaque", object: "model", input_modalities: ["text", "image"], output_modalities: ["text"]},
      {id: "proxied", object: "model", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }},
      {id: "image-edit", object: "model", input_modalities: ["text", "image"], output_modalities: ["image"]},
      {id: "qwen4-max", object: "model"},
      {id: "gpt-4.1-mini", object: "model", input_modalities: ["text"]},
      {id: "gpt-image-2", object: "model"},
    ]}));
    const { adapter } = adapterFor(http, {binding,profile:profileFor(binding)});
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models.filter(model => isModelCapabilityCandidate(model, "vision")).map(model => model.model_id))
      .toEqual(["ep-opaque", "proxied", "qwen4-max"]);
    expect(http.requests).toHaveLength(1);
  });

  it("omits unsupported realtime and embedding model families from compatible catalogs", async () => {
    const binding = bindingFor("ollama");
    const ids = ["gpt-realtime", "vendor/gpt-Realtime-preview", "text-embedding-3-small", "vendor/local-model"];
    const http = new ScriptedHttp(response({ object: "list", data: ids.map(id => ({ object: "model", id })) }));
    const { adapter } = adapterFor(http, { binding, profile: profileFor(binding) });
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models.map(model => model.model_id)).toEqual(["vendor/local-model"]);
    expect(http.requests).toHaveLength(1);
  });

  it("discovers only OpenAI chat generation IDs from the mixed official catalog", async () => {
    const textIds = [
      "chat-latest", "gpt-4.1-mini-2025-04-14", "gpt-4o-mini", "gpt-5.6-luna",
      "gpt-6-astra", "gpt-6.1-sol", "o3", "ft:gpt-4.1-mini-2025-04-14:openai::ABCDE",
    ];
    const unrelatedIds = [
      "chatgpt-image-latest", "gpt-image-2.6-sunburst", "gpt-4o-mini-transcribe-2025-12-15",
      "gpt-4o-mini-tts", "gpt-4o-audio-preview", "gpt-4o-realtime-preview", "gpt-audio",
      "text-embedding-3-small", "omni-moderation-latest", "sora-2", "gpt-5.5-pro",
      "codex-mini-latest", "gpt-5-codex", "gpt-5.1-codex-mini", "gpt-5.1-codex-max", "gpt-5.3-codex",
      "ft:gpt-4o-audio-preview:org::ABCDE", "unrecognized-preview",
    ];
    const http = new ScriptedHttp(response({
      object: "list",
      data: [...unrelatedIds, ...textIds, "chat-latest"].map(id => ({ object: "model", id })),
    }));
    const { adapter } = adapterFor(http);

    const models = await adapter.refreshModels(new AbortController().signal);

    expect(models.map(({ model_id }) => model_id)).toEqual([...textIds].sort());
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({ method: "GET", operation: "read" });
    expect("target" in http.requests[0]! ? http.requests[0]!.target.href : undefined)
      .toBe("https://api.openai.com/v1/models");
  });

  it("can test a manually configured OpenAI model whose family is absent from auto discovery", async () => {
    const model = { ...OPENAI_MODEL, model_id: "private-preview" };
    const profile = { ...OPENAI_PROFILE, models: [model] };
    const http = new ScriptedHttp(response({ object: "list", data: [
      { object: "model", id: model.model_id }, { object: "model", id: "gpt-6.1-sol" },
    ] }));
    const { adapter } = adapterFor(http, { profile });

    await expect(adapter.testConnection(new AbortController().signal)).resolves.toBeUndefined();
  });

  it("discovers the configured local catalog seed as a candidate without adding execution capability proof", async () => {
    const binding = bindingFor("ollama"), base = profileFor(binding);
    const seed: ModelDescriptor = { ...base.models[0]!, model_id: "entry-model" };
    const before = structuredClone(seed);
    const profile = { ...base, models: [seed] };
    const http = new ScriptedHttp(response({ object: "list", data: [{
      id: seed.model_id, object: "model", created: 1, owned_by: "controlled-local",
    }] }));
    const { adapter } = adapterFor(http, { binding, profile });
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ model_id: seed.model_id, verified: seed.verified });
    expect(isModelCapabilityCandidate(models[0]!, "text")).toBe(true);
    expect(models[0]!.capability_observations).toBeUndefined();
    expect(resolveModelCapability({ ...profile, models }, models[0]!, "json_object")).toBe("unknown");
    expect(http.requests).toHaveLength(1);
    expect(seed).toEqual(before);
  });

  it("rejects a pending catalog seed that contradicts the reviewed local provider template", () => {
    const binding = bindingFor("ollama"), base = profileFor(binding);
    const profile = { ...base, models: [{ ...base.models[0]!, catalog_status: "pending" as const }] };
    const http = new ScriptedHttp();
    expect(() => adapterFor(http, { binding, profile })).toThrow("LLM adapter configuration is invalid");
    expect(http.requests).toEqual([]);
  });

  // Standard model metadata: https://developers.openai.com/api/reference/resources/models/methods/list
  it.each([
    ["openai", undefined], ["openai", null], ["openai", "2026-10-23"],
    ["ollama", undefined], ["ollama", null], ["ollama", "2028-02-29"],
  ] as const)("accepts standard model catalog metadata for %s with shutdown %s", async (providerId, shutdownDate) => {
    const binding = bindingFor(providerId), profile = profileFor(binding);
    const modelId = providerId === "openai" ? "gpt-4.1-mini" : "entry-model";
    const http = new ScriptedHttp(response({ object: "list", data: [{
      id: modelId, object: "model", created: 1, owned_by: "organization-owner",
      ...(shutdownDate === undefined ? {} : { shutdown_date: shutdownDate }),
    }] }));
    const { adapter } = adapterFor(http, { binding, profile });
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models.map(model => model.model_id)).toEqual([modelId]);
    expect(models[0]!.capabilities).toEqual(providerId === "openai" ? ["text", "vision"] : ["text"]);
    expect(models[0]!.capability_observations).toBeUndefined();
    for (const field of ["created", "owned_by", "shutdown_date"]) expect(models[0]).not.toHaveProperty(field);
    expect(http.requests).toHaveLength(1);
    expect("target" in http.requests[0]! ? http.requests[0]!.target.pathname : undefined).toBe("/v1/models");
  });

  it.each([
    ["created type", { created: "1" }],
    ["fractional timestamp", { created: 1.5 }],
    ["negative timestamp", { created: -1 }],
    ["unsafe timestamp", { created: Number.MAX_SAFE_INTEGER + 1 }],
    ["owner type", { owned_by: 1 }],
    ["empty owner", { owned_by: "" }],
    ["oversized owner", { owned_by: "x".repeat(257) }],
    ["shutdown type", { shutdown_date: 1 }],
    ["shutdown format", { shutdown_date: "2026-2-3" }],
    ["shutdown calendar", { shutdown_date: "2026-02-30" }],
    ["shutdown datetime", { shutdown_date: "2026-10-23T00:00:00Z" }],
    ["unknown metadata", { context_window: 4096 }],
    ["capability assertion", { capabilities: ["text", "image"] }],
  ])("discovers the model without importing catalog display metadata: %s", async (_name, metadata) => {
    const http = new ScriptedHttp(response({ object: "list", extension: true, data: [{
      id: OPENAI_MODEL.model_id, object: "model", ...metadata,
    }] }));
    const { adapter } = adapterFor(http);
    const models = await adapter.refreshModels(new AbortController().signal);
    expect(models.map(model => model.model_id)).toEqual([OPENAI_MODEL.model_id]);
    expect(models[0]!.capabilities).toEqual(["text", "vision"]);
    expect(models[0]!.capability_observations).toBeUndefined();
    expect(http.requests).toHaveLength(1);
  });

  it("rejects an explicit catalog error even with a data array", async () => {
    const http = new ScriptedHttp(response({ object: "list", error: { code: "failed" }, data: [{ id: OPENAI_MODEL.model_id, object: "model" }] }));
    await expectFailure(adapterFor(http).adapter.refreshModels(new AbortController().signal), "OUTPUT_INVALID");
  });

  it("uses exact models_path for a bounded read probe and fails closed when it is null", async () => {
    const http = new ScriptedHttp(response({
      data: [{ id: OPENAI_MODEL.model_id, object: "model" }],
      object: "list",
    }));
    const { adapter } = adapterFor(http);
    await expect(adapter.testConnection(new AbortController().signal)).resolves.toBeUndefined();
    expect("target" in http.requests[0]! ? http.requests[0]!.target.href : undefined)
      .toBe("https://api.openai.com/v1/models");

    const noModelsBinding = bindingFor("aimlapi");
    const noModelsProfile = profileFor(noModelsBinding);
    const noModelsHttp = new ScriptedHttp();
    const { adapter: noModelsAdapter } = adapterFor(noModelsHttp, {
      binding: noModelsBinding,
      profile: noModelsProfile,
    });
    await expectFailure(
      noModelsAdapter.testConnection(new AbortController().signal),
      "CONFIG_INVALID",
    );
    expect(noModelsHttp.requests).toHaveLength(0);
  });

  it("keeps semaphore lifecycle isolated by profile_id", async () => {
    let resolveFirst: ((value: ProviderHttpResponse) => void) | undefined;
    let resolveSecond: ((value: ProviderHttpResponse) => void) | undefined;
    const calls: ProviderHttpRequestInput[] = [];
    const http = {
      request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
        calls.push(input);
        return new Promise((resolve) => {
          if (calls.length === 1) resolveFirst = resolve;
          else resolveSecond = resolve;
        });
      },
    };
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const secondProfile = profileFor(OPENAI_BINDING, {
      alias: "openai-secondary",
      profile_id: "provider_profile_01j20000000000000000000000",
    });
    const first = new LlmTextAdapter(OPENAI_PROFILE, OPENAI_MODEL, OPENAI_BINDING, {
      clock, concurrency, http, snapshot_id: SNAPSHOT_ID,
    });
    const secondRequest = {
      ...TEXT_REQUEST,
      selection: { ...TEXT_REQUEST.selection, profile_id: secondProfile.profile_id },
    };
    const second = new LlmTextAdapter(
      secondProfile,
      secondProfile.models[0]!,
      OPENAI_BINDING,
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    );

    const firstPending = first.generate(TEXT_REQUEST, new AbortController().signal);
    const secondPending = second.generate(secondRequest, new AbortController().signal);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    resolveFirst?.(completion("first"));
    resolveSecond?.(completion("second"));
    await expect(Promise.all([firstPending, secondPending])).resolves.toHaveLength(2);
  });

  it("pins registration profile/binding and rejects mismatched operational state", () => {
    const http = new ScriptedHttp();
    const clock = new ManualClock();
    const registration = createLlmRegistration(OPENAI_PROFILE, OPENAI_BINDING, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    expect(registration.descriptor).toEqual({
      adapter: ADAPTER,
      capabilities: ["text"],
      config_schema_version: 1,
      display_name: OPENAI_PROFILE.display_name,
      provider_id: "openai",
      transport_kinds: ["https"],
    });
    expect(registration.connection.mode).toBe("remote-safe");
    expect(registration.createText?.(OPENAI_MODEL, {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as never,
      profile: OPENAI_PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toBeInstanceOf(LlmTextAdapter);
    expect(() => registration.createText?.(OPENAI_MODEL, {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as never,
      profile: { ...OPENAI_PROFILE, alias: "mutated" },
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("LLM registration configuration is invalid"));
  });
});
