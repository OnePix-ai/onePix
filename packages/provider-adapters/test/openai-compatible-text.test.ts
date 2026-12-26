import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";
import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  createOpenAiCompatibleRegistration,
  resolveModelCapability,
  createProviderConfigSnapshot,
  createProviderFailure,
  ImmutableProviderRegistrySnapshot,
  OpenAiCompatibleTextAdapter,
  parseBoundedProviderJson,
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "@onepix/provider-adapters/node";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["text"],
  input_modalities: ["text"],
  model_id: "fixture-text-model",
  output_modalities: ["text", "json"],
  parameter_schema: {},
  provider_id: "fixture-provider",
  verified: true,
  version: "2026-07-28",
};
const PROFILE = {
  adapter: ADAPTER,
  alias: "fixture-text",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "Fixture Text",
  enabled: true,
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
  endpoint: { kind: "https", origin: "https://fixture.invalid", proxy: null },
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
  result_origins: ["https://fixture.invalid"],
  template_id: "openai-compatible",
  template_version: 1,
} satisfies SafeProviderProfileV4;
const TEXT_REQUEST: TextGenerationRequest = {
  correlation_id: "correlation_01j00000000000000000000000",
  max_output_tokens: 128,
  prompt: "Describe a quiet city.",
  response_format: "text",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: MODEL.provider_id,
  },
  task_id: "task_01j00000000000000000000000",
  temperature: 0.2,
};

it.each([
 ["length","truncated","response","length"],
 ["refusal","refused","content","refusal"],
 ["empty","empty","content","stop"],
 ["json","invalid_json","json","stop"],
] as const)("preserves bounded shared decoder observations through provider wrapping (%s)",async(kind,classification,boundary,completion_reason)=>{
 const content=kind==="empty"?" ":kind==="json"?"木木":"{}",body={model:MODEL.model_id,choices:[{index:0,finish_reason:kind==="length"?"length":"stop",message:{role:"assistant",content,...(kind==="refusal"?{refusal:"private refusal"}:{})}}],...(kind==="length"||kind==="refusal"?{usage:{prompt_tokens:-1,completion_tokens:0,total_tokens:0}}:{})};
 const {adapter}=adapterFor(new ScriptedHttp(response(body))),error=await expectFailure(adapter.generate({...TEXT_REQUEST,response_format:"json"},new AbortController().signal),"OUTPUT_INVALID",false);
 expect(error.failure.output_diagnostic).toMatchObject({classification,boundary,completion_reason,requested_output_tokens:128,response_bytes:new TextEncoder().encode(JSON.stringify(body)).byteLength,content_bytes:new TextEncoder().encode(content).byteLength});
 expect(error.failure.output_diagnostic?.reported_tokens).toBeUndefined();
 expect(JSON.stringify(error)).not.toContain("private refusal");
});

type HttpClient = {
  request(input: ProviderHttpRequestInput, signal: AbortSignal): Promise<ProviderHttpResponse>;
};

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly cleared: unknown[] = [];
  readonly timers = new Map<number, () => void>();
  throwOnSet = false;
  #nextHandle = 1;

  now(): number {
    return this.nowMs;
  }

  setTimeout(callback: () => void, _delayMs: number): unknown {
    if (this.throwOnSet) throw new Error("timer setup failed with /secret/path");
    const handle = this.#nextHandle;
    this.#nextHandle += 1;
    this.timers.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.cleared.push(handle);
    this.timers.delete(handle as number);
  }

  fireNext(): void {
    const next = this.timers.entries().next().value as [number, () => void] | undefined;
    if (next === undefined) throw new Error("Expected a pending timer");
    next[1]();
  }
}

class ScriptedHttp implements HttpClient {
  readonly requests: ProviderHttpRequestInput[] = [];
  readonly scripts: Array<
    | ProviderHttpResponse
    | ProviderOperationError
    | ((input: ProviderHttpRequestInput, signal: AbortSignal) => Promise<ProviderHttpResponse>)
  >;

  constructor(...scripts: ScriptedHttp["scripts"]) {
    this.scripts = [...scripts];
  }

  async request(input: ProviderHttpRequestInput, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push({
      ...input,
      ...(input.body === undefined ? {} : { body: new Uint8Array(input.body) }),
    });
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    if (script instanceof ProviderOperationError) throw script;
    return typeof script === "function" ? script(input, signal) : script;
  }
}

function response(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers,
    status,
  };
}

function rawResponse(body: string | Uint8Array, status = 200): ProviderHttpResponse {
  return {
    body: typeof body === "string" ? new TextEncoder().encode(body) : body,
    headers: {},
    status,
  };
}

function completion(
  content: string,
  usage?: { completion_tokens: number; prompt_tokens: number; total_tokens: number },
): ProviderHttpResponse {
  return response({
    choices: [{
      finish_reason: "stop",
      index: 0,
      message: { content, role: "assistant" },
    }],
    model: MODEL.model_id,
    ...(usage === undefined ? {} : { usage }),
  });
}

