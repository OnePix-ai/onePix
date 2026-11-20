import { agentPlanImageParameterValidator } from "../src/ark-agent-plan/image-contracts.js";
import { describe, expect, it } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  type ImageGenerationRequest,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  arkAgentPlanManualModelDescriptor,
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  directMediaMaterializedResultSchema,
  ProviderConcurrencyRegistry,
  readArkImageSubmitRejection,
  SeedreamImageAdapter,
  type DirectMediaResolvedResource,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  type ProviderHttpResponse,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";

const ADAPTER = { id: "volcengine-agent-plan", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedream-5-0-pro";
const MODEL_VERSION = "2026-10-27";
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const PARAMETERS = createDirectMediaParameterValidator({ output_format: { default: "png", kind: "enum", values: ["png", "jpeg"] }, watermark: { default: false, kind: "boolean" } });

const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["image"],
  input_modalities: ["text", "image"],
  model_id: MODEL_ID,
  output_modalities: ["image"],
  parameter_schema: PARAMETERS.parameter_schema,
  provider_id: "volcengine-agent-plan",
  verified: true,
  version: MODEL_VERSION,
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER,
  alias: "volcengine-agent-plan",
  config: { base_path: "/api/plan/v3" },
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "Volcengine Ark",
  enabled: true,
  endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 100,
    idle_timeout_ms: 100,
    max_attempts: 4,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 100,
    total_timeout_ms: 1_000,
  },
  models: [MODEL],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "volcengine-agent-plan",
  result_origins: [],
  template_id: "volcengine-agent-plan",
  template_version: 1,
};

const REQUEST = imageGenerationRequestSchema.parse({
  correlation_id: CORRELATION_ID,
  height: 1080,
  inputs: [],
  parameters: { output_format: "png", watermark: true },
  prompt: "ink landscape",
  selection: {
    model_id: MODEL_ID,
    profile_id: PROFILE.profile_id,
    provider_id: PROFILE.provider_id,
  },
  task_id: TASK_ID,
  width: 1920,
});

const MATERIALIZED = directMediaMaterializedResultSchema.parse({
  artifact: {
    digest: "f".repeat(64),
    id: "art_01j00000000000000000000000",
    kind: "image",
    schema_version: 1,
    task_id: TASK_ID,
  },
  height: 768,
  kind: "image",
  mime_type: "image/png",
  task_id: TASK_ID,
  width: 1365,
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #next = 1;

  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  fireNext(): void {
    const timer = this.timers.entries().next().value as [number, () => void] | undefined;
    if (timer === undefined) throw new Error("Expected timer");
    timer[1]();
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

function binding(sourceModel = MODEL, overrides: Record<string, unknown> = {}) {
  return createDirectMediaModelBinding({
    model: sourceModel,
    parameters: PARAMETERS,
    profile_id: PROFILE.profile_id,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: sourceModel.model_id,
      model_version: sourceModel.version,
      operation: "ark-image",
      output_policy: "base64-only",
      protocol: "ark-agent-plan-image-v3-sync",
      provider_id: sourceModel.provider_id,
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
      ...overrides,
    } as never),
  });
}

function resource(index: number) {
  return {
    digest: index.toString(16).padStart(64, "0"),
    id: `res_01j000000000000000000000${index.toString(36).padStart(2, "0")}`,
    schema_version: 1 as const,
    task_id: TASK_ID,
  };
}

function requestWithInputs(count: number, parameters: ImageGenerationRequest["parameters"] = REQUEST.parameters) {
  return imageGenerationRequestSchema.parse({
    ...REQUEST,
    inputs: Array.from({ length: count }, (_value, index) => ({
      kind: "reference_image",
      resource: resource(index),
    })),
    parameters,
  });
}

function resolvedImage(index: number): { readonly bytes: Uint8Array; readonly resolved: DirectMediaResolvedResource } {
  const bytes = new TextEncoder().encode(`seedream-image-${index}`);
  const contentType = index % 2 === 0 ? "image/png" : "image/jpeg";
  const filename = `reference-${index}.${contentType === "image/png" ? "png" : "jpg"}`;
  const grant = mediaBoundary.grantIssuer.issue({
    byte_length: bytes.byteLength,
    content_type: contentType,
    filename,
    kind: "image",
    async *open() { yield bytes; },
  });
  return { bytes, resolved: { content_type: contentType, filename, grant, size: bytes.byteLength } };
}

function resourceResolver() {
  const calls: Array<{ readonly expected_kind: string; readonly id: string; readonly task_id: string }> = [];
  const resources: DirectMediaResourceResolver = {
    async resolve(input) {
      calls.push({ expected_kind: input.expected_kind, id: input.resource.id, task_id: input.task_id });
      return resolvedImage(Number.parseInt(input.resource.id.slice(-2), 36)).resolved;
    },
  };
  return { calls, resources };
}

function materializer() {
  const calls: Array<Parameters<DirectMediaResultMaterializer["materialize"]>[0]> = [];
  const value: DirectMediaResultMaterializer = {
    async materialize(input) { calls.push(input); return MATERIALIZED; },
  };
  return { calls, value };
}

function reply(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ProviderHttpResponse {
  return { body: new TextEncoder().encode(JSON.stringify(body)), headers, status };
}

function imageReply(base64 = PNG_BASE64): ProviderHttpResponse {
  return reply({ created: 1_775_000_000, data: [{ b64_json: base64, size: "1920x1080" }], model: MODEL_ID });
}

function adapterFor(http: ProviderMediaHttpTransport, options: {
  readonly clock?: ManualClock;
  readonly concurrency?: ProviderConcurrencyRegistry;
  readonly materializer?: DirectMediaResultMaterializer;
  readonly model?: ModelDescriptor;
  readonly profile?: SafeProviderProfileV4;
  readonly protocol?: ReturnType<typeof binding>;
  readonly resources?: DirectMediaResourceResolver;
} = {}) {
  const clock = options.clock ?? new ManualClock();
  const resourceState = resourceResolver();
  const materializerState = materializer();
  const adapter = new SeedreamImageAdapter(
    options.profile ?? PROFILE,
    options.model ?? MODEL,
    options.protocol ?? binding(),
    {
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      materializer: options.materializer ?? materializerState.value,
      media: http,
      resources: options.resources ?? resourceState.resources,
      snapshot_id: SNAPSHOT_ID,
    },
  );
  return { adapter, clock, materializerState, resourceState };
}

async function expectFailure(promise: Promise<unknown>, code: string, retryable: boolean): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, retryable } });
  return error as ProviderOperationError;
}

