import { agentPlanVideoParameterValidator } from "../src/ark-agent-plan/video-contracts.js";
import { arkAgentPlanProductionModel } from "../src/ark-agent-plan/production-capability.js";
import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";
import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  videoGenerationRequestSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  arkAgentPlanManualModelDescriptor,
  createDirectMediaModelBinding,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  createProfileFromTemplate,
  assertProfileMatchesTemplate,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  ProviderConcurrencyRegistry,
  SeedanceVideoAdapter,
  readArkVideoRateLimitRejection,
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

const ADAPTER = { id: "volcengine-agent-plan", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedance-2.5";
const VERSION = "2026-10-27";
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;

const PARAMETERS = agentPlanVideoParameterValidator(MODEL_ID);

const MODEL: ModelDescriptor = {
  adapter: ADAPTER, capabilities: ["video"], input_modalities: ["text", "image", "video", "audio"],
  model_id: MODEL_ID, output_modalities: ["video"], parameter_schema: PARAMETERS.parameter_schema,
  provider_id: "volcengine-agent-plan", verified: true, version: VERSION,
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER, alias: "volcengine-agent-plan", config: {base_path:"/api/plan/v3"},
  credential_kind: "bearer", credential_ref: CREDENTIAL_REF,
  display_name: "火山方舟 Agent Plan", enabled: true,
  endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
  limits: { concurrency: 2, connect_timeout_ms: 100, first_byte_timeout_ms: 100, idle_timeout_ms: 100,
    max_attempts: 2, retry_base_delay_ms: 1, retry_max_delay_ms: 10, total_timeout_ms: 1_000 },
  models: [MODEL], profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "volcengine-agent-plan", result_origins: [],
  template_id: "volcengine-agent-plan", template_version: 1,
};

function binding(model = MODEL, overrides: Record<string, unknown> = {}) {
  const manual = model.catalog_status === "available";
  return createDirectMediaModelBinding({
    model, parameters: agentPlanVideoParameterValidator(model.model_id, manual), profile_id: PROFILE.profile_id,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER, capability: "video", input_roles: manual ? ["first_frame"] : ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"],
      model_id: model.model_id, model_version: model.version, operation: "ark-video",
      output_policy: "ark-managed", protocol: "ark-agent-plan-video-v3-async", provider_id: model.provider_id,
      submission: "async-task", supports_cancel: true, version: "1.0.0", ...overrides,
    } as never),
  });
}