function adapterFor(
  http: HttpClient,
  options: {
    clock?: ManualClock;
    model?: ModelDescriptor;
    profile?: SafeProviderProfileV4;
  } = {},
): { adapter: OpenAiCompatibleTextAdapter; clock: ManualClock } {
  const clock = options.clock ?? new ManualClock();
  const profile = options.profile ?? withJsonObjectEvidence(PROFILE);
  return {
    adapter: new OpenAiCompatibleTextAdapter(
      profile,
      options.model ?? profile.models[0]!,
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        http,
        snapshot_id: SNAPSHOT_ID,
      },
    ),
    clock,
  };
}

function providerError(code: "NETWORK_UNAVAILABLE" | "UPSTREAM_REJECTED"): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: "Provider operation failed",
    phase: "connect",
    provider_id: "provider-core",
    retryable: code === "NETWORK_UNAVAILABLE",
  }));
}

async function expectFailure(
  promise: Promise<unknown>,
  code: string,
  retryable: boolean,
): Promise<ProviderOperationError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, retryable } });
  return error as ProviderOperationError;
}

describe("OpenAI-compatible Text mapping", () => {
  it("maps one exact non-streaming Chat Completions request", async () => {
    const http = new ScriptedHttp(completion("Quiet city", {
      completion_tokens: 2,
      prompt_tokens: 4,
      total_tokens: 6,
    }));
    const { adapter } = adapterFor(http);

    await expect(adapter.generate(TEXT_REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      diagnostics: [],
      reported_model_id: MODEL.model_id,
      response: "Quiet city",
      response_format: "text",
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });

    const sent = http.requests[0];
    expect(sent).toMatchObject({
      credential: {
        credential_ref: PROFILE.credential_ref,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: PROFILE.profile_id,
          provider_id: PROFILE.provider_id,
        },
      },
      headers: { accept: "application/json", "content-type": "application/json" },
      method: "POST",
      operation: "non-idempotent-submit",
      proxy: null,
    });
    expect("target" in sent! ? sent.target.href : undefined)
      .toBe(`${PROFILE.endpoint.origin}/v1/chat/completions`);
    expect(sent).not.toHaveProperty("origin");
    expect(sent).not.toHaveProperty("path");
    expect(new TextDecoder().decode(sent?.body)).toBe(
      '{"max_tokens":128,"messages":[{"content":"Describe a quiet city.","role":"user"}],"model":"fixture-text-model","n":1,"stream":false,"temperature":0.2}',
    );
    expect(JSON.parse(new TextDecoder().decode(sent?.body))).toEqual({
      max_tokens: TEXT_REQUEST.max_output_tokens,
      messages: [{ content: TEXT_REQUEST.prompt, role: "user" }],
      model: TEXT_REQUEST.selection.model_id,
      n: 1,
      stream: false,
      temperature: TEXT_REQUEST.temperature,
    });
  });

  it("maps JSON-object mode only with applicable bound capability evidence", async () => {
    const http = new ScriptedHttp(completion('{"city":"Quiet"}'));
    const { adapter } = adapterFor(http);

    await expect(adapter.generate(
      { ...TEXT_REQUEST, response_format: "json" },
      new AbortController().signal,
    )).resolves.toMatchObject({
      response: { city: "Quiet" },
      response_format: "json",
    });
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body))).toMatchObject({
      response_format: { type: "json_object" },
    });
  });

  it("omits usage when the provider omits it", async () => {
    const { adapter } = adapterFor(new ScriptedHttp(completion("Quiet city")));
    const result = await adapter.generate(TEXT_REQUEST, new AbortController().signal);

    expect(result).not.toHaveProperty("usage");
  });

  it.each(["provider_endpoint_rejected", "provider_target_invalid", "provider_proxy_invalid", "provider_target_dns_rejected", "provider_proxy_dns_rejected", "provider_credential_unavailable", "private transport detail"])("retains only safe configuration reasons from the transport: %s", async detail => {
    const failure = new ProviderOperationError({adapter: {id: "provider-core", version: "1.0.0"}, code: "CONFIG_INVALID",
      correlation_id: "correlation_00000000000000000000000000", detail, phase: "configure", provider_id: "provider-core", retryable: false});
    const {adapter} = adapterFor(new ScriptedHttp(failure));
    const error = await expectFailure(adapter.generate(TEXT_REQUEST, new AbortController().signal), "CONFIG_INVALID", false);
    expect(error.failure.detail).toBe(detail === "private transport detail" ? "Provider operation failed" : detail);
  });
  it("preserves a credential resolver authentication failure safely", async () => {
    const transportFailure = new ProviderOperationError({
      adapter: { id: "provider-core", version: "1.0.0" },
      code: "AUTHENTICATION_FAILED",
      correlation_id: "correlation_00000000000000000000000000",
      detail: "credential_01j00000000000000000000000 raw credential cause",
      phase: "connect",
      provider_id: "provider-core",
      retryable: false,
    });
    const { adapter } = adapterFor(new ScriptedHttp(transportFailure));

    const error = await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "AUTHENTICATION_FAILED",
      false,
    );

    expect(error.failure).toMatchObject({
      adapter: ADAPTER,
      detail: "Provider operation failed",
      phase: "connect",
      provider_id: PROFILE.provider_id,
    });
    expect(JSON.stringify(error)).not.toContain("raw credential cause");
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
  ] as const)(
    "maps an oversized provider status %i before bounded response parsing",
    async (status, code, retryable) => {
      const body = new Uint8Array(1024 * 1024 + 1);
      body.fill(0x73);
      const http = new ScriptedHttp({
        body,
        headers: status === 429 ? { "retry-after": "0" } : {},
        status,
      });
      const { adapter } = adapterFor(http);

      const error = await expectFailure(
        adapter.generate(TEXT_REQUEST, new AbortController().signal),
        code,
        retryable,
      );
      expect(error.failure.detail).toBe("Provider operation failed");
      expect(JSON.stringify(error)).not.toContain("ssssssss");
    },
  );

  it.each([
    [false, ["text", "json"] as const],
    [true, ["text"] as const],
  ])("rejects JSON mode without proof regardless of verified=%s and output modalities=%j", async (verified, outputModalities) => {
    const model: ModelDescriptor = {
      ...MODEL,
      output_modalities: outputModalities,
      verified,
    };
    const profile: SafeProviderProfileV4 = { ...PROFILE, models: [model] };
    const http = new ScriptedHttp(completion("{}"));
    const { adapter } = adapterFor(http, { model, profile });

    await expectFailure(
      adapter.generate({ ...TEXT_REQUEST, response_format: "json" }, new AbortController().signal),
      "CAPABILITY_UNAVAILABLE",
      false,
    );
    expect(http.requests).toHaveLength(0);
  });

  it("rejects a request whose exact selection does not match the adapter model", async () => {
    const http = new ScriptedHttp(completion("unused"));
    const { adapter } = adapterFor(http);

    await expectFailure(
      adapter.generate({
        ...TEXT_REQUEST,
        selection: { ...TEXT_REQUEST.selection, model_id: "another-model" },
      }, new AbortController().signal),
      "CAPABILITY_UNAVAILABLE",
      false,
    );
    expect(http.requests).toHaveLength(0);
  });
});

