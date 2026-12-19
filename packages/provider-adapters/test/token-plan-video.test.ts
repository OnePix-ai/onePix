import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import * as providerAdapters from "../src/index.js";
import { ProviderOperationError } from "@onepix/model-ports";
import { canonicalProviderJson } from "../src/core/canonical-json.js";
import { DirectMediaMaterializationError } from "../src/direct-media/materialization.js";

import {
  videoGenerationRequestSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  DashScopeVideoAdapter,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  ProviderConcurrencyRegistry,
  tokenPlanVideoParameterValidator,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type AsyncDirectMediaFailureObservationInput,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTransition,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import type {
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";
import { createProviderMediaHttpBoundary } from
  "../src/node/utility-media-http-boundary.js";

const ADAPTER = { id: "aliyun-token-plan", version: "1.0.0" } as const;
const PROFILE_ID = "provider_profile_01jv0000000000000000000000" as const;
const TASK_ID = "task_01jv0000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01jv0000000000000000000000" as const;
const VERSION = "2026-08-23";
type VideoModelId =
  | "happywan"
  | "wan3.0-video"
  | "happyhorse-1.1-i2v"
  | "happyhorse-1.1-r2v"
  | "happyhorse-1.1-t2v";

class Clock implements ProviderSemaphoreClock {
  nowMs = 0;
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class Http implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly responses: ProviderHttpResponse[];

  constructor(...responses: ProviderHttpResponse[]) {
    this.responses = [...responses];
  }

  async request(input: ProviderMediaHttpRequest): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const response = this.responses.shift();
    if (response === undefined) throw new Error("unexpected request");
    return response;
  }
}

class Store implements DirectMediaTaskBindingStore {
  current: DirectMediaTaskRecovery | undefined;
  readonly events: string[] = [];

  constructor(current?: DirectMediaTaskRecovery) { this.current = current; }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind");
    this.current = createDirectMediaTaskRecovery(input);
    return this.current;
  }

  async require(identity: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    this.events.push("require");
    if (
      this.current === undefined ||
      directMediaTaskIdentityKey(this.current) !== directMediaTaskIdentityKey(identity)
    ) throw new Error("missing task binding");
    return this.current;
  }

  async transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery> {
    this.events.push(`state:${input.next_state}`);
    if (this.current === undefined) throw new Error("missing task binding");
    this.current = transitionDirectMediaTaskRecovery(this.current, input);
    return this.current;
  }

  async complete(_input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery> {
    this.events.push("complete");
    if (this.current === undefined) throw new Error("missing task binding");
    const completed = this.current;
    this.current = undefined;
    return completed;
  }
}

function model(modelId: VideoModelId): ModelDescriptor {
  const inputModalities = modelId === "wan3.0-video" || modelId === "happywan" ? ["text" as const, "image" as const, "video" as const, "audio" as const] : modelId === "happyhorse-1.1-t2v"
    ? ["text" as const]
    : modelId === "happyhorse-1.1-i2v"
      ? ["text" as const, "image" as const]
      : ["text" as const, "image" as const, "video" as const];
  const authority = tokenPlanVideoParameterValidator({model_id:modelId,capabilities:["video"],input_modalities:inputModalities});
  return {
    adapter: ADAPTER,
    capabilities: ["video"],
    input_modalities: inputModalities,
    model_id: modelId,
    output_modalities: ["video"],
    parameter_schema: authority.parameters.parameter_schema,
    provider_id: "aliyun-token-plan",
    verified: true,
    version: VERSION,
  };
}

function profile(selected: ModelDescriptor): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "Token Plan",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "Alibaba Cloud Model Studio Token Plan Personal",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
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
    models: [selected],
    profile_id: PROFILE_ID,
    provider_id: "aliyun-token-plan",
    result_origins: [
      "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
    ],
    template_id: "aliyun-token-plan-personal",
    template_version: 1,
  };
}

function snapshot(selected: SafeProviderProfileV4): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    agent_defaults: {},
    defaults: {
      video: {
        model_id: selected.models[0]!.model_id,
        profile_id: PROFILE_ID,
        provider_id: "aliyun-token-plan",
      },
    },
    profiles: [selected],
    revision: 1,
    schema_version: 6,
  });
}

function binding(selected: ModelDescriptor) {
  const authority = tokenPlanVideoParameterValidator(selected);
  const protocol = authority.protocol;
  return createDirectMediaModelBinding({
    model: selected,
    parameters: authority.parameters,
    profile_id: PROFILE_ID,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "video",
      input_roles: authority.input_roles,
      model_id: selected.model_id,
      model_version: selected.version,
      operation: "token-plan-video",
      output_policy: "dashscope-managed",
      protocol,
      provider_id: "aliyun-token-plan",
      submission: "async-task",
      supports_cancel: true,
      version: "1.0.0",
    }),
  });
}

function request(selected: ModelDescriptor, overrides: Record<string, unknown> = {}) {
  return videoGenerationRequestSchema.parse({
    correlation_id: "correlation_01jv0000000000000000000000",
    height: 1080,
    inputs: [],
    parameters: {},
    prompt: "motion",
    selection: {
      model_id: selected.model_id,
      profile_id: PROFILE_ID,
      provider_id: "aliyun-token-plan",
    },
    task_id: TASK_ID,
    width: 1920,
    ...overrides,
  });
}

function reply(body: unknown): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers: {},
    status: 200,
  };
}

function accepted() {
  return reply({
    output: { task_id: "provider-video-task", task_status: "PENDING" },
    request_id: "request-token-plan-video",
  });
}

function succeeded() {
  return reply({
    output: {
      orig_prompt: "motion",
      task_id: "provider-video-task",
      task_status: "SUCCEEDED",
      video_url:
        "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
    },
    request_id: "request-token-plan-video",
    usage: {
      duration: 5,
      input_video_duration: 0,
      output_video_duration: 5,
      ratio: "16:9",
      SR: 1080,
      video_count: 1,
    },
  });
}

const mediaBoundary = createProviderMediaHttpBoundary();
const resources: DirectMediaResourceResolver = {
  async resolve({ expected_kind, resource, task_id }) {
    if (resource.task_id !== task_id) throw new Error("wrong owner");
    const video = expected_kind === "video";
    const bytes = video ? Uint8Array.of(2) : expected_kind === "audio" ? pcmReference(96000) : Uint8Array.of(1);
    const contentType = video ? "video/mp4" : expected_kind === "audio" ? "audio/wav" : "image/png";
    const filename = video ? "reference.mp4" : expected_kind === "audio" ? "voice.wav" : "reference.png";
    return {
      content_type: contentType,
      filename,
      grant: mediaBoundary.grantIssuer.issue({
        byte_length: bytes.byteLength,
        content_type: contentType,
        filename,
        kind: expected_kind,
        async *open() { yield bytes; },
      }),
      size: bytes.byteLength,
    };
  },
};

