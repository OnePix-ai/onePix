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
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaResourceResolver,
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
  adapter: ADAPTER, capabilities: ["video"], input_modalities: ["text", "image", "audio"],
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
      adapter: ADAPTER, capability: "video", input_roles: manual ? ["first_frame"] : ["first_frame", "last_frame", "reference_image", "reference_audio"],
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

function adapterFor(http: Http, options: { recovery_cancel_mode?: "local-only"; recoverable_fresh_submission?: true; clock?: Clock; materializer?: Materializer; recovery?: DirectMediaTaskRecovery;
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
    const http = new Http([succeeded()]);
    await adapterFor(http,{recovery}).adapter.generate(request(),new AbortController().signal);
    expect(http.requests.map((r)=>r.method)).toEqual(["GET"]);
    await fails(adapterFor(new Http(),{recovery}).adapter.generate(request({task_id:"task_01j00000000000000000000001"}),new AbortController().signal),"CONFIG_INVALID");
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
  it("rejects wrong response model", async () => {
    await fails(adapterFor(new Http([accepted(),response({id:"cgt-1",model:"wrong",status:"running"})])).adapter.generate(request(),new AbortController().signal),"OUTPUT_INVALID");
  });
});