describe("hostile provider JSON", () => {
  it("fatally rejects malformed UTF-8", () => {
    expect(() => parseBoundedProviderJson(new Uint8Array([0xc3, 0x28])))
      .toThrowError(new TypeError("Provider JSON was invalid"));
  });

  it("accepts depth 64 and rejects depth 65 without recursive overflow", () => {
    const nested = (depth: number) => `${"[".repeat(depth)}0${"]".repeat(depth)}`;
    expect(parseBoundedProviderJson(new TextEncoder().encode(nested(64)))).toBeDefined();
    expect(() => parseBoundedProviderJson(new TextEncoder().encode(nested(65))))
      .toThrowError(new TypeError("Provider JSON was invalid"));
    expect(() => parseBoundedProviderJson(
      new TextEncoder().encode(nested(20_000)),
    )).toThrowError(new TypeError("Provider JSON was invalid"));
  });

  it("rejects duplicate keys before they can overwrite sensitive values", () => {
    expect(() => parseBoundedProviderJson(new TextEncoder().encode(
      '{"authorization":"first","authorization":"second"}',
    ))).toThrowError(new TypeError("Provider JSON was invalid"));
  });

  it.each([
    '{"ok":true} trailing',
    "NaN",
    "Infinity",
    "01",
  ])("rejects JSON that is not strict and fully consumed: %s", (body) => {
    expect(() => parseBoundedProviderJson(new TextEncoder().encode(body)))
      .toThrowError(new TypeError("Provider JSON was invalid"));
  });
});