function resource(kind: "first_frame" | "last_frame" | "reference_image" | "reference_video" | "reference_audio") {
  const suffix = kind === "reference_video" ? "v" : kind === "reference_audio" ? "a" : kind === "last_frame" ? "l" : kind === "first_frame" ? "f" : "i";
  return {
    kind,
    resource: {
      digest: "d".repeat(64),
      id: `res_01jv000000000000000000000${suffix}`,
      schema_version: 1 as const,
      task_id: TASK_ID,
    },
  };
}

function adapterFor(
  selected: ModelDescriptor,
  http: Http,
  persisted?: DirectMediaTaskRecovery,
  resourceResolver:DirectMediaResourceResolver=resources,
  outputMimeType: "video/mp4" | "video/quicktime" = "video/mp4",
  uploadTemporaryVideo?: TemporaryVideoUpload,
) {
  const selectedProfile = profile(selected);
  const selectedBinding = binding(selected);
  const clock = new Clock();
  const store = new Store(persisted);
  const observeFailure = vi.fn(async ({ recovery }: AsyncDirectMediaFailureObservationInput) => ({ digest: "f".repeat(64), kind: "safe-failure" as const, task_id: recovery.identity.task_id }));
  const materialize = vi.fn(async (input: DirectMediaMaterializationRequest) =>
    directMediaMaterializedResultSchema.parse({
      artifact: {
        digest: "e".repeat(64),
        id: "art_01jv0000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: input.task_id,
      },
      duration_seconds: 5,
      height: 1080,
      kind: "video",
      mime_type: outputMimeType,
      task_id: input.task_id,
      width: 1920,
    })
  );
  return {
    adapter: new DashScopeVideoAdapter(
      selectedProfile,
      selected,
      selectedBinding,
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        control: http,
        materializer: { materialize },
        media: http,
        observe_failure: observeFailure,
        poll_interval_ms: 1,
        ...(persisted === undefined ? {} : { recovery: persisted }),
        resources:resourceResolver,
        ...(uploadTemporaryVideo && { uploadTemporaryVideo }),
        sleeper: { async sleep(delayMs: number) { clock.nowMs += delayMs; } },
        snapshot: snapshot(selectedProfile),
        store,
      },
    ),
    binding: selectedBinding,
    clock,
    observeFailure,
    materialize,
    profile: selectedProfile,
    store,
  };
}