function snapshot(profile = PROFILE): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: { video: {
      model_id: profile.models.find(model=>model.capabilities.includes("video"))!.model_id,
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
function succeeded(url = "https://result-01.tos-cn-beijing.volces.com/video.mp4?X-Tos-Signature=secret", modelId = MODEL_ID) {
  return response({ content: { video_url: url }, created_at: 1, duration: 5, framespersecond: 24,
    generate_audio: false, id: "cgt-1", model: modelId, ratio: "16:9", resolution: "720p", seed: 42,
    status: "succeeded", updated_at: 2, usage: { completion_tokens: 1000, total_tokens: 1000 } });
}

function adapterFor(http: Http, options: { uploadTemporaryVideo?: TemporaryVideoUpload; recovery_cancel_mode?: "local-only"; recoverable_fresh_submission?: true; clock?: Clock; materializer?: Materializer; recovery?: DirectMediaTaskRecovery;
  model?: ModelDescriptor; profile?: SafeProviderProfileV4; resolver?: DirectMediaResourceResolver; selectedBinding?: ReturnType<typeof binding>; store?: Store } = {}) {
  const clock = options.clock ?? new Clock();
  const model = options.model ?? MODEL;
  const profile = options.profile ?? {...PROFILE,models:[model]};
  const store = options.store ?? new Store(options.recovery);
  const materializer = options.materializer ?? new Materializer(store.events);
  const observeFailure = vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
    digest: "f".repeat(64), kind: "safe-failure" as const, task_id: recovery.identity.task_id,
  }));
  return { adapter: new SeedanceVideoAdapter(profile, model, options.selectedBinding ?? binding(model), {
    clock, concurrency: new ProviderConcurrencyRegistry(clock), materializer, media: http,
    observe_failure: observeFailure, poll_interval_ms: 1,
    ...(options.recovery_cancel_mode === undefined ? {} : {recovery_cancel_mode:options.recovery_cancel_mode}),
    ...(options.recoverable_fresh_submission === undefined ? {} : {recoverable_fresh_submission:options.recoverable_fresh_submission}),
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

describe("Agent Plan video", () => {
  const refused = () => ({ ...response({ error: { code: "RateLimitExceeded", message: "private" } }, 429), headers: { "retry-after": "1" } });

  it("submits exact public reference video URLs and uploads only selected local videos", async () => {
    const authored = "https://assets.example.org/reference.mp4?signature=abcdef";
    const hosted = "https://selected-video.beacon.host/video-1.mp4";
    const grant = boundary.grantIssuer.issue({ byte_length: 1, content_type: "video/mp4", filename: "selected.mp4", kind: "video", async *open() { yield Uint8Array.of(1); } });
    const resolveVideoUpload = vi.fn(async () => ({ grant, size: 1, filename: "selected.mp4", content_type: "video/mp4" }));
    const second = "https://selected-video.beacon.host/video-2.mp4";
    const upload = vi.fn<TemporaryVideoUpload>(async () => [hosted, second]);
    const http = new Http([accepted(), succeeded()]);
    const { adapter } = adapterFor(http, { resolver: { ...resources, resolveVideoUpload }, uploadTemporaryVideo: upload });
    await adapter.generate(request({ source_media: [
      { kind: "reference_video", url: authored },
      { kind: "reference_video", resource: firstFrame().resource },
      { kind: "reference_video", resource: { ...firstFrame().resource, id: firstFrame().resource.id.slice(0,-1) + "b" } },
    ] }), new AbortController().signal);
    expect(resolveVideoUpload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0]?.[0]).toHaveLength(2);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(http.requests[0]?.json).toMatchObject({ content: [
      { type: "text" },
      { type: "video_url", role: "reference_video", video_url: { url: authored } },
      { type: "video_url", role: "reference_video", video_url: { url: hosted } },
      { type: "video_url", role: "reference_video", video_url: { url: second } },
    ] });
  });

  it("rejects a local reference video before submitting when temporary hosting is unavailable", async () => {
    const http = new Http([]);
    const { adapter } = adapterFor(http);
    const error = await fails(adapter.generate(request({inputs:[{kind:"reference_video",resource:firstFrame().resource}]}), new AbortController().signal), "CONFIG_INVALID", false);
    expect(error.failure.detail).toBe("beacon.host temporary video hosting is disabled");
    expect(http.requests).toHaveLength(0);
  });
  it("checks all image grants and their combined budget before uploading reference videos", async () => {
    const http = new Http();
    const upload = vi.fn(async () => ["https://files.example.com/video.mp4"]);
    const size = 13 * 1024 * 1024;
    const imageOpen = vi.fn(async function* () { yield Uint8Array.of(1); });
    const image = { content_type: "image/png", filename: "photo.png", size, grant: boundary.grantIssuer.issue({
      byte_length: size, content_type: "image/png", filename: "photo.png", kind: "image", open: imageOpen,
    }) };
    const video = { content_type: "video/mp4", filename: "clip.mp4", size: 1, grant: boundary.grantIssuer.issue({
      byte_length: 1, content_type: "video/mp4", filename: "clip.mp4", kind: "video", async *open() { yield Uint8Array.of(1); },
    }) };
    const resolver = { resolve: async () => image, resolveVideoUpload: async () => video };
    const { adapter } = adapterFor(http, { resolver, uploadTemporaryVideo: upload });
    const ref = firstFrame().resource;
    const images = Array.from({length: 4}, (_, i) => ({
      kind: "reference_image" as const, resource: { ...ref, id: ref.id.slice(0,-1) + i },
    }));
    await fails(adapter.generate(request({ source_media: [{ kind: "reference_video", resource: ref }, ...images] }),
      new AbortController().signal), "CONFIG_INVALID");
    expect(upload).not.toHaveBeenCalled();
    expect(imageOpen).not.toHaveBeenCalled();
    expect(http.requests).toHaveLength(0);
  });
  it("waits for a received submit refusal before retrying the exact video", async () => {
    const clock = new Clock(), http = new Http([refused(), accepted(), succeeded()]);
    const {adapter} = adapterFor(http, {clock, profile:{...PROFILE,limits:{...PROFILE.limits,total_timeout_ms:5000}}});
    await expect(adapter.generate(request(), new AbortController().signal)).resolves.toHaveProperty("artifact");
    expect(http.requests.map(row => row.method)).toEqual(["POST", "POST", "GET"]);
    expect(http.requests[0]!.json).toEqual(http.requests[1]!.json);
    expect(clock.now()).toBe(1000);
  });
  it.each([
    { error:{code:"RateLimitExceeded",param:{argument:"duration"},type:200,message:null}, trace_id:"trace", usage:{quota:60},billing:{tokens:"n/a"} },
    "", " \n",
  ])("retries a wire 429 with optional diagnostics or an empty body", async body => {
    const http=new Http([response(body,429),accepted(),succeeded()]);
    await expect(adapterFor(http).adapter.generate(request(),new AbortController().signal)).resolves.toHaveProperty("artifact");
    expect(http.requests.map(row=>row.method)).toEqual(["POST","POST","GET"]);
  });
  it.each([
    {error:{code:"RateLimitExceeded"},metadata:{task:{id:"cgt-1"}}},
    {error:{code:"RateLimitExceeded",param:{task_id:"cgt-1"}}},
    {error:{code:"RateLimitExceeded"},data:{task_status:"queued"}},
    {error:{code:"RateLimitExceeded"},result:{content:{video_url:"https://example.invalid/video.mp4"}}},
    {error:{code:"RateLimitExceeded"},result:{accepted:true}},
    '{"error":{"code":"RateLimitExceeded"},"id":"cgt',
  ])("does not retry or record a contradictory or truncated 429 response",async body=>{
    const http=new Http([response(body,429)]);
    const error=await fails(adapterFor(http).adapter.generate(request(),new AbortController().signal),"RATE_LIMITED");
    expect(readArkVideoRateLimitRejection(error,request())).toBeUndefined();
    expect(http.requests.map(row=>row.method)).toEqual(["POST"]);
  });
  it("retains the exact submit 429 after bounded retries, without provider message text", async () => {
    const http = new Http([refused(), refused()]), {adapter} = adapterFor(http, {profile:{...PROFILE,limits:{...PROFILE.limits,total_timeout_ms:5000}}});
    const err = await fails(adapter.generate(request(),new AbortController().signal), "RATE_LIMITED", true);
    const proof = readArkVideoRateLimitRejection(err,request());
    expect(proof).toMatchObject({kind:"ark-video-submit-rejection",http_status:429,code:"RATE_LIMITED",phase:"submit"});
    expect(JSON.stringify(proof)).not.toContain("private");
    expect(readArkVideoRateLimitRejection(new ProviderOperationError(err.failure),request())).toBeUndefined();
    expect(readArkVideoRateLimitRejection(err,request({prompt:"changed"}))).toBeUndefined();
    expect(http.requests).toHaveLength(2);
  });
  it.each([
    ["QuotaExceeded.AgentPlanQuotaExceeded", "plan_quota"],
    ["AccountQuotaExceeded", "account_quota"],
    ["ModelAccountTpdRateLimitExceeded", "daily_quota"],
    ["ModelAccountConcurrentRequestsLimitExceeded", "concurrency"],
    ["ModelAccountRpmRateLimitExceeded", "request_rate"],
    ["RequestBurstTooFast", "request_rate"],
    ["ServerOverloaded", "service_capacity"],
    ["SetLimitExceeded", "usage_cap"],
    ["QuotaExceeded", undefined],
    ["private-account-identifier", undefined],
    [17, undefined],
  ])("records only the safe reason for the final submit error code %s", async (code, expected) => {
    const first = response({error:{code:"ServerOverloaded"}}, 429);
    const last = response({error:{code, message:"QuotaExceeded.AgentPlanQuotaExceeded private-account-identifier"}}, 429);
    const http = new Http([first, last]);
    const error = await fails(adapterFor(http).adapter.generate(request(), new AbortController().signal), "RATE_LIMITED");
    const proof = readArkVideoRateLimitRejection(error, request());
    expect(proof).toBeDefined();
    expect(error.failure.detail).toBe(expected ? `ARK_VIDEO_RATE_LIMIT:${expected}` : "Seedance video operation failed");
    if (expected) expect(proof).toHaveProperty("limit_reason", expected);
    else expect(proof).not.toHaveProperty("limit_reason");
    expect(JSON.stringify(proof)).not.toContain("private-account-identifier");
  });
  it.each(["poll","ambiguous-body","transport","timeout-after-refusal"] as const)("never reuses %s as a received submit refusal", async kind => {
    const noResponse = async ():Promise<never> => { throw Error("No response"); };
    const http = new Http(kind === "poll" ? [accepted(), refused(), refused()] : kind === "ambiguous-body" ?
      [response({ error: { code: "RateLimitExceeded" }, id: "cgt-1" },429)] : kind === "transport" ? [noResponse] : [refused(),noResponse]);
    const {adapter} = adapterFor(http,{profile:{...PROFILE,limits:{...PROFILE.limits,total_timeout_ms:5000}}});
    const error = await adapter.generate(request(),new AbortController().signal).catch(error=>error);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(readArkVideoRateLimitRejection(error,request())).toBeUndefined();
    expect(http.requests.filter(row=>row.method==="POST")).toHaveLength(kind==="timeout-after-refusal"?2:1);
  });
  it("uses an unfamiliar video ID only through the manually selected Plan contract", async () => {
    const model = arkAgentPlanManualModelDescriptor("custom-plan-video", "video");
    expect(() => adapterFor(new Http(), { model: { ...model, catalog_status: undefined } })).toThrow();
    const http = new Http([accepted(), succeeded(undefined, model.model_id)]);
    const { adapter } = adapterFor(http, { model });
    const selection = { ...request().selection, model_id: model.model_id };
    await fails(adapter.generate(request({ selection, inputs: [{ ...firstFrame(), kind: "reference_audio" }] }), new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
    await expect(adapter.generate(request({ selection, inputs: [firstFrame()] }), new AbortController().signal)).resolves.toMatchObject({ artifact: { kind: "video" } });
    expect(http.requests[0]).toMatchObject({ path: "/api/plan/v3/contents/generations/tasks", json: { model: model.model_id, resolution: "720p", generate_audio: false } });
  });

  it("submits the exact Flash alias and accepts its known dated backend", async () => {
    const modelId = "doubao-seedance-2.5-flash";
    const model = createProfileFromTemplate({ alias: "Plan", profile_id: PROFILE.profile_id, template_id: PROFILE.template_id })
      .models.find(({ model_id }) => model_id === modelId);
    expect(model).toMatchObject({ capabilities: ["video"], verified: true });
    const http = new Http([accepted(), succeeded(undefined, "doubao-seedance-2-5-flash-261115")]);
    const { adapter } = adapterFor(http, { model: model! });
    const selection = { ...request().selection, model_id: modelId };
    await fails(adapter.generate(request({ selection, parameters: { duration: 5, resolution: "1080p" } }), new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
    await expect(adapter.generate(request({ selection, parameters: { duration: 30, resolution: "720p" } }), new AbortController().signal)).resolves.toMatchObject({ artifact: { kind: "video" } });
    expect(http.requests[0]).toMatchObject({ path: "/api/plan/v3/contents/generations/tasks", json: { model: modelId, duration: 30, resolution: "720p" } });
  });
  it.each([
    [854, 480, "16:9", "480p"], [480, 854, "9:16", "480p"],
    [1280, 720, "16:9", "720p"], [720, 1280, "9:16", "720p"],
  ] as const)("submits the Flash direct canvas %i × %i with reference media and native audio", async (width, height, ratio, resolution) => {
    const modelId = "doubao-seedance-2.5-flash";
    const model = { ...MODEL, model_id: modelId, parameter_schema: agentPlanVideoParameterValidator(modelId).parameter_schema };
    const resolver: DirectMediaResourceResolver = { async resolve(input, signal) {
      if (input.expected_kind === "image") return resources.resolve(input, signal);
      expect(input.expected_kind).toBe("audio");
      const source = { content_type: "audio/mpeg", filename: "voice.mp3" };
      return { ...source, size: 1, grant: boundary.grantIssuer.issue({
        ...source, kind: "audio", byte_length: 1, async *open() { yield Uint8Array.of(2); },
      }) };
    } };
    const http = new Http([accepted(), succeeded(undefined, modelId)]);
    const image = firstFrame().resource;
    await adapterFor(http, { model, resolver }).adapter.generate(request({
      width, height, selection: { ...request().selection, model_id: modelId },
      inputs: [
        { kind: "reference_image", resource: image },
        { kind: "reference_audio", resource: { ...image, id: "res_01j0000000000000000000000j" } },
      ],
    }), new AbortController().signal);
    expect(http.requests[0]).toMatchObject({ method: "POST", path: "/api/plan/v3/contents/generations/tasks", json: {
      model: modelId, resolution, ratio, generate_audio: true,
      content: [{ type: "text" },
        { type: "image_url", role: "reference_image", image_url: { url: "data:image/png;base64,AQ==" } },
        { type: "audio_url", role: "reference_audio", audio_url: { url: "data:audio/mpeg;base64,Ag==" } }],
    } });
  });
  it.each([1_799_000,1_800_001])("keeps one original thirty-minute video deadline through polling: completion at %ims",async completedAt=>{
    const base=createProfileFromTemplate({alias:"One hour",profile_id:PROFILE.profile_id,template_id:"volcengine-agent-plan"});
    const profile=assertProfileMatchesTemplate({...base,enabled:true,credential_ref:CREDENTIAL_REF,limits:{...base.limits,total_timeout_ms:1_800_000}});
    const clock=new Clock(),http=new Http([accepted(),async()=>{clock.nowMs=completedAt;return state("running");},succeeded()]);
    const {adapter}=adapterFor(http,{profile,clock});
    const pending=adapter.generate(request(),new AbortController().signal);
    if(completedAt<1_800_000)await expect(pending).resolves.toMatchObject({artifact:{kind:"video"},duration_seconds:5});
    else await fails(pending,"TIMEOUT");
    expect(http.requests.filter(row=>row.method==="POST")).toHaveLength(1);
    expect(http.requests[0]!.limits.total_timeout_ms).toBe(1_800_000);
    if(completedAt<1_800_000)expect(http.requests.at(-1)!.limits.total_timeout_ms).toBeLessThan(1000);
  });
  it.each([
    {config:{base_path:"/api/v3"}},
    {template_id:"volcengine-ark-media"},
    {template_version:2},
  ])("rejects mismatched plan profile authority %j", (override) => {
    expect(()=>adapterFor(new Http(),{profile:{...PROFILE,...override}})).toThrow("configuration is invalid");
  });
  it("rejects mismatched protocol version", () => {
    expect(()=>adapterFor(new Http(),{selectedBinding:binding(MODEL,{version:"2.0.0"})})).toThrow("configuration is invalid");
  });
  it("accepts an empty 204 plan cancellation acknowledgement", async () => {
    const controller = new AbortController();
    const http = new Http([accepted(),async()=>{controller.abort();return state("queued");},{body:new Uint8Array(),headers:{},status:204}]);
    await fails(adapterFor(http).adapter.generate(request(),controller.signal),"CANCELLED");
    expect(http.requests.at(-1)).toMatchObject({method:"DELETE",path:"/api/plan/v3/contents/generations/tasks/cgt-1"});
  });

  it("uses dedicated path, current parameters and exact identity", async () => {
    const http = new Http([accepted(), succeeded()]);
    const result = await adapterFor(http).adapter.generate(request(), new AbortController().signal);
    expect(result.adapter).toEqual(ADAPTER);
    expect(http.requests.map((r) => r.path)).toEqual(["/api/plan/v3/contents/generations/tasks", "/api/plan/v3/contents/generations/tasks/cgt-1"]);
    expect(http.requests[0]!.json).toMatchObject({ model: MODEL_ID, duration: 5 });
  });
  it.each([
    [MODEL_ID, 1080, 1920, "1080p"],
    ["doubao-seedance-2.0", 1920, 1080, "1080p"],
    ["doubao-seedance-2.0-fast", 720, 1280, "720p"],
  ] as const)("uses the selected %s model for a %i × %i first-frame request", async (modelId, width, height, resolution) => {
    const model = { ...MODEL, model_id: modelId, parameter_schema: agentPlanVideoParameterValidator(modelId).parameter_schema };
    const route = arkAgentPlanProductionModel(binding(model)).capability.routes.find(route =>
      route.output_sizes?.some(size => size.width === width && size.height === height))!;
    const http = new Http([accepted(), succeeded(undefined, modelId)]);
    await adapterFor(http, { model }).adapter.generate(request({
      selection: { ...request().selection, model_id: modelId }, width, height, inputs: [firstFrame()],
      parameters: { ...route.request_parameters, [route.duration_parameter!]: route.duration_seconds[0] },
    }), new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({
      model: modelId, duration: 4, ratio: "adaptive", resolution, generate_audio: false,
      content: [{ type: "text" }, { type: "image_url", role: "first_frame" }],
    });
  });
  it.each([
    [1920,1080,"16:9",[]], [1080,1920,"9:16",[]],
    [1920,1080,"16:9",[{...firstFrame(), kind:"reference_image"}]],
    [1920,1080,"adaptive",[firstFrame()]],
  ] as const)("derives the wire canvas and trimmed source duration for %i by %i (%s)",async(width,height,ratio,inputs)=>{
    const http = new Http([accepted(), succeeded()]);
    await adapterFor(http).adapter.generate(request({width,height,inputs,parameters:{},minimum_duration_seconds:7.2}),new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({resolution:"1080p",ratio,duration:8});
  });
  it("preserves explicit wire controls and rejects an explicit clip too short for the timeline",async()=>{
    const http = new Http([accepted(), succeeded()]);
    const dimensions = {width:1920,height:1080};
    const parameters = {duration:10, resolution:"720p", ratio:"adaptive"};
    await adapterFor(http).adapter.generate(request({...dimensions, minimum_duration_seconds:6, parameters}), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject(parameters);
    const refused = new Http();
    await fails(adapterFor(refused).adapter.generate(request({...dimensions,minimum_duration_seconds:6,parameters:{duration:5}}),new AbortController().signal),"CONFIG_INVALID");
    expect(refused.requests).toHaveLength(0);
  });
  it("submits automatic duration only when a new request has no minimum", async () => {
    const parameters = { duration: -1 };
    const automatic = new Http([accepted(), succeeded()]);
    await adapterFor(automatic).adapter.generate(request({ parameters }), new AbortController().signal);
    expect(automatic.requests[0]?.json).toMatchObject(parameters);

    const tooShort = new Http([accepted(), succeeded()]);
    await fails(adapterFor(tooShort).adapter.generate(request({ parameters, minimum_duration_seconds: 8 }), new AbortController().signal), "CONFIG_INVALID", false);
    expect(tooShort.requests).toHaveLength(0);
  });
  it("refuses an unsupported implied resolution or duration before submitting",async()=>{
    const model = {...MODEL, model_id:"doubao-seedance-2.0-fast", parameter_schema:agentPlanVideoParameterValidator("doubao-seedance-2.0-fast").parameter_schema};
    for (const shape of [{width:1920,height:1080},{width:1280,height:720,minimum_duration_seconds:15.1}]) {
      const http=new Http();
      await fails(adapterFor(http,{model}).adapter.generate(request({...shape,selection:{...request().selection,model_id:model.model_id},parameters:{}}),new AbortController().signal),"CONFIG_INVALID");
      expect(http.requests).toHaveLength(0);
    }
  });
  it("maps web search to official tools wire field", async () => {
    const http = new Http([accepted(),succeeded()]);
    await adapterFor(http).adapter.generate(request({parameters:{duration:5,web_search:true}}),new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({tools:[{type:"web_search"}]});
    expect(http.requests[0]!.json).not.toHaveProperty("web_search");
  });
  it("requires adaptive for 2.5 frames and rejects audio-only 2.0", async () => {
    await fails(adapterFor(new Http()).adapter.generate(request({inputs:[firstFrame()],parameters:{duration:5,ratio:"16:9"}}),new AbortController().signal),"CONFIG_INVALID");
    const model = {...MODEL,model_id:"doubao-seedance-2.0",parameter_schema:agentPlanVideoParameterValidator("doubao-seedance-2.0").parameter_schema};
    await fails(adapterFor(new Http(),{model}).adapter.generate(request({selection:{...request().selection,model_id:model.model_id},inputs:[{...firstFrame(),kind:"reference_audio"}]}),new AbortController().signal),"CONFIG_INVALID");
  });
  it("cancels through dedicated task path", async () => {
    const controller = new AbortController();
    const http = new Http([accepted(), async () => {controller.abort(); return state("queued");},response({})]);
    await fails(adapterFor(http).adapter.generate(request(),controller.signal),"CANCELLED");
    expect(http.requests.at(-1)).toMatchObject({method:"DELETE",path:"/api/plan/v3/contents/generations/tasks/cgt-1"});
  });
  it.each(["interrupted", "observation failed"] as const)("keeps a newly accepted supplement when %s", async cause => {
    const modelId = "doubao-seedance-2.0";
    const model = { ...MODEL, model_id: modelId, parameter_schema: agentPlanVideoParameterValidator(modelId).parameter_schema };
    const requestValue = request({ selection: { ...request().selection, model_id: modelId }, inputs: [{ ...firstFrame(), kind: "reference_image" }] });
    const controller = new AbortController();
    const http = new Http([accepted(), async () => {
      if (cause === "observation failed") return response({}, 403);
      controller.abort();
      return response({ id: "cgt-1", model: modelId, status: "queued" });
    }, response({}, 204)]);
    const first = adapterFor(http, { model, recoverable_fresh_submission: true });
    await expect(first.adapter.generate(requestValue, controller.signal)).rejects.toBeInstanceOf(ProviderOperationError);
    expect(http.requests.map(row => row.method)).toEqual(["POST", "GET"]);
    expect(first.store.current?.state).toBe("polling");
    expect(first.store.current?.protocol.supports_cancel).toBe(true);
    expect(first.store.completions).toHaveLength(0);
    const lookup = new Http([succeeded(undefined, modelId)]);
    await expect(adapterFor(lookup, { model, recovery: first.store.current!, store: first.store, recovery_cancel_mode: "local-only" })
      .adapter.generate(requestValue, new AbortController().signal)).resolves.toMatchObject({ task_id: TASK_ID, mime_type: "video/mp4" });
    expect(lookup.requests.map(row => row.method)).toEqual(["GET"]);
  });
  it("cancels recovery locally without deleting or detaching the original task", async () => {
    const recovery = createDirectMediaTaskRecovery({request_digest:createHash("sha256").update(canonicalProviderJson(request())).digest("hex"),credential_ref:CREDENTIAL_REF,external_task_ref:"cgt-1",model:MODEL,profile:PROFILE,protocol:binding().protocol,snapshot:snapshot(),task_id:TASK_ID});
    const store = new Store(recovery);
    const controller = new AbortController();
    const http = new Http([async()=>{controller.abort();return state("queued");},response({})]);
    await fails(adapterFor(http,{recovery,store,recovery_cancel_mode:"local-only"}).adapter.generate(request(),controller.signal),"CANCELLED");
    expect(http.requests.map((r)=>r.method)).toEqual(["GET"]);
    expect(store.current?.state).toBe("polling");
    expect(store.completions).toHaveLength(0);
    expect(store.events).not.toContain("state:detached");
  });
  it("rejects local recovery cancellation mode without recovery", async () => {
    const http = new Http([accepted(),succeeded()]);
    await fails(adapterFor(http,{recovery_cancel_mode:"local-only"}).adapter.generate(request(),new AbortController().signal),"CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
  it("recovers only the original protocol and task identity", async () => {
    const recovery = createDirectMediaTaskRecovery({request_digest:createHash("sha256").update(canonicalProviderJson(request())).digest("hex"),credential_ref:CREDENTIAL_REF,external_task_ref:"cgt-1",model:MODEL,profile:PROFILE,protocol:binding().protocol,snapshot:snapshot(),task_id:TASK_ID});
    const http = new Http([succeeded(undefined, "serving-backend-02")]);
    const result = await adapterFor(http,{recovery}).adapter.generate(request(),new AbortController().signal);
    expect(result.reported_model_id).toBe("serving-backend-02");
    expect(http.requests.map((r)=>r.method)).toEqual(["GET"]);
    await fails(adapterFor(new Http(),{recovery}).adapter.generate(request({task_id:"task_01j00000000000000000000001"}),new AbortController().signal),"CONFIG_INVALID");
  });
  it("only polls an already accepted automatic-duration request with a retained minimum", async () => {
    const original = request({ parameters: { duration: -1 }, minimum_duration_seconds: 8 });
    const recovery = createDirectMediaTaskRecovery({
      request_digest: createHash("sha256").update(canonicalProviderJson(original)).digest("hex"),
      credential_ref: CREDENTIAL_REF, external_task_ref: "cgt-1", model: MODEL,
      profile: PROFILE, protocol: binding().protocol, snapshot: snapshot(), task_id: TASK_ID,
    });
    const http = new Http([succeeded()]);
    await adapterFor(http, { recovery }).adapter.generate(original, new AbortController().signal);
    expect(http.requests.map(row => row.method)).toEqual(["GET"]);
  });
  it("rejects obsolete parameters and invalid duration", () => {
    for (const p of [{frames:29}, {duration:3}, {seed:1}, {draft:true}, {duration:31}]) expect(() => PARAMETERS.parse(p)).toThrow();
    expect(PARAMETERS.parse({duration:-1}).duration).toBe(-1);
  });
  it("rejects local reference video before reading sources", async () => {
    const http = new Http();
    await fails(adapterFor(http).adapter.generate(request({inputs:[{...firstFrame(),kind:"reference_video"}]}), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(0);
  });
  it("supports image references and rejects mixed frame/reference mode", async () => {
    const http = new Http([accepted(), succeeded()]);
    await adapterFor(http).adapter.generate(request({ inputs:[{...firstFrame(),kind:"reference_image"}] }), new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({content:[{type:"text"},{type:"image_url",role:"reference_image"}]});
    await fails(adapterFor(new Http()).adapter.generate(request({inputs:[firstFrame(),{...firstFrame(),kind:"reference_image",resource:{...firstFrame().resource,id:"res_01j0000000000000000000000j"}}]}),new AbortController().signal),"CONFIG_INVALID");
  });
  it("enforces each model resolution and duration domain", () => {
    for (const id of ["doubao-seedance-2.5","doubao-seedance-2.0","doubao-seedance-2.0-fast","doubao-seedance-2.0-mini"]) {
      const validator = agentPlanVideoParameterValidator(id);
      expect(validator.parse({duration:-1}).duration).toBe(-1);
      expect(()=>validator.parse({duration:id.endsWith("2.5")?31:16})).toThrow();
      if(id === "doubao-seedance-2.0") expect(validator.parse({resolution:"4k"}).resolution).toBe("4k");
      else expect(()=>validator.parse({resolution:"4k"})).toThrow();
    }
  });
  it("enforces 30 and 9 image budgets independently of shared container", async () => {
    const inputs = Array.from({length:31},(_,i)=>({kind:"reference_image",resource:{...firstFrame().resource,id:`res_${i.toString(36).padStart(26,"0")}`}}));
    await fails(adapterFor(new Http()).adapter.generate(request({inputs}),new AbortController().signal),"CONFIG_INVALID");
    const http = new Http([accepted(),succeeded()]);
    await adapterFor(http).adapter.generate(request({inputs:inputs.slice(0,30)}),new AbortController().signal);
    expect((http.requests[0]!.json!.content as unknown[]).length).toBe(31);
    const model = {...MODEL,model_id:"doubao-seedance-2.0",parameter_schema:agentPlanVideoParameterValidator("doubao-seedance-2.0").parameter_schema};
    await fails(adapterFor(new Http(),{model}).adapter.generate(request({selection:{...request().selection,model_id:model.model_id},inputs:inputs.slice(0,10)}),new AbortController().signal),"CONFIG_INVALID");
  });
  it("safely encodes audio-only 2.5 inputs with audio resource authority", async () => {
    const resolver:DirectMediaResourceResolver = {resolve:vi.fn(async (input) => {
      expect(input.expected_kind).toBe("audio");
      return {content_type:"audio/mpeg",filename:"reference.mp3",size:1,grant:boundary.grantIssuer.issue({byte_length:1,content_type:"audio/mpeg",filename:"reference.mp3",kind:"audio",async *open(){yield Uint8Array.of(1);}})};
    })};
    const http = new Http([accepted(),succeeded()]);
    await adapterFor(http,{resolver}).adapter.generate(request({inputs:[{...firstFrame(),kind:"reference_audio"}]}),new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({content:[{type:"text"},{type:"audio_url",role:"reference_audio",audio_url:{url:"data:audio/mpeg;base64,AQ=="}}]});
  });
  it("does not read an oversized source", async () => {
    const open = vi.fn(async function*(){yield Uint8Array.of(1);});
    const resolver:DirectMediaResourceResolver = {async resolve(){return {content_type:"image/png",filename:"large.png",size:21*1024*1024,grant:boundary.grantIssuer.issue({byte_length:21*1024*1024,content_type:"image/png",filename:"large.png",kind:"image",open})};}};
    const http = new Http();
    await fails(adapterFor(http,{resolver}).adapter.generate(request({inputs:[firstFrame()]}),new AbortController().signal),"CONFIG_INVALID");
    expect(open).not.toHaveBeenCalled(); expect(http.requests).toHaveLength(0);
  });
  it("cancels a stalled source before any submission", async () => {
    const controller = new AbortController();
    const resolver:DirectMediaResourceResolver = {resolve:async()=>{controller.abort();return new Promise(()=>{});}};
    const http = new Http();
    await fails(adapterFor(http,{resolver}).adapter.generate(request({inputs:[firstFrame()]}),controller.signal),"CANCELLED");
    expect(http.requests).toHaveLength(0);
  });
  it("bounds a stalled resolver by the preparation deadline", async () => {
    let timeout: (()=>void) | undefined;
    const clock = new Clock();
    clock.setTimeout = (callback) => { timeout = callback; return 1; };
    const resolver:DirectMediaResourceResolver = {resolve:async()=>new Promise(()=>{})};
    const http = new Http();
    const pending = adapterFor(http,{clock,resolver}).adapter.generate(request({inputs:[firstFrame()]}),new AbortController().signal);
    await vi.waitFor(()=>expect(timeout).toBeTypeOf("function"));
    timeout!();
    await fails(pending,"TIMEOUT");
    expect(http.requests).toHaveLength(0);
  });
  it("retains the backend-reported model on the accepted job even when the submitted alias differs", async () => {
    const http = new Http([accepted(), response({id:"cgt-1", status:"running"}), succeeded(undefined, "doubao-seedance-2-5-261119")]);
    const result = await adapterFor(http).adapter.generate(request(),new AbortController().signal);
    expect(result.reported_model_id).toBe("doubao-seedance-2-5-261119");
    expect(http.requests.filter(row => row.method === "POST")).toHaveLength(1);
  });
  it.each(["absent","empty","null-url","deadline","foreign-id","explicit-error"] as const)(
    "polls the same successful job until its video is available (%s)", async mode => {
      const clock = new Clock();
      const modelId = "doubao-seedance-2.5-flash";
      const model = {...MODEL,model_id:modelId,parameter_schema:agentPlanVideoParameterValidator(modelId).parameter_schema};
      const job = {id:"cgt-1",status:"succeeded",resolution:"720p",model:modelId,
        generate_audio:true,duration:9,framespersecond:24,usage:{completion_tokens:19242}};
      const missing = {...job,...(mode==="empty" ? {content:{}} : {}),...(mode==="null-url" ? {content:{video_url:null}} : {}),
        ...(mode==="foreign-id" ? {id:"cgt-foreign"} : {}),
        ...(mode==="explicit-error" ? {error:{code:"UpstreamError"}} : {})};
      const http = new Http([accepted(),async () => {
        if (mode==="deadline") clock.nowMs=1_800_000;
        return response(missing);
      },succeeded(undefined,modelId)]);
      const h = adapterFor(http,{clock,model});
      const generated = h.adapter.generate(request({selection:{...request().selection,model_id:modelId}}),new AbortController().signal);
      if (mode==="absent" || mode==="empty" || mode==="null-url") {
        await expect(generated).resolves.toMatchObject({artifact:{kind:"video"}});
        expect(http.requests.map(({method,path})=>[method,path])).toEqual([
          ["POST","/api/plan/v3/contents/generations/tasks"],
          ["GET","/api/plan/v3/contents/generations/tasks/cgt-1"],
          ["GET","/api/plan/v3/contents/generations/tasks/cgt-1"],
        ]);
      } else {
        await fails(generated,mode==="deadline"?"TIMEOUT":"OUTPUT_INVALID",mode==="deadline");
        expect(http.requests).toHaveLength(2);
        expect(h.store.current?.state).toBe("polling");
        expect(h.store.completions).toEqual([]);
      }
    },
  );
});
