import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  createProfileFromTemplate,
  createTokenPlanRegistration,
  ImmutableProviderRegistrySnapshot,
  listTokenPlanModelBindings,
  listTokenPlanReviewedModelDescriptors,
  parseTokenPlanOpenAiModelCatalog,
  ProviderConcurrencyRegistry,
  TOKEN_PLAN_ORIGIN,
  TokenPlanModelCatalogClient,
  TokenPlanTextAdapter,
  tokenPlanManualModelDescriptor,
  verifyModelJsonObjectCapability,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import { snapshotProviderHttpRequest } from "../src/node/http-transport.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpTransport,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";

const SNAPSHOT_ID = `provider_snapshot_${"8".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j80000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j80000000000000000000000" as const;
const fixture = JSON.parse(await readFile(
  new URL("./fixtures/token-plan-text.json", import.meta.url),
  "utf8",
)) as { readonly reasoning: unknown; readonly standard: unknown };

class Clock implements ProviderSemaphoreClock {
  now(): number {
    return 1_000;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }

  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class Http {
  readonly requests: ProviderHttpRequestInput[] = [];

  constructor(
    readonly responseBody: unknown,
    readonly status = 200,
    readonly responseHeaders: Readonly<Record<string, string>> = {},
  ) {}

  async request(
    input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    return {
      body: new TextEncoder().encode(JSON.stringify(this.responseBody)),
      headers: this.status === 429 ? { ...this.responseHeaders, "retry-after": "1" } : this.responseHeaders,
      status: this.status,
    };
  }
}

const baseProfile = createProfileFromTemplate({
  alias: "My Token Plan",
  profile_id: PROFILE_ID,
  template_id: "aliyun-token-plan-personal",
});
const PROFILE = withJsonObjectEvidence(safeProviderProfileV4Schema.parse({
  ...baseProfile,
  credential_ref: CREDENTIAL_REF,
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
}));
const MODEL = PROFILE.models.find(({ model_id }) => model_id === "qwen3.8-max")!;
const REQUEST: TextGenerationRequest = {
  correlation_id: "correlation_01j80000000000000000000000",
  max_output_tokens: 128,
  prompt: "Confirm the provider is ready.",
  response_format: "text",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: PROFILE.provider_id,
  },
  task_id: "task_01j80000000000000000000000",
  temperature: 0.2,
};

const UNUSED_VISION = {
  http: {
    async request(): Promise<ProviderHttpResponse> {
      throw new Error("Vision transport is outside this Text test");
    },
  } satisfies ProviderMediaHttpTransport,
  resources: {
    async resolve() {
      throw new Error("Vision resources are outside this Text test");
    },
  } satisfies DirectMediaResourceResolver,
};

function adapterFor(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}) {
  const clock = new Clock();
  const http = new Http(body, status, headers);
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
    vision: UNUSED_VISION,
  });
  const createText = registration.createText;
  if (createText === undefined) throw new TypeError("Missing Token Plan Text adapter");
  const adapter = createText(MODEL, {
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
  });
  return { adapter, http, registration };
}

function openAiCatalog(modelIds: readonly string[]) {
  return {
    data: modelIds.map((id) => ({ id, object: "model", owned_by: "system" })),
    object: "list",
  };
}

describe("Token Plan Text adapter", () => {
  it("rejects a function proposal before sending to the unrelated Token Plan route", async () => {
    const { adapter, http } = adapterFor(fixture.standard);
    await expect(adapter.generate({
      ...REQUEST, response_format: "json",
      function_proposal: { name: "onepix_propose", parameters: { type: "object" } },
    }, new AbortController().signal)).rejects.toThrow();
    expect(http.requests).toHaveLength(0);
  });

  it.each([["auto", undefined], ["fast", "low"], ["deep", "high"]] as const)("uses the Chat Completions effort contract for %s", async (mode, effort) => {
    const { adapter, http } = adapterFor(fixture.reasoning);
    const result = await adapter.generate({ ...REQUEST, reasoning: { schema_version: 1, mode } }, new AbortController().signal);
    expect(http.requests).toHaveLength(1);
    const body = JSON.parse(new TextDecoder().decode(http.requests[0]!.body));
    if (effort === undefined) expect(body).not.toHaveProperty("reasoning_effort");
    else expect(body).toHaveProperty("reasoning_effort", effort);
    expect(result.reasoning_effective).toMatchObject({ mode, effective: effort ?? "provider-default" });
  });

  it.each([
    ["length","truncated","response","length"],
    ["refusal","refused","content","refusal"],
    ["empty","empty","content","stop"],
    ["invalid-json","invalid_json","json","stop"],
    ["invalid-result","schema_rejected","schema","stop"],
    ["unknown-finish","invalid_response","response","unknown"],
    ["length-bad-counts","truncated","response","length"],
    ["refusal-bad-counts","refused","content","refusal"],
  ] as const)("carries bounded output evidence through the actual decoder failure (%s)",async(kind,classification,boundary,completion_reason)=>{
    const response=structuredClone(fixture.standard) as Record<string,any>;
    response.choices[0].message.content=kind==="empty"?"   ":kind==="invalid-json"?"木木":kind==="invalid-result"?'"private-valid-json-string"':"{\"ok\":true}";
    if(kind.startsWith("length"))response.choices[0].finish_reason="length";
    if(kind.startsWith("refusal"))response.choices[0].message.refusal="private-refusal-text";
    if(kind==="unknown-finish")response.choices[0].finish_reason="private-finish-value";
    if(kind.endsWith("bad-counts"))response.usage={prompt_tokens:-1,completion_tokens:8,total_tokens:7};
    const {adapter}=adapterFor(response),error=await adapter.generate({...REQUEST,response_format:"json"},new AbortController().signal).catch(error=>error);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(error.failure.output_diagnostic).toMatchObject({schema_version:1,classification,boundary,completion_reason,requested_output_tokens:REQUEST.max_output_tokens,response_bytes:new TextEncoder().encode(JSON.stringify(response)).byteLength,content_bytes:new TextEncoder().encode(response.choices[0].message.content).byteLength});
    if(kind.endsWith("bad-counts"))expect(error.failure.output_diagnostic.reported_tokens).toBeUndefined();
    expect(JSON.stringify(error)).not.toMatch(/private-refusal-text|private-finish-value|private-valid-json-string/);
  });

  it("retains actual UTF-8 content sizes on a valid JSON result",async()=>{
    const response=structuredClone(fixture.standard) as Record<string,any>,content=' \n{"ready":"木木"} \n';response.choices[0].message.content=content;
    const {adapter}=adapterFor(response),result=await adapter.generate({...REQUEST,response_format:"json"},new AbortController().signal);
    expect(result.response).toEqual({ready:"木木"});
    expect(result).toMatchObject({output_diagnostic:{boundary:"json",classification:"complete",completion_reason:"stop",content_bytes:new TextEncoder().encode(content).byteLength,response_bytes:new TextEncoder().encode(JSON.stringify(response)).byteLength}});
  });
  it("tests the credential with the authenticated model catalog instead of generation", async () => {
    const { http, registration } = adapterFor(openAiCatalog(["future-text-model"]));
    if (registration.connection.mode !== "remote-safe") throw new TypeError();

    await expect(registration.connection.probe(new AbortController().signal))
      .resolves.toBeUndefined();

    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      headers: { accept: "application/json" },
      method: "GET",
      operation: "read",
      origin: TOKEN_PLAN_ORIGIN,
      path: "/compatible-mode/v1/models",
    });
    expect(http.requests[0]).not.toHaveProperty("body");
    expect(http.requests[0]).not.toHaveProperty("query");
  });

  it("resolves an explicitly typed Token Plan model only after finding its exact ID in the authenticated catalog", async () => {
    const clock = new Clock();
    const http = new Http(openAiCatalog(["future-unclassified-id"]));
    const pending = tokenPlanManualModelDescriptor("future-unclassified-id", "text");
    const profile = { ...PROFILE, models: [pending] };
    const dependencies = {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as unknown as ProviderHttpTransport,
    };
    const buildRegistry = (configured: SafeProviderProfileV4, revision: number) => {
      const snapshot = createProviderConfigSnapshot({
        schema_version: 6, revision, defaults: {}, agent_defaults: {}, profiles: [configured],
      });
      const registration = createTokenPlanRegistration({
        ...dependencies, profile: configured, snapshot_id: snapshot.snapshot_id, vision: UNUSED_VISION,
      });
      return new ImmutableProviderRegistrySnapshot({
        ...dependencies,
        invocation_scopes_by_profile: { [PROFILE_ID]: ["agent-interactive", "direct"] },
        registrations: [registration],
        snapshot,
      });
    };
    const selection = { ...REQUEST.selection, model_id: pending.model_id };
    const pendingRegistry = buildRegistry(profile, 1);

    expect(() => pendingRegistry.resolveText(selection)).toThrow(ProviderOperationError);
    expect(http.requests).toEqual([]);

    const catalog = new TokenPlanModelCatalogClient(profile, {
      ...dependencies, snapshot_id: pendingRegistry.snapshot_id,
    });
    const refreshed = await catalog.refreshModels(new AbortController().signal);
    const discovered = refreshed.find(({ model_id }) => model_id === pending.model_id)!;
    expect(discovered).toMatchObject({ catalog_status: "available", capabilities: ["text"], verified: true });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({ method: "GET", path: "/compatible-mode/v1/models" });

    const discoveredRegistry = buildRegistry({ ...profile, models: [discovered] }, 2);
    expect(discoveredRegistry.resolveText(selection)).toBeInstanceOf(TokenPlanTextAdapter);
  });

  it("does not submit a capability probe for a pending Token Plan profile", async () => {
    const clock = new Clock();
    const http = new Http(fixture.standard);
    const profile = { ...baseProfile, credential_ref: CREDENTIAL_REF };

    const result = await verifyModelJsonObjectCapability(profile, profile.models[0]!, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as unknown as ProviderHttpTransport,
      snapshot_id: SNAPSHOT_ID,
    }, new AbortController().signal);

    expect(result).toMatchObject({ state: "unknown", reason: "protocol-unavailable" });
    expect(http.requests).toEqual([]);
  });

  it("accepts a model catalog that repeats the same ID", async () => {
    const { registration } = adapterFor(openAiCatalog([
      "catalog-alpha",
      "catalog-alpha",
    ]));
    if (registration.connection.mode !== "remote-safe") throw new TypeError();

    await expect(registration.connection.probe(new AbortController().signal)).resolves.toBeUndefined();
  });

  it("rejects the unrelated DashScope paged schema on the Token Plan host", async () => {
    const { registration } = adapterFor({
      output: { models: [], page_no: 1, page_size: 100, total: 0 },
      success: true,
    });
    if (registration.connection.mode !== "remote-safe") throw new TypeError();

    await expect(registration.connection.probe(new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
  });

  it("does not retry the credential catalog probe after an upstream failure", async () => {
    const { http, registration } = adapterFor(openAiCatalog(["catalog-alpha"]), 503);
    if (registration.connection.mode !== "remote-safe") throw new TypeError();

    await expect(registration.connection.probe(new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "UPSTREAM_UNAVAILABLE" } });
    expect(http.requests).toHaveLength(1);
  });

  it("registers all reviewed Text models without construction-time I/O", () => {
    const { http, registration } = adapterFor(fixture.standard);

    expect(registration.models
      .filter(({ capabilities }) => capabilities.includes("text"))
      .map(({ model_id }) => model_id))
      .toEqual(listTokenPlanModelBindings()
        .filter(({ capabilities }) => capabilities.includes("text"))
        .map(({ model_id }) => model_id));
    expect(registration.descriptor).toMatchObject({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      capabilities: [
        "text",
        "vision",
        "image",
        "video",
        "speech",
        "transcription",
      ],
      provider_id: "aliyun-token-plan",
      transport_kinds: ["https"],
    });
    expect(http.requests).toHaveLength(0);
  });

  it("maps the fixed Chat Completions request and Bearer credential lease", async () => {
    const { adapter, http } = adapterFor(fixture.standard);

    await expect(adapter.generate(REQUEST, new AbortController().signal))
      .resolves.toEqual({
        adapter: { id: "aliyun-token-plan", version: "1.0.0" },
        diagnostics: [],
        reported_model_id: MODEL.model_id,
        response: "Token Plan ready.",
        response_format: "text",
        usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
      });

    expect(http.requests[0]).toMatchObject({
      credential: {
        credential_ref: CREDENTIAL_REF,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: PROFILE_ID,
          provider_id: "aliyun-token-plan",
        },
      },
      headers: { accept: "application/json", "content-type": "application/json" },
      method: "POST",
      operation: "non-idempotent-submit",
      redirectPolicy: "reject",
    });
    expect(http.requests[0] !== undefined && "target" in http.requests[0]
      ? http.requests[0].target.href
      : undefined).toBe(
      `${TOKEN_PLAN_ORIGIN}/compatible-mode/v1/chat/completions`,
    );
    expect(snapshotProviderHttpRequest(http.requests[0]!)).toMatchObject({
      method: "POST",
      origin: TOKEN_PLAN_ORIGIN,
      path: "/compatible-mode/v1/chat/completions",
    });
    const body = JSON.parse(new TextDecoder().decode(http.requests[0]?.body));
    expect(body).toEqual({
      max_completion_tokens: 128,
      messages: [{ content: REQUEST.prompt, role: "user" }],
      model: "qwen3.8-max",
      n: 1,
      stream: false,
      temperature: 0.2,
    });
    expect(body).not.toHaveProperty("enable_thinking");
  });

  it("accepts the documented reasoning response without exposing reasoning text", async () => {
    const deepSeek = PROFILE.models.find(
      ({ model_id }) => model_id === "deepseek-v4-pro-0813",
    )!;
    const clock = new Clock();
    const http = new Http(fixture.reasoning);
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createTokenPlanRegistration({
      clock,
      concurrency,
      http: http as unknown as ProviderHttpTransport,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
      vision: UNUSED_VISION,
    });
    const adapter = registration.createText!(deepSeek, {
      concurrency,
      http: http as unknown as ProviderHttpTransport,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    });

    const result = await adapter.generate({
      ...REQUEST,
      selection: { ...REQUEST.selection, model_id: deepSeek.model_id },
    }, new AbortController().signal);

    expect(result).toMatchObject({
      response: "9.9 is greater.",
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    expect(JSON.stringify(result)).not.toContain("Compare the tenths");
  });

  it.each([
    '{"ready":true}',
    '```json\n{"ready":true}\n```',
    '\uFEFF```json\n{"ready":true}\n```',
    '\uFEFF{"ready":true}',
  ])("maps completed JSON presentation %j through the strict result contract", async (content) => {
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message.content = content;
    const { adapter, http } = adapterFor(response);

    await expect(adapter.generate(
      { ...REQUEST, response_format: "json" },
      new AbortController().signal,
    )).resolves.toMatchObject({ response: { ready: true }, response_format: "json" });
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body)))
      .toMatchObject({
        response_format: { type: "json_object" },
      });
  });

  it.each(["text", "json"] as const)("accepts documented null audio and tool fields in a %s reply", async response_format => {
    // Alibaba's Chat response may explicitly include these absent modalities.
    // https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions/
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message = {
      role: "assistant", content: response_format === "json" ? '{"ready":true}' : "Token Plan ready.",
      audio: null, function_call: null, tool_calls: null,
    };
    const { adapter } = adapterFor(response);
    await expect(adapter.generate({ ...REQUEST, response_format }, new AbortController().signal))
      .resolves.toEqual({
        adapter: { id: "aliyun-token-plan", version: "1.0.0" }, diagnostics: [], response_format,
        reported_model_id: response.model,
        response: response_format === "json" ? { ready: true } : "Token Plan ready.",
        ...(response_format === "json" ? {output_diagnostic:{schema_version:1,boundary:"json",classification:"complete",completion_reason:"stop",requested_output_tokens:128,content_bytes:14,response_bytes:new TextEncoder().encode(JSON.stringify(response)).byteLength,reported_tokens:{input_tokens:6,output_tokens:4,total_tokens:10}}} : {}),
        usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
      });
  });

  it.each([
    ["audio", { data: "unrequested audio" }],
    ["function_call", { name: "unrequested", arguments: "{}" }],
    ["tool_calls", [{ id: "unrequested", type: "function", function: { name: "execute", arguments: "{}" } }]],
  ])("rejects non-null %s data in a text-only reply", async (field, value) => {
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message[field as string] = value;
    const { adapter } = adapterFor(response);
    await expect(adapter.generate(REQUEST, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });
  });

  it.each([
    ["service tier", (response: Record<string, any>) => { response.service_tier = "default"; }],
    ["fingerprint", (response: Record<string, any>) => { response.system_fingerprint = "fp_synthetic"; }],
    ["annotations", (response: Record<string, any>) => { response.choices[0].message.annotations = []; }],
    ["empty tools", (response: Record<string, any>) => { response.choices[0].message.tool_calls = []; }],
    ["null reasoning", (response: Record<string, any>) => { response.choices[0].message.reasoning_content = null; }],
    ["empty refusal", (response: Record<string, any>) => { response.choices[0].message.refusal = ""; }],
    ["null usage", (response: Record<string, any>) => { response.usage = null; }],
    ["null prompt details", (response: Record<string, any>) => { response.usage.prompt_tokens_details = null; }],
    ["prediction counters", (response: Record<string, any>) => { response.usage.completion_tokens_details = { accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 }; }],
    ["cache counters", (response: Record<string, any>) => { response.usage.prompt_cache_hit_tokens = 0; }],
    ["vendor metadata", (response: Record<string, any>) => { response.vendor_metadata = { source: "synthetic" }; }],
  ])("projects harmless %s metadata without rejecting valid structured planning output", async (_label, change) => {
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message.content = '{"ready":true}'; change(response);
    const { adapter } = adapterFor(response);
    const result = await adapter.generate({ ...REQUEST, response_format: "json" }, new AbortController().signal);
    expect(result.response).toEqual({ ready: true });
    expect(Object.keys(result).sort()).toEqual((response.usage == null ? ["adapter", "diagnostics", "output_diagnostic", "reported_model_id", "response", "response_format"] : ["adapter", "diagnostics", "output_diagnostic", "reported_model_id", "response", "response_format", "usage"]).sort());
  });

  it("retains the receipt model while omitting unusable usage",async()=>{
    const response=structuredClone(fixture.standard) as Record<string, any>;response.model="chat-serving-release";response.usage.total_tokens=100;
    const result=await adapterFor(response).adapter.generate(REQUEST,new AbortController().signal);
    expect(result).toHaveProperty("reported_model_id","chat-serving-release");
    expect(result).not.toHaveProperty("usage");
  });

  it.each([
    ["refusal", (response: Record<string, any>) => { response.choices[0].message.refusal = "Cannot comply"; }],
    ["truncated", (response: Record<string, any>) => { response.choices[0].finish_reason = "length"; }],
    ["prototype metadata", (response: Record<string, any>) => { response.vendor_metadata = JSON.parse('{"__proto__":{"polluted":true}}'); }],
  ])("continues to reject %s when projecting external metadata", async (_label, change) => {
    const response = structuredClone(fixture.standard) as Record<string, any>; change(response);
    const { adapter } = adapterFor(response);
    await expect(adapter.generate(REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });
  });

  it.each([
    ["truncated reply", "provider_output_incomplete", (response: Record<string, any>) => { response.choices[0].finish_reason = "length"; }],
    ["thinking-only truncated reply", "provider_output_incomplete", (response: Record<string, any>) => { response.choices[0].finish_reason = "length"; response.choices[0].message.content = null; }],
    ["explicit refusal", "provider_output_rejected", (response: Record<string, any>) => { response.choices[0].message.refusal = "private-provider-output"; response.choices[0].message.content = null; }],
    ["content filter", "provider_output_rejected", (response: Record<string, any>) => { response.choices[0].finish_reason = "content_filter"; response.choices[0].message.content = null; }],
    ["invalid message contract", "provider_response_contract_invalid", (response: Record<string, any>) => { response.choices[0].message.role = "user"; }],
    ["unknown finish reason", "provider_response_contract_invalid", (response: Record<string, any>) => { response.choices[0].finish_reason = "private-provider-output"; }],
    ["invalid JSON content", "provider_json_content_invalid", (response: Record<string, any>) => { response.choices[0].message.content = '{"private-provider-output":'; }],
    ["prose before JSON fence", "provider_json_content_invalid", (response: Record<string, any>) => { response.choices[0].message.content = 'private-provider-output\n```json\n{}\n```'; }],
    ["nested prototype JSON", "provider_json_content_invalid", (response: Record<string, any>) => { response.choices[0].message.content = '```json\n{"private-provider-output":{"constructor":{}}}\n```'; }],
  ])("keeps finite content-free decoder diagnostics for %s", async (_label, detail, change) => {
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message.content = '{"private-provider-output":true}';
    change(response);
    const { adapter, http } = adapterFor(response, 200, { "x-synthetic-note": "private-header-value" });
    const error: unknown = await adapter.generate({ ...REQUEST, prompt: "private-prompt-value", response_format: "json" }, new AbortController().signal).catch((value: unknown) => value);

    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(error).toMatchObject({ failure: { code: "OUTPUT_INVALID", detail, phase: "decode", retryable: false } });
    expect(http.requests).toHaveLength(1);
    const visibleError = `${String(error)} ${JSON.stringify(error)}`;
    for (const privateValue of ["private-provider-output", "private-header-value", "private-prompt-value"]) {
      expect(visibleError).not.toContain(privateValue);
    }
  });

  it("uses bound proof for JSON Object output of an arbitrary discovered model with text-only hints", async () => {
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify(openAiCatalog(["deepseek-v4.1-flash-1017"]))));
    const profile = withJsonObjectEvidence({ ...PROFILE, models });
    const model = profile.models.find(candidate => candidate.model_id === "deepseek-v4.1-flash-1017")!;
    const clock = new Clock();
    const http = new Http({ created: 1792627200, id: "chatcmpl-deepseek-1017", model: model.model_id, object: "chat.completion",
      choices: [{ finish_reason: "stop", index: 0, message: { content: '{"ready":true}', role: "assistant" } }],
    });
    const adapter = new TokenPlanTextAdapter(profile, model, {
      clock, concurrency: new ProviderConcurrencyRegistry(clock), http, snapshot_id: SNAPSHOT_ID,
    });

    const result = await adapter.generate({ ...REQUEST, prompt: "Return a JSON object.", response_format: "json",
      selection: { ...REQUEST.selection, model_id: model.model_id },
    }, new AbortController().signal);

    expect(result.response).toEqual({ ready: true });
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body))).toMatchObject({
      model: "deepseek-v4.1-flash-1017", response_format: { type: "json_object" },
    });
  });

  it("reports an unsupported JSON selection as a configure failure before dispatch", async () => {
    const selected = { ...MODEL, model_id: "auto", output_modalities: ["text" as const] };
    const profile = { ...PROFILE, models: [selected] };
    const clock = new Clock();
    const http = new Http(fixture.standard);
    const adapter = new TokenPlanTextAdapter(profile, selected, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });

    await expect(adapter.generate({
      ...REQUEST,
      response_format: "json",
      selection: { ...REQUEST.selection, model_id: "auto" },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: {
        code: "CONFIG_INVALID",
        model_id: "auto",
        phase: "configure",
        retryable: false,
      },
    });
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i safely", async (status, code, retryable) => {
    const { adapter } = adapterFor({ authorization: "Bearer hidden" }, status);
    const error = await adapter.generate(REQUEST, new AbortController().signal).then(
      () => undefined,
      (value: unknown) => value,
    );

    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(error).toMatchObject({ failure: { code, retryable } });
    expect(JSON.stringify(error)).not.toContain("Bearer hidden");
  });

  it("rejects a forged endpoint before credential acquisition", () => {
    const clock = new Clock();
    const http = new Http(fixture.standard);
    const concurrency = new ProviderConcurrencyRegistry(clock);

    expect(() => createTokenPlanRegistration({
      clock,
      concurrency,
      http,
      profile: {
        ...PROFILE,
        endpoint: { ...PROFILE.endpoint, origin: "https://example.invalid" },
      } as unknown as SafeProviderProfileV4,
      snapshot_id: SNAPSHOT_ID,
      vision: UNUSED_VISION,
    })).toThrowError(new TypeError("Token Plan registration is invalid"));
    expect(http.requests).toHaveLength(0);
  });

  it("rejects duplicate-key and oversized provider JSON", async () => {
    const clock = new Clock();
    const responses = [
      new TextEncoder().encode('{"choices":[],"choices":[]}'),
      new Uint8Array(1024 * 1024 + 1),
    ];
    for (const body of responses) {
      const http = {
        async request(): Promise<ProviderHttpResponse> {
          return { body, headers: {}, status: 200 };
        },
      };
      const concurrency = new ProviderConcurrencyRegistry(clock);
      const registration = createTokenPlanRegistration({
        clock,
        concurrency,
        http: http as unknown as ProviderHttpTransport,
        profile: PROFILE,
        snapshot_id: SNAPSHOT_ID,
        vision: UNUSED_VISION,
      });
      const adapter = registration.createText!(MODEL, {
        concurrency,
        http: http as unknown as ProviderHttpTransport,
        profile: PROFILE,
        snapshot_id: SNAPSHOT_ID,
      });
      await expect(adapter.generate(REQUEST, new AbortController().signal))
        .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
    }
  });
});

it("passes 429 quota evidence from Token Plan chat without exposing the request ID", async () => {
  const { adapter, http } = adapterFor({
    code: "Throttling.AllocationQuota", request_id: "6d213b00-55df-4b43-914e-9636b4df7361",
  }, 429);
  await expect(adapter.generate(REQUEST, new AbortController().signal)).rejects.toMatchObject({
    failure: { code: "RATE_LIMITED", model_id: MODEL.model_id, retryable: false, retry_after_ms: 1_000,
      rate_limit_diagnostic: { reason: "quota", request_id_hash: "5f4f32bc5063" } },
  });
  expect(http.requests).toHaveLength(1);
});

it("classifies an explicit Token Plan chat context-window rejection", async () => {
  const { adapter, http } = adapterFor({ error: { code: "context_length_exceeded", message: "private prompt" } }, 400);
  await expect(adapter.generate(REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", detail: "context_window_exceeded", retryable: false } });
  expect(http.requests).toHaveLength(1);
});