describe("strict Chat Completions output", () => {
  const validChoice = {
    finish_reason: "stop",
    index: 0,
    message: { content: "Quiet city", role: "assistant" },
  };

  it.each([
    ["standard envelope metadata", {choices:[validChoice],id:"chatcmpl-wire",object:"chat.completion",created:1790968000,model:MODEL.model_id}],
    ["standard choice metadata", {choices:[{...validChoice,logprobs:null}],model:MODEL.model_id}],
    ["null refusal and optional usage", {choices:[{...validChoice,message:{...validChoice.message,refusal:null,annotations:[],tool_calls:null}}],model:MODEL.model_id,usage:null}],
  ])("accepts %s without exposing metadata as output or authority",async(_name,body)=>{
    const http=new ScriptedHttp(response(body));const {adapter}=adapterFor(http);
    const result=await adapter.generate(TEXT_REQUEST,new AbortController().signal);
    expect(result).toMatchObject({response:"Quiet city",response_format:"text",diagnostics:[]});
    expect(Object.keys(result).sort()).toEqual(["adapter","diagnostics","reported_model_id","response","response_format"]);
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]!.body)).model).toBe(MODEL.model_id);
  });

  it.each([
    ["zero choices", { choices: [], model: MODEL.model_id }],
    ["multiple choices", { choices: [validChoice, { ...validChoice, index: 1 }], model: MODEL.model_id }],
    ["tool-call-only", {
      choices: [{ finish_reason: "stop", index: 0, message: { role: "assistant", tool_calls: [] } }],
      model: MODEL.model_id,
    }],
    ["refusal-only", {
      choices: [{ finish_reason: "stop", index: 0, message: { refusal: "no", role: "assistant" } }],
      model: MODEL.model_id,
    }],
    ["truncated finish", { choices: [{ ...validChoice, finish_reason: "length" }], model: MODEL.model_id }],
    ["wrong role", {
      choices: [{ ...validChoice, message: { content: "Quiet city", role: "user" } }],
      model: MODEL.model_id,
    }],
  ])("maps %s to OUTPUT_INVALID", async (_name, body) => {
    const { adapter } = adapterFor(new ScriptedHttp(response(body)));
    await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "OUTPUT_INVALID",
      false,
    );
  });

  it.each([
    ["malformed JSON", rawResponse('{"choices":[')],
    ["truncated JSON content", completion('{"city":')],
    ["JSON string content", completion('"Quiet city"')],
  ])("rejects %s without parser diagnostics", async (_name, providerResponse) => {
    const { adapter } = adapterFor(new ScriptedHttp(providerResponse));
    const error = await expectFailure(
      adapter.generate(
        _name === "malformed JSON" ? TEXT_REQUEST : { ...TEXT_REQUEST, response_format: "json" },
        new AbortController().signal,
      ),
      "OUTPUT_INVALID",
      false,
    );
    expect(error.failure.detail).toBe("Provider output was invalid");
  });

  it.each([
    ["non-finite", '{"choices":[{"finish_reason":"stop","index":0,"message":{"content":"ok","role":"assistant"}}],"model":"fixture-text-model","usage":{"completion_tokens":1,"prompt_tokens":1e999,"total_tokens":2}}'],
    ["negative", JSON.stringify({
      choices: [validChoice],
      model: MODEL.model_id,
      usage: { completion_tokens: 1, prompt_tokens: -1, total_tokens: 0 },
    })],
    ["mismatched", JSON.stringify({
      choices: [validChoice],
      model: MODEL.model_id,
      usage: { completion_tokens: 1, prompt_tokens: 1, total_tokens: 3 },
    })],
  ])("keeps valid text independently of %s usage", async (_name, body) => {
    const { adapter } = adapterFor(new ScriptedHttp(rawResponse(body)));
    const result = await adapter.generate(TEXT_REQUEST, new AbortController().signal);
    expect(result.response).toBe(_name === "non-finite" ? "ok" : "Quiet city");
    expect(result.reported_model_id).toBe(MODEL.model_id);
    expect(result).not.toHaveProperty("usage");
  });

  it("does not expose duplicate keys, prompt, body, URL, path, or parser text", async () => {
    const sensitive = [
      TEXT_REQUEST.prompt,
      PROFILE.endpoint.origin,
      "/Users/private/provider.json",
      "https://signed.invalid/file?X-Amz-Signature=secret",
      "upstream-secret-value",
    ];
    const raw = `{"choices":[],"authorization":"upstream-secret-value","authorization":"second","path":"/Users/private/provider.json","url":"https://signed.invalid/file?X-Amz-Signature=secret"}`;
    const { adapter } = adapterFor(new ScriptedHttp(rawResponse(raw)));

    const error = await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "OUTPUT_INVALID",
      false,
    );
    const serialized = JSON.stringify(error);
    for (const value of sensitive) expect(serialized).not.toContain(value);
    expect(error.failure.detail).toBe("Provider output was invalid");
  });
});

