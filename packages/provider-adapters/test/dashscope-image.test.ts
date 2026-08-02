import { describe, expect, it, vi } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfile,
} from "@onepix/model-ports";
import {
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

function profile(selectedModels: readonly ModelDescriptor[]): SafeProviderProfile {
  return {
    adapter: ADAPTER,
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
  };
}

function snapshot(selectedProfile: SafeProviderProfile): ProviderConfigSnapshot {
  const imageModel = selectedProfile.models.find((entry) => entry.capabilities.includes("image"));
  if (imageModel === undefined) throw new Error("Expected an image model");
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: imageModel.model_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 10,
    schema_version: 3,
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
    selection: { model_id: selectedModel.model_id, provider_id: selectedModel.provider_id },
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

  async materialize(input: DirectMediaMaterializationRequest): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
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

function syncSuccess(url = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/image.png") {
  return reply({
    output: {
      choices: [{
        finish_reason: "stop",
        message: { content: [{ image: url }], role: "assistant" },
      }],
    },
    request_id: "request-image-1",
    usage: { image_count: 1 },
  });
}

function accepted(taskId = "task-image-1") {
  return reply({ output: { task_id: taskId, task_status: "PENDING" }, request_id: "request-image-1" });
}

function poll(status: "PENDING" | "RUNNING" | "SUCCEEDED", url?: string) {
  return reply({
    output: {
      ...(status === "SUCCEEDED" ? {
        choices: [{ message: { content: [{ image: url ?? "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/async.png", type: "image" }], role: "assistant" } }],
        end_time: "2026-08-02 18:00:02.000",
        finished: true,
        scheduled_time: "2026-08-02 18:00:01.000",
        submit_time: "2026-08-02 18:00:00.000",
      } : {
        finished: false,
        submit_time: "2026-08-02 18:00:00.000",
      }),
      task_id: "task-image-1",
      task_status: status,
    },
    request_id: "request-image-1",
    ...(status === "SUCCEEDED" ? { usage: { height: 2048, image_count: 1, width: 2048 } } : {}),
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
  return {
    adapter: new DashScopeImageAdapter(selectedProfile, selectedModel, selectedBinding, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      control: http,
      materializer,
      media: http,
      observe_failure: async ({ recovery }) => ({
        digest: "f".repeat(64),
        kind: "safe-failure" as const,
        task_id: recovery.identity.task_id,
      }),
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

describe("DashScope Image adapter", () => {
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
    const { adapter } = adapterFor(selectedModel, http, { recovery: persisted, selectedBinding, store });

    await adapter.generate(request(selectedModel), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/v1/tasks/task-image-1",
    ]);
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
      reply({ output: { task_id: "task-image-1", task_status: "CANCELED" }, request_id: "request-image-1" }),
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
    const http = new ScriptedHttp(syncSuccess("http://dashscope-result.example/image.png"));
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

  it("records a safe terminal failure for malformed asynchronous success output", async () => {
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
    expect(store.events).toEqual(["bind", "state:polling", "complete"]);
    expect(store.completions[0]!.observation).toMatchObject({ kind: "safe-failure", task_id: TASK_ID });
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

  it("requires dashscope-managed output policy and exact protocol identity", () => {
    const selectedModel = model("wan2.7-image");
    const exact = binding(selectedModel);
    const { digest: _digest, ...body } = exact.protocol;
    const wrongPolicy = createDirectMediaModelBinding({
      model: selectedModel,
      parameters: exact.parameters,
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
    expect(() => createDashScopeRegistration(selectedProfile, allBindings.slice(0, -1), dependencies)).toThrow(TypeError);
    expect(() => createDashScopeRegistration(selectedProfile, [...allBindings, allBindings[1]!], dependencies)).toThrow(TypeError);
  });
});