describe("Agent Plan image", () => {
  it.each([
    [400,"InvalidParameter","invalid_request","UPSTREAM_REJECTED",false,"invalid_parameter"],
    [404,"ModelNotOpen","invalid_request","UPSTREAM_REJECTED",false,"model_not_open"],
    [400,"InputImageSensitiveContentDetected","content_policy","UPSTREAM_REJECTED",false,"unknown"],
    [400,"OutputImageSensitiveContentDetected.PolicyViolation","content_policy","UPSTREAM_REJECTED",false,"unknown"],
    [403,"UnrecognizedPrivateCode","permission","PERMISSION_DENIED",false,"unknown"],
    [429,"UnrecognizedPrivateCode","quota","RATE_LIMITED",true,"unknown"],
    [404,"InvalidEndpointOrModel.NotFound","invalid_request","UPSTREAM_REJECTED",false,"model_not_found"],
    [404,"InvalidEndpointOrModel.ModelIDAccessDisabled","invalid_request","UPSTREAM_REJECTED",false,"model_access_disabled"],
    [404,"UnsupportedModel","invalid_request","UPSTREAM_REJECTED",false,"unsupported_model"],
    [400,"InvalidEndpoint.ClosedEndpoint","invalid_request","UPSTREAM_REJECTED",false,"endpoint_closed"],
    [400,"InvalidParameter.UnsupportedParameter","invalid_request","UPSTREAM_REJECTED",false,"unsupported_parameter"],
    [400,"InputImageSensitiveContentDetected.PrivacyInformation","content_policy","UPSTREAM_REJECTED",false,"input_image_privacy"],
    [400,"InvalidParameter.private-secret","invalid_request","UPSTREAM_REJECTED",false,"unknown"],
  ] as const)("classifies received HTTP %s %s without retaining provider prose",async(status,code,category,failureCode,retryable,reason)=>{
    const http=new ScriptedMediaHttp(reply({error:{code,message:"sk-private-response https://private.example/prompt"},request_id:"private-request"},status,{authorization:"Bearer private-header"}));
    const state=adapterFor(http),error=await expectFailure(state.adapter.generate(REQUEST,new AbortController().signal),failureCode,retryable);
    expect(error.failure).toMatchObject({phase:"submit",detail:`ARK_IMAGE_SUBMIT_REJECTION:${status}:${category}:${reason}`});
    expect(readArkImageSubmitRejection(error,REQUEST)).toMatchObject({kind:"ark-image-submit-rejection",http_status:status,failure_class:category});
    expect(readArkImageSubmitRejection(new ProviderOperationError(error.failure),REQUEST)).toBeUndefined();
    expect(readArkImageSubmitRejection(error,{...REQUEST,prompt:REQUEST.prompt+" changed"})).toBeUndefined();
    expect(JSON.stringify(error)).not.toMatch(/sk-private|private\.example|private-header|UnrecognizedPrivateCode/);
    expect(JSON.stringify(error)).not.toContain(code);
    expect(http.requests).toHaveLength(1);expect(state.materializerState.calls).toHaveLength(0);
  });

  it.each(["cancel", "deadline"] as const)("retains uncertainty when a received refusal loses the %s race", async mode => {
    const controller = new AbortController(), clock = new ManualClock();
    const http = new ScriptedMediaHttp(async () => {
      if (mode === "cancel") controller.abort();
      else clock.nowMs = PROFILE.limits.total_timeout_ms;
      return reply({error:{code:"InvalidParameter"}},400);
    });
    const state = adapterFor(http,{clock});
    const error = await expectFailure(state.adapter.generate(REQUEST,controller.signal),mode==="cancel"?"CANCELLED":"TIMEOUT",mode!=="cancel");
    expect(readArkImageSubmitRejection(error,REQUEST)).toBeUndefined();
    expect(http.requests).toHaveLength(1);
    expect(state.materializerState.calls).toHaveLength(0);
  });

  it("passes a multi-megabyte provider image through response decoding", async () => {
    const data = "AQID".repeat(1_500_000);
    const http = new ScriptedMediaHttp(reply({ created: 1, model: MODEL_ID, data: [{ b64_json: data }] }));
    const state = adapterFor(http);
    await expect(state.adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({ adapter: ADAPTER });
    expect(state.materializerState.calls[0]!.source).toEqual({ kind: "base64", data });
  });
  it("uses the exact manually classified image ID on the Plan image API", async () => {
    const model = arkAgentPlanManualModelDescriptor("custom-plan-image", "image");
    const http = new ScriptedMediaHttp(reply({ created: 1, model: model.model_id, data: [{ b64_json: PNG_BASE64 }] }));
    const { adapter } = adapterFor(http, { model, profile: { ...PROFILE, models: [model] }, protocol: binding(model) });
    const selection = { ...REQUEST.selection, model_id: model.model_id };
    await expect(adapter.generate({ ...REQUEST, selection }, new AbortController().signal)).resolves.toMatchObject({ adapter: ADAPTER });
    expect(http.requests[0]).toMatchObject({ path: "/api/plan/v3/images/generations", json: { model: model.model_id, response_format: "b64_json" } });
  });

  it("exports the pinned parameter contract", () => {
    expect(agentPlanImageParameterValidator.parameter_schema).toEqual(PARAMETERS.parameter_schema);
  });
  it.each([
    ["doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-260628"],
    ["doubao-seedream-5.0-flash", "doubao-seedream-5-0-flash-260915"],
    ["doubao-seedream-5.0-pro", "doubao-seedream-5-0-pro-260628"],
    ["doubao-seedream-5.5", "doubao-seedream-5-5-261028"],
  ])("accepts the known backend version for %s", async (modelId, backend) => {
    const model = { ...MODEL, model_id: modelId! };
    const http = new ScriptedMediaHttp(reply({ created: 1, model: backend, data: [{ b64_json: PNG_BASE64 }] }));
    const state = adapterFor(http, { model, profile: { ...PROFILE, models: [model] }, protocol: binding(model) });
    await expect(state.adapter.generate({ ...REQUEST, selection: { ...REQUEST.selection, model_id: modelId! } }, new AbortController().signal)).resolves.toMatchObject({ adapter: ADAPTER });
    expect(http.requests[0]?.json).toMatchObject({ model: modelId });
  });
  it.each(["doubao-seedream-5-0-pro", "doubao-seedream-5.0-flash"])("pins dedicated request and inline materialization for %s", async (modelId) => {
    const model = { ...MODEL, model_id: modelId };
    const profile = { ...PROFILE, models: [model] };
    const http = new ScriptedMediaHttp(reply({ created: 1, model: modelId, data: [{ b64_json: PNG_BASE64, output_format: "png" }], usage: { input_images: 0, generated_images: 1, output_tokens: 1, total_tokens: 1 } }));
    const state = adapterFor(http, { model, profile, protocol: binding(model) });
    const result = await state.adapter.generate({ ...REQUEST, selection: { ...REQUEST.selection, model_id: modelId } }, new AbortController().signal);
    expect(result.adapter).toEqual(ADAPTER);
    expect(http.requests[0]).toMatchObject({ origin: "https://ark.cn-beijing.volces.com", path: "/api/plan/v3/images/generations", redirectPolicy: "reject", credential: { purpose: { provider_id: "volcengine-agent-plan" } }, json: { model: modelId, response_format: "b64_json", output_format: "png", size: "1920x1080" } });
    expect(http.requests[0]!.json).not.toHaveProperty("guidance_scale");
    expect(http.requests[0]!.json).not.toHaveProperty("sequential_image_generation");
    expect(http.requests[0]!.json).not.toHaveProperty("stream");
    expect(state.materializerState.calls[0]!.source).toEqual({ kind: "base64", data: PNG_BASE64 });
  });
  it("decodes the image independent of optional statistics but rejects an explicit item failure", async () => {
    const data = { b64_json: PNG_BASE64, size: "adaptive" };
    const ok = adapterFor(new ScriptedMediaHttp(reply({ usage: {input_images: 0}, data: [data] })));
    await expect(ok.adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({artifact: MATERIALIZED.artifact});
    const failed = adapterFor(new ScriptedMediaHttp(reply({data: [{...data, error: {code: "rejected"}}]})));
    await expectFailure(failed.adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
  });
  it("rejects legacy parameters before submission", async () => {
    const http = new ScriptedMediaHttp();
    await expectFailure(adapterFor(http).adapter.generate({ ...REQUEST, parameters: { guidance_scale: 1 } }, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });
  it("allows ten references and rejects eleven before resolving", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const state = adapterFor(http);
    await state.adapter.generate(requestWithInputs(10), new AbortController().signal);
    expect(state.resourceState.calls).toHaveLength(10);
    await expectFailure(state.adapter.generate(requestWithInputs(11), new AbortController().signal), "CONFIG_INVALID", false);
    expect(state.resourceState.calls).toHaveLength(10);
  });
  it.each([{ width: 512, height: 512 }, { width: 4096, height: 4096 }, { width: 16384, height: 64 }])("rejects unsupported dimensions %j", async (size) => {
    await expectFailure(adapterFor(new ScriptedMediaHttp()).adapter.generate({ ...REQUEST, ...size }, new AbortController().signal), "CONFIG_INVALID", false);
  });
  it.each(["https://evil.example", "https://ark.cn-beijing.volces.com.evil.example"])("rejects origin %s", (origin) => {
    expect(() => adapterFor(new ScriptedMediaHttp(), { profile: { ...PROFILE, endpoint: { kind: "https", proxy: null, origin } } })).toThrow();
  });
  it("rejects ordinary protocol and path", () => {
    expect(() => adapterFor(new ScriptedMediaHttp(), { protocol: binding(MODEL, { protocol: "ark-image-v3-sync" }) })).toThrow();
    expect(() => adapterFor(new ScriptedMediaHttp(), { profile: { ...PROFILE, config: { base_path: "/api/v3" } } })).toThrow();
  });
  it("rejects URL-only output without download", async () => {
    const body = { created: 1, model: MODEL_ID, data: [{ url: "https://evil.example/a.png" }] };
    const state = adapterFor(new ScriptedMediaHttp(reply(body)));
    await expectFailure(state.adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(state.materializerState.calls).toHaveLength(0);
  });
  it.each([
    ["release", "provider-routed-image-v4", "provider-routed-image-v4"],
    ["absent", undefined, undefined],
    ["unusable", { opaque: true }, undefined],
  ] as const)("accepts valid images with %s reported model metadata", async (_label, model, expected) => {
    const body = { created: 1, model, data: [{ b64_json: PNG_BASE64 }] };
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply(body)));
    const result = await adapter.generate(REQUEST, new AbortController().signal);
    expect(result.artifact.kind).toBe("image");
    expect(Reflect.get(result, "reported_model_id")).toBe(expected);
  });

  it("honors pre-aborted cancellation", async () => {
    const abort = new AbortController(); abort.abort();
    await expectFailure(adapterFor(new ScriptedMediaHttp()).adapter.generate(REQUEST, abort.signal), "CANCELLED", false);
  });
});