describe("Token Plan Video adapter", () => {
  it.each(["download-timeout", "download-unavailable"] as const)(
    "retries only the HappyWan result transfer on %s",
    async kind => {
      const selected = model("happywan");
      const http = new Http(accepted(), succeeded());
      const f = adapterFor(selected, http);
      f.materialize.mockRejectedValueOnce(new DirectMediaMaterializationError(kind));
      const result = await f.adapter.generate(request(selected), new AbortController().signal);
      expect(result.mime_type).toBe("video/mp4");
      expect(f.materialize).toHaveBeenCalledTimes(2);
      expect(f.materialize.mock.calls[1]?.[0]).toEqual(f.materialize.mock.calls[0]?.[0]);
      expect(http.requests.map(item => item.method)).toEqual(["POST", "GET"]);
      expect(f.observeFailure).not.toHaveBeenCalled();
      expect(f.store.events.filter(item => item === "complete")).toHaveLength(1);
    },
  );

  it.each([
    ["download-unavailable", 2],
    ["download-timeout", 2],
    ["download-integrity", 1],
    ["download-policy-denied", 1],
    ["verification-probe-failed", 1],
    ["verification-storage-failed", 1],
  ] as const)("keeps the accepted HappyWan task for GET-only recovery after %s", async (kind, attempts) => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const f = adapterFor(selected, http);
    f.materialize.mockRejectedValue(new DirectMediaMaterializationError(kind));
    const input = request(selected);
    const signal = new AbortController().signal;
    await expect(f.adapter.generate(input, signal)).rejects.toMatchObject({
      failure: {
        code: "DOWNLOAD_FAILED", phase: "download", retryable: false,
        detail: `DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:${kind}`,
      },
    });
    expect(f.materialize).toHaveBeenCalledTimes(attempts);
    expect(http.requests.map(item => item.method)).toEqual(["POST", "GET"]);
    expect(f.observeFailure).not.toHaveBeenCalled();
    expect(f.store.current?.state).toBe("polling");
    expect(JSON.stringify(f.store.current)).not.toContain("signature=secret");
    const recoveryHttp = new Http(succeeded());
    const recovered = adapterFor(selected, recoveryHttp, f.store.current);
    await recovered.adapter.generate(input, signal);
    expect(recoveryHttp.requests.map(item => item.method)).toEqual(["GET"]);
    expect(recoveryHttp.requests[0]?.path).toBe("/api/v1/tasks/provider-video-task");
    expect(recovered.store.current).toBeUndefined();
  });

  it("only refreshes the saved HappyWan job, without passing download URLs to the caller", async () => {
    const selected = model("happywan"), signal = new AbortController().signal;
    const f = adapterFor(selected, new Http(accepted(), succeeded()));
    f.materialize.mockRejectedValue(new DirectMediaMaterializationError("download-unavailable"));
    await expect(f.adapter.generate(request(selected),signal)).rejects.toThrow();
    const http = new Http(accepted(), accepted(), succeeded(),reply({output:{task_id:"wrong",task_status:"SUCCEEDED",video_url:"https://example.org/v.mp4"}}));
    const recovered = adapterFor(selected,http,f.store.current);
    await expect(recovered.adapter.downloadAccepted(signal)).rejects.toMatchObject({remote_status:"queued"});
    expect(await recovered.adapter.inspectAccepted(signal)).toBe("queued");
    expect(await recovered.adapter.inspectAccepted(signal)).toBe("succeeded");
    await expect(recovered.adapter.inspectAccepted(signal)).rejects.toThrow();
    expect(http.requests.map(r=>r.method)).toEqual(["GET","GET","GET","GET"]);
    expect(recovered.materialize).not.toHaveBeenCalled();
  });

  it("downloads just the accepted HappyWan result without rebuilding its input or submitting", async () => {
    const selected = model("happywan");
    const signal = new AbortController().signal;
    const f = adapterFor(selected, new Http(accepted(), succeeded()));
    const input = request(selected);
    f.materialize.mockRejectedValue(new DirectMediaMaterializationError("download-unavailable"));
    await expect(f.adapter.generate(input, signal)).rejects.toMatchObject({ failure: { phase: "download" } });
    const http = new Http(succeeded());
    const recovered = adapterFor(selected, http, f.store.current);
    await expect(recovered.adapter.downloadAccepted(signal)).resolves.toMatchObject({
      kind: "video", artifact: { task_id: input.task_id },
    });
    expect(http.requests.map(item => [item.method, item.path])).toEqual([["GET", "/api/v1/tasks/provider-video-task"]]);
    expect(recovered.store.events).toEqual(["require"]);
    await expect(adapterFor(selected, http).adapter.downloadAccepted(signal)).rejects.toThrow();
    expect(http.requests).toHaveLength(1);
  });

  it("does not echo a forged materialization reason or discard the accepted HappyWan task", async () => {
    const selected = model("happywan");
    const f = adapterFor(selected, new Http(accepted(), succeeded()));
    f.materialize.mockRejectedValue({ name: "DirectMediaMaterializationError", kind: "download-timeout?signature=secret" });
    await expect(f.adapter.generate(request(selected), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "DOWNLOAD_FAILED", detail: "DashScope video operation failed", retryable: false },
    });
    expect(f.materialize).toHaveBeenCalledOnce();
    expect(f.store.current?.state).toBe("polling");
  });

  it("does not authorize another transfer from serialized error text alone", async () => {
    const selected = model("happywan");
    const f = adapterFor(selected, new Http(accepted(), succeeded()));
    f.materialize.mockRejectedValue({ name: "DirectMediaMaterializationError", kind: "download-timeout" });
    await expect(f.adapter.generate(request(selected), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "DOWNLOAD_FAILED", retryable: false },
    });
    expect(f.materialize).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "deadline"] as const)("stops HappyWan transfer retries on %s", async stop => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const f = adapterFor(selected, http);
    const controller = new AbortController();
    f.materialize.mockImplementationOnce(async () => {
      if (stop === "cancel") controller.abort();
      else f.clock.nowMs = f.profile.limits.total_timeout_ms - f.profile.limits.retry_base_delay_ms;
      throw new DirectMediaMaterializationError("download-timeout");
    });
    await expect(f.adapter.generate(request(selected), controller.signal)).rejects.toMatchObject({
      failure: { code: stop === "cancel" ? "CANCELLED" : "DOWNLOAD_FAILED", retryable: false },
    });
    expect(f.materialize).toHaveBeenCalledOnce();
    expect(f.store.current?.state).toBe("polling");
    expect(http.requests.map(item => item.method)).toEqual(["POST", "GET"]);
  });

  it("submits the HappyWan text contract with all output controls at the 45-second boundary", async () => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http, undefined, resources, "video/quicktime");
    const parameters = {
      audio: false, duration: 45, output_format: "mov", ratio: "21:9",
      reference_task_type: "auto", resolution: "480P", return_last_frame: false, watermark: true,
    };
    const prompt = "光".repeat(25_000);
    await adapter.generate(request(selected, { width: 992, height: 432, parameters, prompt }), new AbortController().signal);
    expect(http.requests[0]?.json).toEqual({ model: "happywan", input: { prompt }, parameters });
  });

  it("rejects a HappyWan output whose verified container disagrees with the requested format", async () => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);
    await expect(adapter.generate(request(selected, { parameters: { output_format: "mov" } }), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "download" } });
  });

  it.each([
    { mode: "auto", kinds: ["last_frame"] },
    { mode: "auto", kinds: ["first_frame", "last_frame"] },
    { mode: "reference", kinds: ["reference_audio", "reference_video", "reference_image"] },
    { mode: "edit", kinds: ["reference_video", "reference_image"] },
    { mode: "extend", kinds: ["reference_video"] },
  ] as const)("preserves ordered HappyWan media and supports a media-only $mode request with $kinds", async ({ mode, kinds }) => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);
    const entries = kinds.map((kind, i) => ({ kind, url: `https://example.com/asset-${i}` }));
    await adapter.generate(request(selected, {
      prompt: "", source_media: entries, parameters: { reference_task_type: mode },
    }), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({
      input: { media: entries.map(({ kind, url }) => ({ type: kind, url })) },
      parameters: { reference_task_type: mode, ratio: "adaptive", duration: -1 },
    });
    expect((http.requests[0]?.json as { input: object }).input).not.toHaveProperty("prompt");
  });

  it("preserves all 70 references and independently enforces each HappyWan media quota", async () => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);
    const refs = (kind: "reference_image" | "reference_video" | "reference_audio", count: number) =>
      Array.from({ length: count }, (_, i) => ({ kind, url: `https://example.com/${kind}/${i}` }));
    const allowed = [...refs("reference_image", 50), ...refs("reference_video", 10), ...refs("reference_audio", 10)];
    await adapter.generate(request(selected, { source_media: allowed }), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({ input: { media: allowed.map(({ kind, url }) => ({ type: kind, url })) } });
    for (const overflow of [refs("reference_image", 51), refs("reference_video", 11), refs("reference_audio", 11)]) {
      await expect(adapter.generate(request(selected, { source_media: overflow }), new AbortController().signal))
        .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(http.requests).toHaveLength(2);
  });

  it("projects an authored HappyWan canvas and source duration, keeping explicit adaptive controls", async () => {
    const selected = model("happywan");
    const http = new Http(accepted(), succeeded(), accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);
    await adapter.generate(request(selected, { width: 834, height: 1112, minimum_duration_seconds: 12.5 }), new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({ parameters: { resolution: "720P", ratio: "3:4", duration: 13 } });
    await adapter.generate(request(selected, { parameters: { ratio: "adaptive", resolution: "480P", duration: -1 } }), new AbortController().signal);
    expect(http.requests[2]?.json).toMatchObject({ parameters: { resolution: "480P", ratio: "adaptive", duration: -1 } });
  });

  it.each([
    { mode: "reference", kinds: [] },
    { mode: "reference", kinds: ["first_frame"] },
    { mode: "auto", kinds: ["last_frame", "reference_image"] },
    { mode: "auto", kinds: ["last_frame", "last_frame"] },
    { mode: "edit", kinds: ["reference_image"] },
    { mode: "edit", kinds: ["reference_video"], settings: { duration: 2 } },
    { mode: "edit", kinds: ["reference_video"], settings: { ratio: "1:1" } },
    { mode: "extend", kinds: ["reference_video", "reference_audio"] },
    { mode: "extend", kinds: ["reference_video"], settings: { ratio: "16:9" } },
  ])("declines unsupported HappyWan $mode combinations before any HTTP", async ({ mode, kinds, settings }) => {
    const selected = model("happywan");
    const http = new Http();
    const { adapter, store } = adapterFor(selected, http);
    const entries = kinds.map((kind, i) => ({ kind, url: `https://example.com/asset-${i}` }));
    await expect(adapter.generate({
      ...request(selected), source_media: entries, parameters: { reference_task_type: mode, ...settings },
    } as ReturnType<typeof request>, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(http.requests).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });
  it.each([
    { modelId: "happyhorse-1.1-t2v", inputs: [] },
    { modelId: "happyhorse-1.1-i2v", inputs: [resource("first_frame")] },
    { modelId: "happyhorse-1.1-r2v", inputs: [resource("reference_image")] },
  ] as const)("sends the authored minimum duration for $modelId", async ({ modelId, inputs }) => {
    const selected = model(modelId);
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, { inputs, minimum_duration_seconds: 8 }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({ model: modelId, parameters: { duration: 8 } });
  });

  it.each([
    { minimum: 8, parameters: {}, duration: 8 },
    { minimum: 8.25, parameters: {}, duration: 9 },
    { minimum: 3, parameters: {}, duration: 5 },
    { minimum: 8, parameters: { duration: 12 }, duration: 12 },
  ])("sends a Wan3 duration covering $minimum seconds", async ({ minimum, parameters, duration }) => {
    const selected = model("wan3.0-video");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, {
      width: 1080,
      height: 1920,
      minimum_duration_seconds: minimum,
      parameters,
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({
      model: "wan3.0-video",
      parameters: { duration, ratio: "9:16", resolution: "1080P" },
    });
  });

  it.each([
    { minimum: 8, parameters: { duration: 5 } },
    { minimum: 30.01, parameters: {} },
  ])("rejects a Wan3 duration that cannot cover $minimum seconds before submission", async ({ minimum, parameters }) => {
    const selected = model("wan3.0-video");
    const http = new Http(accepted(), succeeded());
    const { adapter, store } = adapterFor(selected, http);

    await expect(adapter.generate(request(selected, {
      minimum_duration_seconds: minimum,
      parameters,
    }), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", phase: "configure", retryable: false },
    });
    expect(http.requests).toHaveLength(0);
    expect(store.events).toEqual([]);
  });

  it("sends Wan3 reference audio as its own typed media input rather than a timbre field", async () => {
    const selected=model("wan3.0-video"),http=new Http(accepted(),succeeded()),f=adapterFor(selected,http);
    await f.adapter.generate(request(selected,{inputs:[resource("reference_image"),resource("reference_audio")],parameters:{duration:12,audio:true}}),new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({model:"wan3.0-video",input:{media:[{type:"reference_image",url:"data:image/png;base64,AQ=="},{type:"reference_audio",url:expect.stringMatching(/^data:audio\/wav;base64,/)}]},parameters:{duration:12,audio:true,resolution:"1080P",ratio:"16:9"}});
    expect(JSON.stringify(http.requests[0]!.json)).not.toContain("reference_voice");
    expect(f.materialize).toHaveBeenCalledOnce();
  });
  it.each([{kinds:["first_frame","reference_audio"]},{kinds:["last_frame"]},{kinds:["first_frame","reference_image"]}] as const)("rejects unsupported Wan3 mixed first-frame inputs before any HTTP: $kinds",async({kinds})=>{
    const selected=model("wan3.0-video"),http=new Http(),f=adapterFor(selected,http);
    await expect(f.adapter.generate(request(selected,{inputs:kinds.map(kind=>resource(kind))}),new AbortController().signal)).rejects.toBeInstanceOf(ProviderOperationError);
    expect(http.requests).toHaveLength(0);expect(f.store.events).toEqual([]);
  });
  it("accepts Wan3 first/last frame and a 30-second request without legacy first-frame defaults",async()=>{
    const selected=model("wan3.0-video"),http=new Http(accepted(),succeeded()),f=adapterFor(selected,http);
    await f.adapter.generate(request(selected,{inputs:[resource("first_frame"),resource("last_frame")],parameters:{duration:30,audio:false}}),new AbortController().signal);
    expect(http.requests[0]!.json).toMatchObject({input:{media:[{type:"first_frame"},{type:"last_frame"}]},parameters:{duration:30,audio:false}});
  });
  it.each([
    ["InvalidParameter", "invalid_request"], ["InvalidParameter.DataInspection", "invalid_request"],
    ["AccessDenied", "permission"], ["InvalidApiKey", "permission"],
    ["Arrearage", "quota"], ["AllocationQuota.FreeTierOnly", "quota"],
    ["DataInspectionFailed", "content_policy"], ["IPInfringementSuspect", "content_policy"],
    ["InternalError", "upstream"], ["ServiceUnavailable", "upstream"],
    ["private-secret-code", "unknown"], [undefined, "unknown"], [42, "unknown"],
  ])("retains only a finite terminal failure class for %s without retrying", async (code, category) => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), reply({ output: { task_id: "provider-video-task", task_status: "FAILED", code, message: "sk-private-message https://private.example/prompt" } }));
    const f = adapterFor(selected, http);
    const error = await f.adapter.generate(request(selected), new AbortController().signal).catch(error => error);
    expect(error).toMatchObject({ failure: { code: "UPSTREAM_REJECTED", phase: "poll", retryable: false, detail: `DASHSCOPE_VIDEO_TERMINAL_FAILURE:${category}` } });
    expect(f.observeFailure.mock.calls[0]?.[0].failure).toMatchObject({ detail: `DASHSCOPE_VIDEO_TERMINAL_FAILURE:${category}` });
    expect(f.store.events.at(-1)).toBe("complete");
    expect(http.requests).toHaveLength(2);
    expect(f.materialize).not.toHaveBeenCalled();
    expect(JSON.stringify(error)).not.toMatch(/private|https:|prompt/u);
  });

  it.each([
    [400,"InvalidParameter","invalid_request","UPSTREAM_REJECTED",false],
    [403,"AccessDenied","permission","PERMISSION_DENIED",false],
    [400,"Arrearage","quota","UPSTREAM_REJECTED",false],
    [400,"DataInspectionFailed","content_policy","UPSTREAM_REJECTED",false],
    [429,"Throttling.AllocationQuota","quota","RATE_LIMITED",true],
    [400,"private-unknown-code","unknown","UPSTREAM_REJECTED",false],
  ] as const)("retains only bounded submit HTTP %s/%s evidence without redispatch",async(status,code,category,failureCode,retryable)=>{
    const selected:ModelDescriptor={...model("happyhorse-1.1-t2v"),model_id:"wan3.0-video"};
    const http=new Http({...reply({code,message:"sk-private-body https://private.example/result",request_id:"private-request-id"}),status});
    const f=adapterFor(selected,http),original=request(selected,{width:720,height:1280});
    const error=await f.adapter.generate(original,new AbortController().signal).catch(error=>error);
    expect(error).toMatchObject({failure:{code:failureCode,phase:"submit",retryable,detail:`DASHSCOPE_VIDEO_SUBMIT_REJECTION:${status}:${category}`}});
    expect(http.requests).toHaveLength(1);expect(f.store.events).toEqual([]);expect(f.observeFailure).not.toHaveBeenCalled();expect(f.materialize).not.toHaveBeenCalled();
    expect(http.requests[0]!.json).toEqual({model:"wan3.0-video",input:{prompt:"motion"},parameters:{duration:5,prompt_extend:true,ratio:"9:16",resolution:"720P",watermark:false}});
    const proof=providerAdapters.readDashScopeVideoSubmitRejection(error,original);
    expect(proof).toMatchObject({schema_version:1,kind:"dashscope-video-submit-rejection",http_status:status,failure_class:category,task_id:original.task_id,profile_id:original.selection.profile_id,provider_id:original.selection.provider_id,model_id:original.selection.model_id,correlation_id:original.correlation_id,code:failureCode,phase:"submit",retryable});
    expect(proof?.request_digest).toMatch(/^[a-f0-9]{64}$/u);expect(Object.isFrozen(proof)).toBe(true);
    expect(providerAdapters.readDashScopeVideoSubmitRejection(new ProviderOperationError(error.failure),original)).toBeUndefined();
    for(const changed of [{...original,prompt:"changed"},{...original,correlation_id:"correlation_01jv1111111111111111111111"},{...original,width:1280,height:720},{...original,selection:{...original.selection,profile_id:"provider_profile_01jv1111111111111111111111"}}])expect(providerAdapters.readDashScopeVideoSubmitRejection(error,changed)).toBeUndefined();
    expect(JSON.stringify({error,proof})).not.toMatch(/private|https:|motion/u);
  });

  it.each([
    ['{"code":"AccessDenied","code":"InvalidParameter"}',false],
    ['{"code":"AccessDenied","message":',false],
    [JSON.stringify({code:{private:"secret"},message:"private"}),true],
    [JSON.stringify({code:"AccessDenied",message:"x".repeat(16*1024)}),false],
  ]as const)("drops untrusted or oversized submit error fields",async(body,proven)=>{
    const selected=model("happyhorse-1.1-t2v"),http=new Http({status:400,headers:{},body:new TextEncoder().encode(body)}),f=adapterFor(selected,http),original=request(selected);
    const error=await f.adapter.generate(original,new AbortController().signal).catch(error=>error);
    expect(error.failure.detail).toBe("DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:unknown");
    const proof=providerAdapters.readDashScopeVideoSubmitRejection(error,original);
    if(proven)expect(proof).toMatchObject({failure_class:"unknown",http_status:400});else expect(proof).toBeUndefined();
    expect(JSON.stringify(error)).not.toMatch(/AccessDenied|InvalidParameter|private|secret/u);expect(http.requests).toHaveLength(1);
  });

  it.each([
    {task_id:"accepted-task"}, {output:{task_id:"accepted-task",task_status:"PENDING"}},
    {task_status:"PENDING"},{output:{task_status:"RUNNING"}},
    {status:"accepted"},{output:{status:"SUCCEEDED"}},
    {accepted:true},{output:{accepted:true}},
  ])("keeps contradictory received HTTP refusals unproven when task acceptance is present: %j",async evidence=>{
    const selected=model("happyhorse-1.1-t2v"),http=new Http({...reply({code:"InvalidParameter",...evidence}),status:400}),f=adapterFor(selected,http),original=request(selected);
    const error=await f.adapter.generate(original,new AbortController().signal).catch(error=>error);
    expect(error.failure.detail).toBe("DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:invalid_request");
    expect(providerAdapters.readDashScopeVideoSubmitRejection(error,original)).toBeUndefined();
    expect(http.requests).toHaveLength(1);expect(f.store.events).toEqual([]);expect(f.observeFailure).not.toHaveBeenCalled();
  });

  it.each([408,409,500])("never proves an ambiguous submit HTTP %s terminal",async status=>{
    const selected=model("happyhorse-1.1-t2v"),http=new Http({...reply({code:"InvalidParameter"}),status}),f=adapterFor(selected,http),original=request(selected);
    const error=await f.adapter.generate(original,new AbortController().signal).catch(error=>error);
    expect(providerAdapters.readDashScopeVideoSubmitRejection(error,original)).toBeUndefined();expect(http.requests).toHaveLength(1);expect(f.store.events).toEqual([]);
  });

  it("projects the manual portrait canvas into provider video parameters", async () => {
    const selected: ModelDescriptor = {
      ...model("happyhorse-1.1-t2v"),
      model_id: "wan3.0-video",
    };
    const http = new Http(accepted(), succeeded());
    const dimensions = { width: 1080, height: 1920 };
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(
      request(selected, dimensions),
      new AbortController().signal,
    );

    expect(http.requests[0]?.json).toMatchObject({
      parameters: { ratio: "9:16", resolution: "1080P" },
    });
  });

  it.each([
    [1920, 1080, "16:9", "1080P"],
    [1080, 1920, "9:16", "1080P"],
    [1280, 720, "16:9", "720P"],
    [720, 1280, "9:16", "720P"],
  ] as const)("projects %ix%i as %s at %s", async (width, height, ratio, resolution) => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), succeeded());
    const dimensions = { width, height };
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, dimensions), new AbortController().signal);

    expect(http.requests[0]?.json).toMatchObject({
      parameters: { ratio, resolution },
    });
  });

  it.each([
    [1920,1080,"16:9","1080P"],[1080,1920,"9:16","1080P"],
    [1280,720,"16:9","720P"],[720,1280,"9:16","720P"],
  ] as const)("projects reference video canvas %ix%i as %s at %s without changing reference inputs",async(width,height,ratio,resolution)=>{
    const selected=model("happyhorse-1.1-r2v"),http=new Http(accepted(),succeeded()),fixture=adapterFor(selected,http);
    await fixture.adapter.generate(request(selected,{width,height,inputs:[resource("reference_image")]}),new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({model:selected.model_id,input:{media:[{type:"reference_image"}]},parameters:{ratio,resolution,duration:5,watermark:false}});
    expect(http.requests.filter(call=>call.method==="POST")).toHaveLength(1);
  });
  it.each([
    {ratio:"16:9"},{resolution:"720P"},
  ])("rejects reference canvas conflicts before submission: %j",async parameters=>{
    const selected=model("happyhorse-1.1-r2v"),http=new Http(),fixture=adapterFor(selected,http);
    await expect(fixture.adapter.generate(request(selected,{width:1080,height:1920,inputs:[resource("reference_image")],parameters}),new AbortController().signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID",phase:"configure"}});
    expect(http.requests).toHaveLength(0);expect(fixture.materialize).not.toHaveBeenCalled();
  });
  it("preserves explicit reference-video parameters consistent with the authored canvas",async()=>{
    const selected=model("happyhorse-1.1-r2v"),http=new Http(accepted(),succeeded()),fixture=adapterFor(selected,http);
    await fixture.adapter.generate(request(selected,{width:1080,height:1920,inputs:[resource("reference_image")],parameters:{duration:7,prompt_extend:false,ratio:"9:16",resolution:"1080P"}}),new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({parameters:{duration:7,prompt_extend:false,ratio:"9:16",resolution:"1080P",watermark:false}});
  });
  it("preserves explicit parameters consistent with the requested dimensions", async () => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), succeeded());
    const dimensions = { width: 1080, height: 1920 };
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, {
      ...dimensions,
      parameters: { duration: 7, prompt_extend: false, ratio: "9:16", resolution: "1080P" },
    }), new AbortController().signal);

    expect(http.requests[0]?.json).toMatchObject({
      parameters: { duration: 7, prompt_extend: false, ratio: "9:16", resolution: "1080P", watermark: false },
    });
  });

  it("preserves explicit ratio and tier serialization for a non-default canvas", async () => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, {
      width: 1440,
      height: 1440,
      parameters: { ratio: "1:1", resolution: "1080P" },
    }), new AbortController().signal);

    expect(http.requests[0]?.json).toMatchObject({
      parameters: { ratio: "1:1", resolution: "1080P" },
    });
  });

  it.each([
    ["happyhorse-1.1-i2v", [resource("first_frame")]],
    ["happyhorse-1.1-r2v", [resource("reference_image")]],
  ] as const)("preserves explicit parameter serialization for %s", async (modelId, inputs) => {
    const selected = model(modelId);
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    const parameters = modelId === "happyhorse-1.1-i2v" ? { resolution: "1080P" } : { ratio: "1:1", resolution: "1080P" };
    await adapter.generate(request(selected, {
      width: 1440,
      height: 1440,
      inputs,
      parameters,
    }), new AbortController().signal);

    expect(http.requests[0]?.json).toMatchObject({
      parameters,
    });
  });

  it.each([
    ["conflicting ratio", { width: 1080, height: 1920 }, { ratio: "16:9" }],
    ["conflicting resolution", { width: 1080, height: 1920 }, { resolution: "720P" }],
    ["unsupported ratio", { width: 1080, height: 1800 }, {}],
    ["unsupported resolution", { width: 900, height: 1600 }, {}],
    ["implicit square canvas", { width: 1080, height: 1080 }, {}],
    ["implicit 4:3 canvas", { width: 1440, height: 1080 }, {}],
    ["non-default canvas without explicit tier", { width: 1080, height: 1080 }, { ratio: "1:1" }],
    ["non-default canvas without explicit ratio", { width: 1080, height: 1080 }, { resolution: "1080P" }],
    ["unsupported explicit ratio", { width: 1080, height: 1920 }, { ratio: "2:1" }],
    ["unsupported explicit resolution", { width: 1080, height: 1920 }, { resolution: "2160P" }],
    ["invalid explicit ratio for a non-default canvas", { width: 1440, height: 1440 }, { ratio: "2:1", resolution: "1080P" }],
    ["invalid explicit tier for a non-default canvas", { width: 1440, height: 1440 }, { ratio: "1:1", resolution: "2160P" }],
  ] as const)("rejects %s before submitting provider work", async (_label, dimensions, parameters) => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), succeeded());
    const { adapter, store } = adapterFor(selected, http);

    await expect(adapter.generate(
      request(selected, { ...dimensions, parameters }),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID", phase: "configure" } });
    expect(http.requests).toEqual([]);
    expect(store.events).toEqual([]);
  });

  it("accepts the current submit wrapper without requiring unused poll metadata", async () => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(reply({
      code: null,
      message: "",
      output: { task_id: "provider-video-task", task_status: "PENDING" },
      request_id: "request-token-plan-video",
      status_code: 200,
      usage: null,
    }), reply({
      output: {
        task_id: "provider-video-task",
        task_status: "RUNNING",
        provider_metadata: { queue: 1 },
      },
    }), reply({
      output: {
        task_id: "provider-video-task",
        task_status: "SUCCEEDED",
        video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4",
      },
      usage: null,
    }));
    const { adapter, store } = adapterFor(selected, http);

    await expect(adapter.generate(request(selected), new AbortController().signal))
      .resolves.toMatchObject({ duration_seconds: 5, mime_type: "video/mp4" });
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
  });

  it("materializes the current Wan 3 poll envelope with provider usage metadata", async () => {
    const selected: ModelDescriptor = {
      ...model("happyhorse-1.1-t2v"),
      model_id: "wan3.0-video",
    };
    // Wan 3 API reference (2026-09-23): fps is provider usage metadata.
    const terminal = {
      output: {
        end_time: "2026-09-23 12:02:10.000",
        orig_prompt: "motion",
        scheduled_time: "2026-09-23 12:00:01.000",
        submit_time: "2026-09-23 12:00:00.000",
        task_id: "provider-video-task",
        task_status: "SUCCEEDED",
        video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4",
      },
      request_id: "request-token-plan-video",
      usage: {
        duration: 5,
        fps: 30,
        input_video_duration: 0,
        output_video_duration: 5,
        ratio: "16:9",
        SR: 720,
        video_count: 1,
      },
    };
    const http = new Http(accepted(), reply(terminal));
    const { adapter } = adapterFor(selected, http);

    await expect(adapter.generate(request(selected), new AbortController().signal))
      .resolves.toMatchObject({ duration_seconds: 5, mime_type: "video/mp4" });
  });

  it("submits, binds, polls, and materializes text-to-video on fixed paths", async () => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), succeeded());
    const { adapter, materialize, store } = adapterFor(selected, http);

    const result = await adapter.generate(
      request(selected),
      new AbortController().signal,
    );

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/services/aigc/video-generation/video-synthesis",
      "GET /api/v1/tasks/provider-video-task",
    ]);
    expect(http.requests[0]).toMatchObject({
      headers: { accept: "application/json", "x-dashscope-async": "enable" },
      json: {
        input: { prompt: "motion" },
        model: "happyhorse-1.1-t2v",
        parameters: {
          duration: 5,
          prompt_extend: true,
          ratio: "16:9",
          resolution: "1080P",
          watermark: false,
        },
      },
      operation: "non-idempotent-submit",
    });
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
    expect(materialize).toHaveBeenCalledWith(
      {
        expected_kind: "video",
        source: {
          kind: "url",
          url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4?signature=secret",
        },
        task_id: TASK_ID,
      },
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({
      adapter: ADAPTER,
      duration_seconds: 5,
      height: 1080,
      width: 1920,
    });
  });

  it.each([
    ["mismatched task", { task_id: "another-task", task_status: "SUCCEEDED", video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4" }],
    ["missing result URL", { task_id: "provider-video-task", task_status: "SUCCEEDED" }],
    ["unknown task state", { task_id: "provider-video-task", task_status: "COMPLETED" }],
    ["invalid task ID", { task_id: 42, task_status: "RUNNING" }],
    ["insecure result URL", { task_id: "provider-video-task", task_status: "SUCCEEDED", video_url: "http://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4" }],
    ["credential-bearing URL", { task_id: "provider-video-task", task_status: "SUCCEEDED", video_url: "https://user:password@dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4" }],
  ])("rejects %s before materializing", async (_label, output) => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), reply({ output }));
    const { adapter, materialize } = adapterFor(selected, http);

    await expect(adapter.generate(request(selected), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });
    expect(materialize).not.toHaveBeenCalled();
  });

  it.each([
    ["duplicate keys", '{"output":{"task_id":"provider-video-task","task_status":"RUNNING","task_status":"SUCCEEDED","video_url":"https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/video.mp4"}}'],
    ["oversized metadata", JSON.stringify({ output: { task_id: "provider-video-task", task_status: "RUNNING" }, metadata: "x".repeat(1_048_576) })],
    ["excessive metadata depth", '{"output":{"task_id":"provider-video-task","task_status":"RUNNING"},"metadata":' + '['.repeat(65) + '0' + ']'.repeat(65) + '}'],
  ])("rejects %s in the provider envelope", async (_label, body) => {
    const selected = model("happyhorse-1.1-t2v");
    const http = new Http(accepted(), {
      body: new TextEncoder().encode(body), headers: {}, status: 200,
    });
    const { adapter, materialize } = adapterFor(selected, http);

    await expect(adapter.generate(request(selected), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });
    expect(materialize).not.toHaveBeenCalled();
  });

  it.each([
    ["happyhorse-1.1-i2v", [resource("first_frame")], {
      media: [{ type: "first_frame", url: "data:image/png;base64,AQ==" }],
      prompt: "motion",
    }],
    ["happyhorse-1.1-r2v", [resource("reference_image")], {
      media: [{ type: "reference_image", url: "data:image/png;base64,AQ==" }],
      prompt: "motion",
    }],
  ] as const)("maps task-owned media for %s", async (modelId, inputs, expectedInput) => {
    const selected = model(modelId);
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(
      request(selected, { inputs }),
      new AbortController().signal,
    );

    expect(http.requests[0]!.json).toMatchObject({
      input: expectedInput,
      model: modelId,
    });
  });

  it("accepts only the provider-reported role for a dynamic video-only model", async () => {
    const authority = tokenPlanVideoParameterValidator({
      capabilities: ["video"],
      input_modalities: ["text", "video"],
      model_id: "future-video-reference",
    });
    const selected: ModelDescriptor = {
      ...model("happyhorse-1.1-t2v"),
      input_modalities: ["text", "video"],
      model_id: "future-video-reference",
      parameter_schema: authority.parameters.parameter_schema,
      version: "provider-discovered",
    };
    const http = new Http(accepted(), succeeded());
    const { adapter } = adapterFor(selected, http);

    await adapter.generate(request(selected, {
      inputs: [resource("reference_video")],
    }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({
      input: {
        media: [{
          type: "reference_video",
          url: "data:video/mp4;base64,Ag==",
        }],
        prompt: "motion",
      },
      model: "future-video-reference",
    });
    await expect(adapter.generate(request(selected, {
      inputs: [resource("reference_image")],
    }), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(http.requests).toHaveLength(2);
  });

  it("resumes a persisted provider task without resubmitting or resolving inputs", async () => {
    const selected = model("happyhorse-1.1-i2v");
    const selectedProfile = profile(selected);
    const selectedBinding = binding(selected);
    const originalRequest = request(selected, { inputs: [resource("first_frame")] });
    const persisted = createDirectMediaTaskRecovery({
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "provider-video-task",
      model: selected,
      profile: selectedProfile,
      protocol: selectedBinding.protocol,
      request_digest: createHash("sha256").update(canonicalProviderJson(originalRequest)).digest("hex"),
      snapshot: snapshot(selectedProfile),
      task_id: TASK_ID,
    });
    const http = new Http(succeeded());
    const { adapter, store } = adapterFor(selected, http, persisted);

    await adapter.generate(
      originalRequest,
      new AbortController().signal,
    );

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/v1/tasks/provider-video-task",
    ]);
    expect(store.events).toEqual(["require", "state:polling", "complete"]);
  });

  it("rejects a persisted provider task without its request digest before HTTP", async () => {
    const selected = model("happyhorse-1.1-i2v");
    const selectedProfile = profile(selected);
    const persisted = createDirectMediaTaskRecovery({
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "provider-video-task",
      model: selected,
      profile: selectedProfile,
      protocol: binding(selected).protocol,
      snapshot: snapshot(selectedProfile),
      task_id: TASK_ID,
    });
    const http = new Http();
    const { adapter, store } = adapterFor(selected, http, persisted);

    await expect(adapter.generate(
      request(selected, { inputs: [resource("first_frame")] }),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });

    expect(http.requests).toHaveLength(0);
    expect(store.events).toEqual([]);
  });
});