describe("operation policy and cleanup", () => {
  it("holds one fair provider permit across retry backoff", async () => {
    const clock = new ManualClock();
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 2 } };
    const http = new ScriptedHttp(
      response({}, 500),
      response({ data: [{ id: MODEL.model_id, object: "model" }], object: "list" }),
      response({ data: [{ id: MODEL.model_id, object: "model" }], object: "list" }),
    );
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const first = new OpenAiCompatibleTextAdapter(profile, MODEL, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    const second = new OpenAiCompatibleTextAdapter(profile, MODEL, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    const firstResult = first.testConnection(new AbortController().signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(1));
    const secondResult = second.testConnection(new AbortController().signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(2));
    expect(http.requests).toHaveLength(1);
    clock.fireNext();

    await expect(Promise.all([firstResult, secondResult])).resolves.toHaveLength(2);
    expect(http.requests).toHaveLength(3);
    expect(clock.timers.size).toBe(0);
  });

  it("removes the backoff timer and abort listener after timer resolution", async () => {
    const clock = new ManualClock();
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 2 } };
    const signal = new AbortController().signal;
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");
    const http = new ScriptedHttp(
      response({}, 500),
      response({ data: [{ id: MODEL.model_id, object: "model" }], object: "list" }),
    );
    const { adapter } = adapterFor(http, { clock, profile });

    const pending = adapter.testConnection(signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(1));
    clock.fireNext();

    await expect(pending).resolves.toBeUndefined();
    expect(clock.timers.size).toBe(0);
    expect(clock.cleared).toHaveLength(1);
    expect(remove.mock.calls.filter(([type]) => type === "abort")).toHaveLength(
      add.mock.calls.filter(([type]) => type === "abort").length,
    );
  });

  it("removes the abort listener when timer setup rejects", async () => {
    const clock = new ManualClock();
    clock.throwOnSet = true;
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 2 } };
    const signal = new AbortController().signal;
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");
    const { adapter } = adapterFor(new ScriptedHttp(response({}, 500)), { clock, profile });

    const error = await adapter.testConnection(signal).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(clock.timers.size).toBe(0);
    expect(remove.mock.calls.filter(([type]) => type === "abort")).toHaveLength(
      add.mock.calls.filter(([type]) => type === "abort").length,
    );
    expect(JSON.stringify(error)).not.toContain("/secret/path");
  });

  it("removes the backoff timer and abort listener on abort", async () => {
    const clock = new ManualClock();
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 2 } };
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const { adapter } = adapterFor(new ScriptedHttp(response({}, 429, { "retry-after": "0" })), {
      clock,
      profile,
    });

    const pending = adapter.testConnection(controller.signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(1));
    controller.abort();

    const error = await expectFailure(pending, "CANCELLED", false);
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "CANCELLED",
      correlation_id: "correlation_00000000000000000000000000",
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "cancel",
      provider_id: PROFILE.provider_id,
      retryable: false,
    });
    expect(clock.timers.size).toBe(0);
    expect(clock.cleared).toHaveLength(1);
    expect(remove.mock.calls.filter(([type]) => type === "abort")).toHaveLength(
      add.mock.calls.filter(([type]) => type === "abort").length,
    );
  });

  it("creates no backoff timer when the operation deadline has expired", async () => {
    const clock = new ManualClock();
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 2, total_timeout_ms: 10 } };
    const http: HttpClient = {
      async request() {
        clock.nowMs = 10;
        throw providerError("NETWORK_UNAVAILABLE");
      },
    };
    const { adapter } = adapterFor(http, { clock, profile });

    await expectFailure(
      adapter.testConnection(new AbortController().signal),
      "TIMEOUT",
      true,
    );
    expect(clock.timers.size).toBe(0);
    expect(clock.cleared).toHaveLength(0);
  });

  it("does not retry an ambiguous generation network failure", async () => {
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 3 } };
    const http = new ScriptedHttp(
      providerError("NETWORK_UNAVAILABLE"),
      completion("must not run"),
    );
    const { adapter } = adapterFor(http, { profile });

    await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "NETWORK_UNAVAILABLE",
      true,
    );
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
    });
    expect("target" in http.requests[0]! ? http.requests[0].target.href : undefined)
      .toBe(`${PROFILE.endpoint.origin}/v1/chat/completions`);
  });

  it("preserves an OpenAI-owned non-retryable TIMEOUT from the request path", async () => {
    const original = new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER,
      code: "TIMEOUT",
      correlation_id: TEXT_REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "download",
      provider_id: PROFILE.provider_id,
      retry_after_ms: 37,
      retryable: false,
    }));
    const { adapter } = adapterFor(new ScriptedHttp(original));

    const error = await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "TIMEOUT",
      false,
    );
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "TIMEOUT",
      correlation_id: TEXT_REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "download",
      provider_id: PROFILE.provider_id,
      retry_after_ms: 37,
      retryable: false,
    });
  });

  it("preserves generation identity when cancellation occurs while queued", async () => {
    let releaseFirst: (() => void) | undefined;
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const http = new ScriptedHttp(
      () => new Promise<ProviderHttpResponse>((resolve) => {
        releaseFirst = () => resolve(completion("first"));
      }),
      completion("must not run"),
    );
    const first = new OpenAiCompatibleTextAdapter(PROFILE, MODEL, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    const second = new OpenAiCompatibleTextAdapter(PROFILE, MODEL, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    const firstPending = first.generate(TEXT_REQUEST, new AbortController().signal);
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    const controller = new AbortController();
    const queued = second.generate(TEXT_REQUEST, controller.signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(1));
    controller.abort();

    const error = await expectFailure(queued, "CANCELLED", false);
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "CANCELLED",
      correlation_id: TEXT_REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "cancel",
      provider_id: PROFILE.provider_id,
      retryable: false,
    });
    expect(http.requests).toHaveLength(1);
    releaseFirst?.();
    await expect(firstPending).resolves.toMatchObject({ response: "first" });
  });

  it("uses generation identity for request-base configuration failures", async () => {
    const { credential_ref: _credentialRef, ...profile } = PROFILE;
    const { adapter } = adapterFor(new ScriptedHttp(), { profile });

    const error = await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "CONFIG_INVALID",
      false,
    );
    expect(error.failure).toEqual({
      adapter: ADAPTER,
      code: "CONFIG_INVALID",
      correlation_id: TEXT_REQUEST.correlation_id,
      detail: "Provider operation failed",
      model_id: MODEL.model_id,
      phase: "configure",
      provider_id: PROFILE.provider_id,
      retryable: false,
    });
  });

  it("preserves cancellation before a credentialless generation attempt", async () => {
    const { credential_ref: _credentialRef, ...profile } = PROFILE;
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(http, { profile });
    const controller = new AbortController();
    controller.abort();

    const error = await expectFailure(
      adapter.generate(TEXT_REQUEST, controller.signal),
      "CANCELLED",
      false,
    );
    expect(error.failure).toMatchObject({
      correlation_id: TEXT_REQUEST.correlation_id,
      phase: "cancel",
    });
    expect(http.requests).toHaveLength(0);
  });

  it("preserves queued cancellation before a credentialless generation attempt", async () => {
    const { credential_ref: _credentialRef, ...profile } = PROFILE;
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    let release: (() => void) | undefined;
    const blocker = concurrency.run(
      `${SNAPSHOT_ID}:${PROFILE.profile_id}:text`,
      1,
      { deadline_at_ms: 1_000, signal: new AbortController().signal },
      () => new Promise<void>((resolve) => { release = resolve; }),
    );
    const http = new ScriptedHttp();
    const adapter = new OpenAiCompatibleTextAdapter(profile, MODEL, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    const controller = new AbortController();
    const queued = adapter.generate(TEXT_REQUEST, controller.signal);
    await vi.waitFor(() => expect(clock.timers.size).toBe(1));
    controller.abort();

    const error = await expectFailure(queued, "CANCELLED", false);
    expect(error.failure.phase).toBe("cancel");
    expect(http.requests).toHaveLength(0);
    release?.();
    await expect(blocker).resolves.toBeUndefined();
  });

  it("preserves the credentialless local-http direct-adapter error timing", async () => {
    const { credential_ref: _credentialRef, ...credentialless } = PROFILE;
    const profile = {
      ...credentialless,
      endpoint: {
        kind: "local-http" as const,
        origin: "http://127.0.0.1:11434",
        proxy: null,
      },
      result_origins: [],
    } satisfies SafeProviderProfileV4;
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(http, { profile });

    await expectFailure(
      adapter.generate(TEXT_REQUEST, new AbortController().signal),
      "CONFIG_INVALID",
      false,
    );
    expect(http.requests).toHaveLength(0);
  });
});