it("uses first-frame media and a resolution tier without text-video aspect parameters", async () => {
  const selected = model("happyhorse-1.1-i2v"), http = new Http(accepted(), succeeded()), f = adapterFor(selected, http);
  await f.adapter.generate(request(selected, { width: 1280, height: 720, inputs: [resource("first_frame")] }), new AbortController().signal);
  expect(http.requests[0]!.json).toMatchObject({ input: { media: [{ type: "first_frame", url: "data:image/png;base64,AQ==" }] } });
  expect(http.requests[0]!.json!.parameters).toEqual({ duration: 5, resolution: "720P", watermark: false });
});


it("rejects text-video ratio parameters for source-aspect first-frame generation before submit", async () => {
  const selected = model("happyhorse-1.1-i2v"), http = new Http(accepted(), succeeded()), f = adapterFor(selected, http);
  await expect(f.adapter.generate(request(selected, { inputs: [resource("first_frame")], parameters: { ratio: "1:1" } }), new AbortController().signal))
    .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
  expect(http.requests).toHaveLength(0);
});

function referenceAudioResolver(samples:number,contentType="audio/wav"):DirectMediaResourceResolver{
 return {async resolve({expected_kind}){
  const bytes=contentType==="audio/wav"?pcmReference(samples):Uint8Array.of(73,68,51,4);
  return {content_type:contentType,filename:"voice.wav",size:bytes.length,grant:mediaBoundary.grantIssuer.issue({byte_length:bytes.length,content_type:contentType,filename:"voice.wav",kind:expected_kind,async *open(){yield bytes;}})};
 }};
}
function pcmReference(samples:number){
 const bytes=new Uint8Array(44+samples*2),view=new DataView(bytes.buffer),tag=(at:number,value:string)=>bytes.set(new TextEncoder().encode(value),at);
 tag(0,"RIFF");view.setUint32(4,bytes.length-8,true);tag(8,"WAVE");tag(12,"fmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,48000,true);view.setUint32(28,96000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,"data");view.setUint32(40,samples*2,true);return bytes;
}
it.each(["wan3.0-video","happywan"] as const)("uploads only the task video for %s and preserves source order", async modelId => {
  const selected = model(modelId), http = new Http(accepted(), succeeded());
  const url = "https://files.example.com/bin/source.mp4";
  const upload = vi.fn(async () => [url]);
  const fixture = adapterFor(selected,http,undefined,resources,"video/mp4",upload);
  await fixture.adapter.generate(request(selected, { source_media: [resource("reference_image"),resource("reference_video")] }),new AbortController().signal);
  expect(http.requests[0]?.json).toMatchObject({input:{media:[{type:"reference_image",url:"data:image/png;base64,AQ=="},{type:"reference_video",url}]}});
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload).toHaveBeenCalledWith([expect.objectContaining({content_type:"video/mp4",filename:"reference.mp4"})],expect.any(AbortSignal));
  expect(http.requests[0]?.headers).not.toHaveProperty("x-dashscope-ossresourceresolve");
});
it("publishes six selected local videos together and preserves mixed source order", async () => {
  const selected = model("happywan");
  const http = new Http(accepted(), succeeded());
  const urls = Array.from({length:6}, (_, i) => `https://selected-video.beacon.host/video-${i+1}.mp4`);
  const upload = vi.fn<TemporaryVideoUpload>(async () => urls);
  const fixture = adapterFor(selected, http, undefined, resources, "video/mp4", upload);
  const authored = "https://media.example.test/reference.mp4";
  const local = urls.map((_, i) => {
    const item = resource("reference_video");
    return {...item, resource:{...item.resource, id:item.resource.id.slice(0,-1)+i}};
  });
  await fixture.adapter.generate(request(selected,{source_media:[
    local[0], {kind:"reference_video",url:authored}, ...local.slice(1),
  ]}), new AbortController().signal);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0]?.[0]).toHaveLength(6);
  expect(http.requests[0]?.json).toMatchObject({input:{media:[urls[0],authored,...urls.slice(1)].map(url => ({type:"reference_video",url}))}});
});
it("submits a Wan3 HTTPS reference video without resolving it locally", async () => {
  const selected = model("wan3.0-video"), http = new Http(accepted(), succeeded()), { adapter } = adapterFor(selected, http);
  const url = "https://files.example.com/reference.mp4";
  expect(binding(selected).protocol.input_roles).toContain("reference_video");
  await adapter.generate(request(selected, { source_media: [{kind: "reference_video", url}] }), new AbortController().signal);
  expect(http.requests[0]?.json).toMatchObject({input: {media: [{type: "reference_video", url}]}});
});
it("restricts HappyHorse R2V to its documented reference images", async () => {
  const selected = model("happyhorse-1.1-r2v");
  expect(binding(selected).protocol.input_roles).toEqual(["reference_image"]);
  const http = new Http();
  await expect(adapterFor(selected,http).adapter.generate(request(selected,{inputs:[resource("reference_video")]}),new AbortController().signal)).rejects.toThrow();
  expect(http.requests).toHaveLength(0);
});
it("rejects more than fifteen measured seconds of Wan3 reference audio before submit",async()=>{
 const selected=model("wan3.0-video"),http=new Http(accepted(),succeeded()),f=adapterFor(selected,http,undefined,referenceAudioResolver(8*48000)),a=resource("reference_audio"),b={...a,resource:{...a.resource,id:"res_01jv000000000000000000000b"}};
 await expect(f.adapter.generate(request(selected,{inputs:[a,b]}),new AbortController().signal)).rejects.toThrow();expect(http.requests).toHaveLength(0);
});
it("validates Wan3 audio duration before publishing an earlier video", async () => {
  const selected = model("wan3.0-video");
  const http = new Http();
  const upload = vi.fn(async () => ["https://files.example.com/video.mp4"]);
  const resolver = { ...referenceAudioResolver(16 * 48000), resolveVideoUpload: resources.resolve };
  const { adapter } = adapterFor(selected, http, undefined, resolver, "video/mp4", upload);
  await expect(adapter.generate(request(selected, { inputs: [resource("reference_video"), resource("reference_audio")] }),
    new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
  expect(upload).not.toHaveBeenCalled();
  expect(http.requests).toHaveLength(0);
});
it("refuses unmeasured Wan3 compressed reference audio before a paid submit",async()=>{
 const selected=model("wan3.0-video"),http=new Http(accepted(),succeeded()),f=adapterFor(selected,http,undefined,referenceAudioResolver(48000,"audio/mpeg"));
 await expect(f.adapter.generate(request(selected,{inputs:[resource("reference_audio")]}),new AbortController().signal)).rejects.toThrow();expect(http.requests).toHaveLength(0);
});

it("accepts exactly fifteen measured seconds of canonical Wan3 reference audio",async()=>{
 const selected=model("wan3.0-video"),http=new Http(accepted(),succeeded()),f=adapterFor(selected,http,undefined,referenceAudioResolver(15*48000/2)),a=resource("reference_audio"),b={...a,resource:{...a.resource,id:"res_01jv000000000000000000000b"}};
 await f.adapter.generate(request(selected,{inputs:[a,b]}),new AbortController().signal);expect(http.requests).toHaveLength(2);
});

it.each([false, true])("downloads the HappyWan last frame without republishing its video (retry=%s)", async retry => {
  const selected = model("happywan");
  const http = new Http(accepted(), reply({ output: {
    task_id: "provider-video-task", task_status: "SUCCEEDED",
    video_url: "https://results.example.com/film.mp4", last_frame_url: "https://results.example.com/end.jpg",
  } }));
  const { adapter, materialize } = adapterFor(selected, http);
  const original = materialize.getMockImplementation()!;
  if (retry) materialize.mockImplementationOnce(original)
    .mockRejectedValueOnce(new DirectMediaMaterializationError("download-timeout"));
  materialize.mockImplementation(async input => input.expected_kind === "video" ? original(input) :
    directMediaMaterializedResultSchema.parse({
      kind: "image", task_id: TASK_ID, width: 1920, height: 1080, mime_type: "image/jpeg",
      artifact: { schema_version: 1, id: "art_01jv0000000000000000000001", kind: "image", task_id: TASK_ID, digest: "c".repeat(64) },
    }));
  const result = await adapter.generate(request(selected, { parameters: { return_last_frame: true } }), new AbortController().signal);
  expect(result.last_frame?.digest).toBe("c".repeat(64));
  expect(materialize.mock.calls.map(([input]) => input.expected_kind))
    .toEqual(retry ? ["video", "image", "image"] : ["video", "image"]);
  expect(http.requests.map(item => item.method)).toEqual(["POST", "GET"]);
});

it("preserves mixed HappyWan resource and OSS order and opts into server-side OSS resolution", async () => {
  const selected = model("happywan");
  const http = new Http(accepted(), succeeded());
  const { adapter } = adapterFor(selected, http);
  const url = "oss://dashscope-instant/model/work/clip.mov";
  await adapter.generate(request(selected, { source_media: [
    resource("reference_image"), { kind: "reference_video", url },
  ] }), new AbortController().signal);
  expect(http.requests[0]?.headers).toMatchObject({ "x-dashscope-ossresourceresolve": "enable" });
  expect(http.requests[0]?.json).toMatchObject({ input: { media: [
    { type: "reference_image", url: "data:image/png;base64,AQ==" }, { type: "reference_video", url },
  ] } });
});