describe("registration and models probe", () => {
  it("prepares a credentialless HTTPS custom registration without provider I/O", async () => {
    const { credential_ref: _credentialRef, ...credentialless } = PROFILE;
    const clock = new ManualClock();
    const http = new ScriptedHttp();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createOpenAiCompatibleRegistration(credentialless, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    expect(registration.connection).toEqual({ mode: "local-validation" });
    const adapter = registration.createText?.(MODEL, {
      concurrency,
      http: http as never,
      profile: credentialless,
      snapshot_id: SNAPSHOT_ID,
    });
    expect(adapter).toBeInstanceOf(OpenAiCompatibleTextAdapter);
    const controller = new AbortController();
    controller.abort();
    await expectFailure(
      (adapter as OpenAiCompatibleTextAdapter).testConnection(controller.signal),
      "CANCELLED",
      false,
    );
    expect(http.requests).toHaveLength(0);
  });

  it("rejects a forged custom adapter identity before registration or provider I/O", () => {
    const forgedAdapter = { id: "forged-adapter", version: "9.9.9" } as const;
    const forgedModel = {
      ...MODEL,
      adapter: forgedAdapter,
    } satisfies ModelDescriptor;
    const forgedProfile = {
      ...PROFILE,
      adapter: forgedAdapter,
      models: [forgedModel],
    } satisfies SafeProviderProfileV4;
    const clock = new ManualClock();
    const http = new ScriptedHttp();
    const dependencies = {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    };

    expect(() => createOpenAiCompatibleRegistration(
      forgedProfile,
      dependencies,
    )).toThrowError(new TypeError(
      "OpenAI-compatible registration configuration is invalid",
    ));
    expect(() => new OpenAiCompatibleTextAdapter(
      forgedProfile,
      forgedModel,
      dependencies,
    )).toThrowError(new TypeError(
      "OpenAI-compatible adapter configuration is invalid",
    ));
    expect(http.requests).toHaveLength(0);
  });

  it("matches safe profile and model identity required by the registry", () => {
    const clock = new ManualClock();
    const http = new ScriptedHttp(response({ data: [{ id: MODEL.model_id, object: "model" }], object: "list" }));
    const registration = createOpenAiCompatibleRegistration(PROFILE, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    expect(registration.descriptor).toEqual({
      adapter: ADAPTER,
      capabilities: ["text"],
      config_schema_version: 1,
      display_name: PROFILE.display_name,
      provider_id: PROFILE.provider_id,
      transport_kinds: ["https"],
    });
    expect(registration.models).toEqual(PROFILE.models);
    expect(registration.connection).toEqual({ mode: "local-validation" });
    expect(Object.isFrozen(registration.connection)).toBe(true);
    expect(registration.createText?.(MODEL, {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as never,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toBeInstanceOf(OpenAiCompatibleTextAdapter);
  });

  it("deep-clones and freezes caller-owned registration configuration", async () => {
    const mutable = structuredClone(PROFILE) as SafeProviderProfileV4;
    const original = structuredClone(PROFILE);
    const clock = new ManualClock();
    const http = new ScriptedHttp(response({
      data: [{ id: MODEL.model_id, object: "model" }],
      object: "list",
    }));
    const registration = createOpenAiCompatibleRegistration(mutable, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    (mutable.endpoint as { origin: string }).origin = "https://mutated.invalid";
    (mutable as { credential_ref?: string }).credential_ref = "credential_01j99999999999999999999999";
    (mutable.limits as { concurrency: number }).concurrency = 99;
    (mutable.models[0] as { model_id: string }).model_id = "mutated-model";
    (mutable.models[0]!.parameter_schema as Record<string, unknown>).mutated = true;

    expect(registration.models).toEqual(original.models);
    expect(Object.isFrozen(registration.models)).toBe(true);
    expect(Object.isFrozen(registration.models[0])).toBe(true);
    expect(Object.isFrozen(registration.models[0]!.adapter)).toBe(true);
    expect(Object.isFrozen(registration.models[0]!.parameter_schema)).toBe(true);
    expect(registration.connection).toEqual({ mode: "local-validation" });
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    ["origin", { ...PROFILE, endpoint: { ...PROFILE.endpoint, origin: "https://different.invalid" } }],
    ["credential", { ...PROFILE, credential_ref: "credential_01j99999999999999999999999" }],
    ["limits", { ...PROFILE, limits: { ...PROFILE.limits, concurrency: 2 } }],
  ] as const)("rejects a mismatched Registry operational profile: %s", (_name, operationalProfile) => {
    const clock = new ManualClock();
    const registration = createOpenAiCompatibleRegistration(PROFILE, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: new ScriptedHttp(),
      snapshot_id: SNAPSHOT_ID,
    });

    expect(() => registration.createText?.(MODEL, {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: new ScriptedHttp() as never,
      profile: operationalProfile,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("OpenAI-compatible registration configuration is invalid"));
  });

  it("satisfies the immutable registry's operational Text predicates", () => {
    const clock = new ManualClock();
    const http = new ScriptedHttp(completion("registry text"));
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createOpenAiCompatibleRegistration(PROFILE, {
      clock,
      concurrency,
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    const snapshot = createProviderConfigSnapshot({
      defaults: { text: TEXT_REQUEST.selection },
      profiles: [PROFILE],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency,
      http: http as never,
      invocation_scopes_by_profile: Object.freeze({
        [snapshot.profiles[0]!.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
      registrations: [registration],
      snapshot,
    });

    expect(registry.resolveText(TEXT_REQUEST.selection)).toBeInstanceOf(OpenAiCompatibleTextAdapter);
  });

  it("declares zero-request local validation instead of a generation-capable connection probe", () => {
    const clock = new ManualClock();
    const http = new ScriptedHttp();
    const registration = createOpenAiCompatibleRegistration(PROFILE, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    expect(registration.connection).toEqual({ mode: "local-validation" });
    expect(Object.keys(registration.connection)).toEqual(["mode"]);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects a non-bearer HTTPS profile before local validation", () => {
    const clock = new ManualClock();
    const http = new ScriptedHttp();

    expect(() => createOpenAiCompatibleRegistration({
      ...PROFILE,
      credential_kind: "kling-access-secret",
    }, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError(
      "OpenAI-compatible registration configuration is invalid",
    ));
    expect(http.requests).toHaveLength(0);
  });

  it("does not let the credentialless compatibility path mask invalid dependencies", () => {
    const { credential_ref: _credentialRef, ...credentialless } = PROFILE;
    const clock = new ManualClock();
    const dependencies = {
      clock: {},
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: new ScriptedHttp(),
      snapshot_id: SNAPSHOT_ID,
    };

    expect(() => new OpenAiCompatibleTextAdapter(
      credentialless,
      MODEL,
      dependencies as never,
    )).toThrowError(new TypeError(
      "OpenAI-compatible adapter configuration is invalid",
    ));
  });
});

it("verifies a new thinking combination with exactly the budgeted actual JSON request", async () => {
  const declared = { ...MODEL, model_id: "explicit-thinking-fixture", reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high"] as const, json_mode: "supported" as const } };
  const profile = { ...PROFILE, models: [declared] };
  const http = new ScriptedHttp(response({ model: declared.model_id, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"ok":true}' } }] }));
  const { adapter } = adapterFor(http, { model: declared, profile });
  const request = { ...TEXT_REQUEST, response_format: "json" as const, selection: { ...TEXT_REQUEST.selection, model_id: declared.model_id }, reasoning: { schema_version: 1 as const, mode: "fast" as const, effort: "low" as const } };
  const combination = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning: request.reasoning, max_output_tokens: request.max_output_tokens };
  expect(resolveModelCapability(profile, declared, "json_object", combination)).toBe("unknown");
  expect(await adapter.generate(request, new AbortController().signal)).toMatchObject({ response: { ok: true }, response_format: "json" });
  expect(resolveModelCapability(profile, declared, "json_object", combination)).toBe("supported");
  expect(resolveModelCapability(profile, declared, "json_object", { ...combination, reasoning: { schema_version: 1, mode: "deep" } })).toBe("unknown");
  expect(http.requests).toHaveLength(1);
  expect(JSON.parse(new TextDecoder().decode(http.requests[0]!.body))).toMatchObject({ reasoning_effort: "low", messages: [{ role: "user", content: TEXT_REQUEST.prompt }] });
});

it("keeps effective provider-default thinking metadata separate from failure diagnostics", async () => {
  const http = new ScriptedHttp(completion('{"ok":true}'));
  const { adapter } = adapterFor(http, { profile: PROFILE });
  const result = await adapter.generate({ ...TEXT_REQUEST, response_format: "json", reasoning: { schema_version: 1, mode: "deep" } }, new AbortController().signal);
  expect(result).toMatchObject({ diagnostics: [], response: { ok: true }, reasoning_effective: { mode: "deep", effective: "provider-default", fallback: "provider-default" } });
  expect(http.requests).toHaveLength(1);
});

it.each([400, 413])("classifies an explicit context-window HTTP %s rejection without an adapter retry", async status => {
  const http = new ScriptedHttp(response({ error: { code: "context_length_exceeded", message: "private prompt" } }, status));
  const { adapter } = adapterFor(http);
  await expect(adapter.generate(TEXT_REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", detail: "context_window_exceeded", retryable: false } });
  expect(http.requests).toHaveLength(1);
});
it("does not infer context rejection from an arbitrary provider message", async () => {
  const http = new ScriptedHttp(response({ error: { code: "invalid_request_error", message: "context_length_exceeded private prompt" } }, 400));
  const { adapter } = adapterFor(http);
  await expect(adapter.generate(TEXT_REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", detail: "Provider operation failed" } });
});

it("does not authorize a context retry for conflicting structured error codes", async () => {
  const http = new ScriptedHttp(response({ code: "context_length_exceeded", error: { code: "invalid_request_error" } }, 400));
  const { adapter } = adapterFor(http);
  await expect(adapter.generate(TEXT_REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", detail: "Provider operation failed" } });
});

it("does not cache JSON Object proof from a valid JSON array response", async () => {
  const model = { ...MODEL, model_id: "array-proof-fixture" };
  const profile = { ...PROFILE, models: [model] };
  const http = new ScriptedHttp(response({ model: model.model_id, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "[1,2]" } }] }));
  const { adapter } = adapterFor(http, { model, profile });
  const request = { ...TEXT_REQUEST, response_format: "json" as const, selection: { ...TEXT_REQUEST.selection, model_id: model.model_id }, reasoning: { schema_version: 1 as const, mode: "deep" as const } };
  await expect(adapter.generate(request, new AbortController().signal)).resolves.toMatchObject({ response: [1, 2] });
  expect(resolveModelCapability(profile, model, "json_object", { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: request.reasoning, max_output_tokens: request.max_output_tokens })).toBe("unknown");
});
