import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  generationArtifactRefSchema,
  generationResourceRefSchema,
  ProviderOperationError,
  type GenerationArtifactRef,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
  type WorkflowCancelRequest,
  type WorkflowCollectRequest,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";
import {
  ComfyUiConnectionLostError,
  ComfyUiWorkflowAdapter,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  WorkflowTaskBindingStore,
  WorkflowSpeechAdapter,
  compileComfyUiBundle,
  createComfyUiRegistration,
  createProviderConfigSnapshot,
  type ComfyUiHistory,
  type ComfyUiOutputFile,
  type ComfyUiQueueState,
  type ComfyUiTransportPort,
  type ComfyUiWorkflowMaterializeRequest,
  type ComfyUiWorkflowBundle,
  type ProviderSemaphoreClock,
  type ResolvedWorkflowResource,
} from "@onepix/provider-adapters";
import { comfyUiPromptResponseSchema, parseComfyUiHistory } from "../src/comfyui/schemas.js";
import { ComfyUiLocalTransport } from "@onepix/provider-adapters/node";
import {
  createLocalServiceCapability,
} from "@onepix/resources/node";
import type { LocalServiceCapability } from "@onepix/resources";
import {
  startProviderFixtureServer,
  type ProviderFixtureServer,
} from "@onepix/testing/provider-fixture";

const ADAPTER = { id: "comfyui", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const OTHER_TASK_ID = "task_01j00000000000000000000001" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const PROMPT_ID = "prompt_01";
const CLIENT_ID = "client_01j00000000000000000000000";

it("accepts an acknowledged prompt and its validated output independently of optional scheduler metadata", () => {
  expect(comfyUiPromptResponseSchema.parse({prompt_id:PROMPT_ID,number:-0.5,node_errors:{}})).toEqual({prompt_id:PROMPT_ID});
  const history = { [PROMPT_ID]: {outputs:{},status:{completed:true,status_str:"success"},meta:{execution_ms:9}} };
  expect(parseComfyUiHistory(new TextEncoder().encode(JSON.stringify(history)),PROMPT_ID)).toMatchObject({completed:true});
});

it("extracts only the bound media file fields from a video node's preview descriptor", () => {
  const file = { filename: "shot.mp4", subfolder: "", type: "output" };
  const history = { [PROMPT_ID]: {
    outputs: { "3": { gifs: [{ ...file, format: "video/h264-mp4", frame_rate: 24 }] } },
    status: { completed: true, status_str: "success" },
  } };
  const body = new TextEncoder().encode(JSON.stringify(history));
  expect(parseComfyUiHistory(body, PROMPT_ID)?.outputs["3"]?.gifs).toEqual([file]);
});

const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["workflow"],
  input_modalities: ["text", "image"],
  model_id: "workflow-runtime",
  output_modalities: ["image"],
  parameter_schema: {},
  provider_id: "comfyui.local",
  verified: true,
  version: "2026-07-31",
};

const PROFILE = {
  adapter: ADAPTER,
  alias: "comfyui",
  config: {},
  credential_kind: "none",
  display_name: "Local ComfyUI",
  enabled: true,
  endpoint: {
    kind: "comfyui-local",
    origin: "http://127.0.0.1:8188",
    progress: "http",
    proxy: null,
  },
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
  provider_id: "comfyui.local",
  result_origins: [],
  template_id: "comfyui-local",
  template_version: 1,
} satisfies SafeProviderProfileV4;

const SPEECH_MODEL: ModelDescriptor = {
  ...MODEL,
  capabilities: ["speech", "workflow"],
  output_modalities: ["audio"],
};

const SPEECH_PROFILE = {
  ...PROFILE,
  models: [SPEECH_MODEL],
} satisfies SafeProviderProfileV4;

const BUNDLE = compileComfyUiBundle({
  path: "selfhost/image_fixture.json",
  text: JSON.stringify({
    "1": {
      _meta: { title: "$prompt.text!, $seed.value" },
      class_type: "PromptNode",
      inputs: { text: "original", value: 7 },
    },
    "2": {
      _meta: { title: "$image.~image!" },
      class_type: "LoadImage",
      inputs: { image: "placeholder.png" },
    },
    "3": {
      _meta: { title: "Reviewed output" },
      class_type: "SaveImage",
      inputs: { images: ["1", 0] },
    },
  }),
});

const TTS_BUNDLE = compileComfyUiBundle({
  path: "selfhost/tts-edge.json",
  text: JSON.stringify({
    "1": {
      _meta: { title: "$text.value!" },
      class_type: "PrimitiveStringMultiline",
      inputs: { value: "fixture speech" },
    },
    "2": {
      _meta: { title: "$voice.value" },
      class_type: "PrimitiveStringMultiline",
      inputs: { value: "fixture-voice" },
    },
    "3": {
      _meta: { title: "$speed.value" },
      class_type: "FloatNode",
      inputs: { value: 1 },
    },
    "4": {
      _meta: { title: "Reviewed audio output" },
      class_type: "SaveAudioMP3",
      inputs: { audio: ["1", 0] },
    },
  }),
});

const RESOURCE = generationResourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_01j00000000000000000000000",
  schema_version: 1,
  task_id: TASK_ID,
});

const ARTIFACT: GenerationArtifactRef = generationArtifactRefSchema.parse({
  digest: "c".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "image",
  schema_version: 1,
  task_id: TASK_ID,
});

const AUDIO_ARTIFACT: GenerationArtifactRef = generationArtifactRefSchema.parse({
  digest: "d".repeat(64),
  id: "art_01j00000000000000000000001",
  kind: "audio",
  schema_version: 1,
  task_id: TASK_ID,
});

const SPEECH_ARTIFACT = Object.freeze({
  digest: "d".repeat(64),
  id: "art_01j00000000000000000000001",
  kind: "audio" as const,
  schema_version: 1 as const,
  task_id: TASK_ID,
});

const OUTPUT: ComfyUiOutputFile = {
  filename: "fixture.png",
  subfolder: "outputs",
  type: "output",
};

const AUDIO_OUTPUT: ComfyUiOutputFile = {
  filename: "fixture.mp3",
  subfolder: "outputs",
  type: "output",
};

const SPEECH_FINALIZER = Object.freeze({
  async finalize() {
    return {
      artifact: SPEECH_ARTIFACT,
      channels: 1,
      duration_seconds: 1,
      format: "mp3" as const,
      sample_rate: 24_000,
    };
  },
});

class TestClock implements ProviderSemaphoreClock {
  nowMs = 1_752_000_000_000;

  now(): number {
    return this.nowMs;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

class FakeTransport implements ComfyUiTransportPort {
  readonly deleted: string[] = [];
  readonly prompts: Array<{ readonly client_id: string; readonly prompt: Record<string, unknown> }> = [];
  readonly uploaded: ResolvedWorkflowResource[] = [];
  historyResult: ComfyUiHistory | undefined = successfulHistory([OUTPUT]);
  historyImplementation: ((promptId: string, signal: AbortSignal) => Promise<ComfyUiHistory | undefined>) | undefined;
  promptId = PROMPT_ID;
  queueResult: ComfyUiQueueState = { pending_prompt_ids: [], running_prompt_ids: [] };
  queueImplementation: ((signal: AbortSignal) => Promise<ComfyUiQueueState>) | undefined;
  submitImplementation: ((signal: AbortSignal) => Promise<{ readonly prompt_id: string }>) | undefined;
  waitImplementation: ((clientId: string, promptId: string, signal: AbortSignal) => Promise<"success">) | undefined;
  historyCalls = 0;
  interruptCalls = 0;
  queueCalls = 0;

  async deletePending(promptId: string, _signal: AbortSignal): Promise<void> {
    this.deleted.push(promptId);
  }

  history(promptId: string, signal: AbortSignal): Promise<ComfyUiHistory | undefined> {
    this.historyCalls += 1;
    return this.historyImplementation?.(promptId, signal) ?? Promise.resolve(this.historyResult);
  }

  interrupt(_signal: AbortSignal): Promise<void> {
    this.interruptCalls += 1;
    return Promise.resolve();
  }

  queue(signal: AbortSignal): Promise<ComfyUiQueueState> {
    this.queueCalls += 1;
    return this.queueImplementation?.(signal) ?? Promise.resolve(this.queueResult);
  }

  submit(
    prompt: Record<string, unknown>,
    clientId: string,
    signal: AbortSignal,
  ): Promise<{ readonly prompt_id: string }> {
    this.prompts.push({ client_id: clientId, prompt });
    return this.submitImplementation?.(signal) ?? Promise.resolve({ prompt_id: this.promptId });
  }

  upload(resource: ResolvedWorkflowResource, _signal: AbortSignal): Promise<{ readonly name: string; readonly subfolder: string; readonly type: "input" }> {
    this.uploaded.push(resource);
    return Promise.resolve({ name: "uploaded.png", subfolder: "", type: "input" });
  }

  viewUrl(output: ComfyUiOutputFile): string {
    const query = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder,
      type: output.type,
    });
    return `http://127.0.0.1:8188/view?${query.toString()}`;
  }

  waitForCompletion(clientId: string, promptId: string, signal: AbortSignal): Promise<"success"> {
    return this.waitImplementation?.(clientId, promptId, signal) ?? Promise.resolve("success");
  }
}

function successfulHistory(files: readonly ComfyUiOutputFile[]): ComfyUiHistory {
  return {
    completed: true,
    outputs: { "3": { images: files } },
    status: "success",
  };
}

function submitRequest(overrides: Partial<WorkflowSubmitRequest> = {}): WorkflowSubmitRequest {
  return {
    artifacts: [],
    correlation_id: CORRELATION_ID,
    parameters: { prompt: "A quiet city", seed: 42 },
    resources: [RESOURCE],
    selection: {
      model_id: MODEL.model_id,
      profile_id: PROFILE.profile_id,
      provider_id: MODEL.provider_id,
      workflow_id: BUNDLE.descriptor.workflow_id,
    },
    task_id: TASK_ID,
    ...overrides,
  };
}

function speechRequest(overrides: Partial<SpeechSynthesisRequest> = {}): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 60, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "mp3",
    speed: 1.25,
    task_id: TASK_ID,
    text: "A reviewed narration",
    voice: "fixture-voice",
    ...overrides,
  };
}

function collectRequest(overrides: Partial<WorkflowCollectRequest> = {}): WorkflowCollectRequest {
  return {
    correlation_id: CORRELATION_ID,
    external_task_ref: PROMPT_ID,
    profile_id: PROFILE.profile_id,
    task_id: TASK_ID,
    ...overrides,
  };
}

function cancelRequest(overrides: Partial<WorkflowCancelRequest> = {}): WorkflowCancelRequest {
  return {
    correlation_id: CORRELATION_ID,
    external_task_ref: PROMPT_ID,
    profile_id: PROFILE.profile_id,
    task_id: TASK_ID,
    ...overrides,
  };
}

function resource(): ResolvedWorkflowResource {
  return {
    content_type: "image/png",
    filename: "source.png",
    size: 4,
    stream: (async function* () { yield new Uint8Array([1, 2, 3, 4]); })(),
  };
}

function adapterFor(
  transport: ComfyUiTransportPort,
  options: {
    readonly clock?: TestClock;
    readonly materialize?: (input: ComfyUiWorkflowMaterializeRequest, signal: AbortSignal) => Promise<GenerationArtifactRef>;
    readonly profile?: SafeProviderProfileV4;
    readonly bindings?: WorkflowTaskBindingStore;
    readonly bundle?: ComfyUiWorkflowBundle;
    readonly concurrency?: ProviderConcurrencyRegistry;
    readonly resolveResource?: () => Promise<ResolvedWorkflowResource>;
    readonly snapshot_id?: typeof SNAPSHOT_ID;
  } = {},
): { readonly adapter: ComfyUiWorkflowAdapter; readonly clock: TestClock; readonly bindings: WorkflowTaskBindingStore } {
  const clock = options.clock ?? new TestClock();
  const bindings = options.bindings ?? new WorkflowTaskBindingStore();
  return {
    adapter: new ComfyUiWorkflowAdapter(options.profile ?? PROFILE, MODEL, options.bundle ?? BUNDLE, {
      bindings,
      clientId: () => CLIENT_ID,
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      materializer: {
        materialize: options.materialize ?? (() => Promise.resolve(ARTIFACT)),
      },
      resources: {
        resolve: vi.fn(options.resolveResource ?? (() => Promise.resolve(resource()))),
      },
      snapshot_id: options.snapshot_id ?? SNAPSHOT_ID,
      transport,
    }),
    bindings,
    clock,
  };
}

async function submittedAdapter(
  transport: FakeTransport,
  options: Parameters<typeof adapterFor>[1] = {},
): Promise<ComfyUiWorkflowAdapter> {
  const { adapter } = adapterFor(transport, options);
  await adapter.submit(submitRequest(), new AbortController().signal);
  return adapter;
}

async function expectFailure(promise: Promise<unknown>, code: string): Promise<ProviderOperationError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

function capabilityFor(origin: string): LocalServiceCapability {
  const parsed = new URL(origin);
  return createLocalServiceCapability({
    host: parsed.hostname,
    port: Number(parsed.port),
    protocol: "http:",
  });
}

function transportFor(server: ProviderFixtureServer): ComfyUiLocalTransport {
  return new ComfyUiLocalTransport({
    capability: capabilityFor(server.origin),
    limits: PROFILE.limits,
    origin: server.origin,
  });
}

async function startViewServer(
  requests: string[],
  responses: Array<{
    readonly body: Uint8Array;
    readonly headers: Readonly<Record<string, string>>;
    readonly status: number;
  }>,
): Promise<string> {
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    const scripted = responses.shift();
    if (scripted === undefined) {
      response.writeHead(500).end();
      return;
    }
    response.writeHead(scripted.status, scripted.headers);
    response.end(scripted.body);
  });
  viewServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new TypeError("Expected TCP server address");
  return `http://127.0.0.1:${address.port}`;
}

const servers: ProviderFixtureServer[] = [];
const viewServers: Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...servers.splice(0).map((server) => server.close()),
    ...viewServers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
    })),
  ]);
});

describe("ComfyUI workflow adapter", () => {
  it("registers the exact pinned local profile and a one-request non-executing queue probe", async () => {
    const transport = new FakeTransport();
    const clock = new TestClock();
    const dependencies = {
      bindings: new WorkflowTaskBindingStore(),
      clientId: () => CLIENT_ID,
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      materializer: { materialize: vi.fn(() => Promise.resolve(ARTIFACT)) },
      resources: { resolve: vi.fn(() => Promise.resolve(resource())) },
      snapshot_id: SNAPSHOT_ID,
      transport,
    };
    const registration = createComfyUiRegistration(PROFILE, [BUNDLE], dependencies);

    expect(registration.descriptor).toMatchObject({
      adapter: ADAPTER,
      capabilities: ["workflow"],
      provider_id: PROFILE.provider_id,
      transport_kinds: ["local-http", "websocket"],
    });
    expect(registration.workflows).toEqual([BUNDLE.descriptor]);
    expect(registration.connection.mode).toBe("remote-safe");
    expect(Object.isFrozen(registration.connection)).toBe(true);
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe connection");
    await expect(registration.connection.probe(new AbortController().signal)).resolves.toBeUndefined();
    expect(transport.queueCalls).toBe(1);
    expect(transport.prompts).toHaveLength(0);
    expect(transport.uploaded).toHaveLength(0);
    expect(transport.historyCalls).toBe(0);
    expect(registration.createWorkflow?.(MODEL, BUNDLE.descriptor, {
      concurrency: dependencies.concurrency,
      http: {} as never,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toBeInstanceOf(ComfyUiWorkflowAdapter);
  });

  it("registers Speech through the one reviewed tts-edge workflow and preserves explicit Workflow resolution", async () => {
    const transport = new FakeTransport();
    transport.historyResult = {
      completed: true,
      outputs: { "4": { audio: [AUDIO_OUTPUT] } },
      status: "success",
    };
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createComfyUiRegistration(
      SPEECH_PROFILE,
      [BUNDLE, TTS_BUNDLE],
      {
        bindings: new WorkflowTaskBindingStore(),
        clientId: () => CLIENT_ID,
        clock,
        concurrency,
        materializer: { materialize: vi.fn(() => Promise.resolve(AUDIO_ARTIFACT)) },
        resources: { resolve: vi.fn(() => Promise.resolve(resource())) },
        snapshot_id: SNAPSHOT_ID,
        speechFinalizer: SPEECH_FINALIZER,
        transport,
      },
    );

    expect(registration.descriptor.capabilities).toEqual(["speech", "workflow"]);
    expect(registration.workflows).toEqual([BUNDLE.descriptor, TTS_BUNDLE.descriptor]);
    const context = {
      concurrency,
      http: {} as never,
      profile: SPEECH_PROFILE,
      snapshot_id: SNAPSHOT_ID,
    };
    const speech = registration.createSpeech?.(SPEECH_MODEL, context);
    expect(speech).toBeInstanceOf(WorkflowSpeechAdapter);
    expect(registration.createWorkflow?.(SPEECH_MODEL, BUNDLE.descriptor, context))
      .toBeInstanceOf(ComfyUiWorkflowAdapter);

    const snapshot = createProviderConfigSnapshot({
      defaults: {
        speech: {
          model_id: SPEECH_MODEL.model_id,
          profile_id: SPEECH_PROFILE.profile_id,
          provider_id: SPEECH_MODEL.provider_id,
        },
      },
      profiles: [SPEECH_PROFILE],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency,
      http: {} as never,
      invocation_scopes_by_profile: Object.freeze({
        [SPEECH_PROFILE.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
      registrations: [registration],
      snapshot,
    });
    const resolved = registry.resolveSpeech({
      model_id: SPEECH_MODEL.model_id,
      profile_id: SPEECH_PROFILE.profile_id,
      provider_id: SPEECH_MODEL.provider_id,
    });
    expect(resolved).toBeInstanceOf(WorkflowSpeechAdapter);
    expect(registry.resolveWorkflow({
      model_id: SPEECH_MODEL.model_id,
      profile_id: SPEECH_PROFILE.profile_id,
      provider_id: SPEECH_MODEL.provider_id,
      workflow_id: BUNDLE.descriptor.workflow_id,
    }, BUNDLE.descriptor.workflow_id)).toBeInstanceOf(ComfyUiWorkflowAdapter);

    await expect(resolved.synthesize(speechRequest(), new AbortController().signal))
      .resolves.toMatchObject({ artifact: SPEECH_ARTIFACT, format: "mp3" });
    expect(transport.prompts).toHaveLength(1);
    expect(transport.prompts[0]?.prompt).toMatchObject({
      "1": { inputs: { value: "A reviewed narration" } },
      "2": { inputs: { value: "fixture-voice" } },
      "3": { inputs: { value: 1.25 } },
    });
  });

  it("rejects every tts-edge registration drift and forged Speech model identity", () => {
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const dependencies = {
      bindings: new WorkflowTaskBindingStore(),
      clientId: () => CLIENT_ID,
      clock,
      concurrency,
      materializer: { materialize: vi.fn(() => Promise.resolve(AUDIO_ARTIFACT)) },
      resources: { resolve: vi.fn(() => Promise.resolve(resource())) },
      snapshot_id: SNAPSHOT_ID,
      speechFinalizer: SPEECH_FINALIZER,
      transport: new FakeTransport(),
    };
    const driftedBundles = [
      [BUNDLE],
      [BUNDLE, TTS_BUNDLE, TTS_BUNDLE],
      [BUNDLE, { ...TTS_BUNDLE, descriptor: { ...TTS_BUNDLE.descriptor, provider_id: "other" } }],
      [BUNDLE, { ...TTS_BUNDLE, descriptor: { ...TTS_BUNDLE.descriptor, adapter: { id: "other", version: "1.0.0" } } }],
      [BUNDLE, { ...TTS_BUNDLE, descriptor: { ...TTS_BUNDLE.descriptor, model_id: "other-model" } }],
      [BUNDLE, { ...TTS_BUNDLE, outputs: [] }],
    ];
    for (const bundles of driftedBundles) {
      expect(() => createComfyUiRegistration(
        SPEECH_PROFILE,
        bundles as readonly ComfyUiWorkflowBundle[],
        dependencies,
      )).toThrow("ComfyUI registration configuration is invalid");
    }
    const { speechFinalizer: _speechFinalizer, ...withoutFinalizer } = dependencies;
    expect(() => createComfyUiRegistration(
      SPEECH_PROFILE,
      [BUNDLE, TTS_BUNDLE],
      withoutFinalizer,
    )).toThrow("ComfyUI registration configuration is invalid");

    const registration = createComfyUiRegistration(
      SPEECH_PROFILE,
      [BUNDLE, TTS_BUNDLE],
      dependencies,
    );
    expect(() => registration.createSpeech?.(
      { ...SPEECH_MODEL, version: "forged" },
      {
        concurrency,
        http: {} as never,
        profile: SPEECH_PROFILE,
        snapshot_id: SNAPSHOT_ID,
      },
    )).toThrow("ComfyUI registration configuration is invalid");
  });

  it("clones the pinned graph, binds exact parameters and upload results, and submits once", async () => {
    const transport = new FakeTransport();
    const originalGraph = structuredClone(BUNDLE.graph);
    const { adapter, bindings } = adapterFor(transport);

    const submission = await adapter.submit(submitRequest(), new AbortController().signal);

    expect(submission).toEqual({
      adapter: ADAPTER,
      external_task_ref: PROMPT_ID,
      schema_version: 1,
      submitted_at: new Date(1_752_000_000_000).toISOString(),
    });
    expect(transport.prompts).toHaveLength(1);
    expect(transport.prompts[0]).toEqual({
      client_id: CLIENT_ID,
      prompt: {
        ...BUNDLE.graph,
        "1": expect.objectContaining({ inputs: { text: "A quiet city", value: 42 } }),
        "2": expect.objectContaining({ inputs: { image: "uploaded.png" } }),
      },
    });
    expect(BUNDLE.graph).toEqual(originalGraph);
    expect(transport.uploaded).toHaveLength(1);
    await expect(bindings.require({
      adapter: ADAPTER,
      external_task_ref: PROMPT_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      task_id: TASK_ID,
      workflow_digest: BUNDLE.descriptor.digest,
    })).resolves.toMatchObject({
      client_id: CLIENT_ID,
      external_task_ref: PROMPT_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      task_id: TASK_ID,
      workflow_digest: BUNDLE.descriptor.digest,
    });
  });

  it("snapshots the reviewed bundle before later caller mutation", async () => {
    const mutable = structuredClone(BUNDLE) as ComfyUiWorkflowBundle;
    const transport = new FakeTransport();
    const adapter = adapterFor(transport, { bundle: mutable }).adapter;
    (mutable.graph["1"] as Record<string, unknown>).class_type = "MutatedNode";

    await adapter.submit(submitRequest(), new AbortController().signal);

    expect((transport.prompts[0]?.prompt["1"] as Record<string, unknown>).class_type).toBe("PromptNode");
  });

  it("isolates identical prompt IDs owned by different provider snapshots", async () => {
    const bindings = new WorkflowTaskBindingStore();
    const oldTransport = new FakeTransport();
    const newTransport = new FakeTransport();
    const oldAdapter = adapterFor(oldTransport, { bindings }).adapter;
    const newAdapter = adapterFor(newTransport, {
      bindings,
      snapshot_id: `provider_snapshot_${"f".repeat(64)}`,
    }).adapter;

    await expect(oldAdapter.submit(submitRequest(), new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: PROMPT_ID });
    await expect(newAdapter.submit(submitRequest(), new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: PROMPT_ID });

    await expect(oldAdapter.collect(collectRequest(), new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: PROMPT_ID });
    await expect(newAdapter.collect(collectRequest(), new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: PROMPT_ID });
  });

  it("rejects a missing required parameter or upload before POST /prompt", async () => {
    const missingParameter = new FakeTransport();
    const missingUpload = new FakeTransport();
    const wrongParameterType = new FakeTransport();

    await expectFailure(
      adapterFor(missingParameter).adapter.submit(
        submitRequest({ parameters: { seed: 42 } }),
        new AbortController().signal,
      ),
      "CONFIG_INVALID",
    );
    await expectFailure(
      adapterFor(missingUpload).adapter.submit(
        submitRequest({ resources: [] }),
        new AbortController().signal,
      ),
      "CONFIG_INVALID",
    );
    await expectFailure(
      adapterFor(wrongParameterType).adapter.submit(
        submitRequest({ parameters: { prompt: 42, seed: 42 } }),
        new AbortController().signal,
      ),
      "CONFIG_INVALID",
    );
    expect(missingParameter.prompts).toEqual([]);
    expect(missingUpload.prompts).toEqual([]);
    expect(wrongParameterType.prompts).toEqual([]);
  });

  it("collects a matching HTTP history and materializes only validated bound outputs", async () => {
    const transport = new FakeTransport();
    const materialize = vi.fn(() => Promise.resolve(ARTIFACT));
    const adapter = await submittedAdapter(transport, { materialize });

    await expect(adapter.collect(collectRequest(), new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      artifacts: [ARTIFACT],
      diagnostics: [],
      external_task_ref: PROMPT_ID,
      task_id: TASK_ID,
    });
    expect(materialize).toHaveBeenCalledWith({
      content_type: "image/png",
      kind: "image",
      output: OUTPUT,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
  });

  it("accepts a matching WebSocket success and maps matching error and interruption events", async () => {
    const websocketProfile = {
      ...PROFILE,
      endpoint: {
        kind: "comfyui-local",
        origin: PROFILE.endpoint.origin,
        progress: "websocket",
        proxy: null,
      },
    } satisfies SafeProviderProfileV4;

    const success = new FakeTransport();
    const successAdapter = await submittedAdapter(success, { profile: websocketProfile });
    await expect(successAdapter.collect(collectRequest(), new AbortController().signal)).resolves.toMatchObject({
      artifacts: [ARTIFACT],
    });

    for (const status of ["error", "interrupted"] as const) {
      const transport = new FakeTransport();
      transport.waitImplementation = () => Promise.reject(Object.assign(new Error("raw /private/path token=secret"), {
        comfyui_status: status,
      }));
      const adapter = await submittedAdapter(transport, { profile: websocketProfile });
      const failure = await expectFailure(
        adapter.collect(collectRequest(), new AbortController().signal),
        status === "interrupted" ? "CANCELLED" : "UPSTREAM_REJECTED",
      );
      expect(JSON.stringify(failure.failure)).not.toContain("private");
      expect(JSON.stringify(failure.failure)).not.toContain("secret");
    }
  });

  it("falls back to bounded history polling after socket loss without a second submit", async () => {
    const profile = {
      ...PROFILE,
      endpoint: {
        kind: "comfyui-local",
        origin: PROFILE.endpoint.origin,
        progress: "websocket",
        proxy: null,
      },
    } satisfies SafeProviderProfileV4;
    const transport = new FakeTransport();
    transport.waitImplementation = () => Promise.reject(new ComfyUiConnectionLostError());
    const adapter = await submittedAdapter(transport, { profile });

    await expect(adapter.collect(collectRequest(), new AbortController().signal)).resolves.toMatchObject({
      artifacts: [ARTIFACT],
    });
    expect(transport.prompts).toHaveLength(1);
  });

  it("does not fall back to history for malformed or oversized WebSocket failures", async () => {
    const profile = {
      ...PROFILE,
      endpoint: {
        kind: "comfyui-local",
        origin: PROFILE.endpoint.origin,
        progress: "websocket",
        proxy: null,
      },
    } satisfies SafeProviderProfileV4;
    const transport = new FakeTransport();
    transport.waitImplementation = () => Promise.reject(new ProviderOperationError({
      adapter: ADAPTER,
      code: "UPSTREAM_REJECTED",
      correlation_id: "correlation_00000000000000000000000000",
      detail: "ComfyUI local transport failed",
      phase: "decode",
      provider_id: "comfyui.local",
      retryable: false,
    }));
    const adapter = await submittedAdapter(transport, { profile });

    await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "UPSTREAM_REJECTED");
    expect(transport.historyCalls).toBe(0);
  });

  it("rejects unowned tasks, unbound output nodes, unsafe filenames, and excess outputs", async () => {
    const unowned = new FakeTransport();
    const unownedAdapter = await submittedAdapter(unowned);
    await expectFailure(
      unownedAdapter.collect(collectRequest({ task_id: OTHER_TASK_ID }), new AbortController().signal),
      "CONFIG_INVALID",
    );

    for (const history of [
      { completed: true, outputs: { "99": { images: [OUTPUT] } }, status: "success" },
      successfulHistory([{ ...OUTPUT, filename: "../escape.png" }]),
      successfulHistory(Array.from({ length: 65 }, (_value, index) => ({ ...OUTPUT, filename: `fixture-${index}.png` }))),
    ] satisfies readonly ComfyUiHistory[]) {
      const transport = new FakeTransport();
      transport.historyResult = history;
      const adapter = await submittedAdapter(transport);
      await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "OUTPUT_INVALID");
    }
  });

  it("deletes only the exact owned pending prompt", async () => {
    const transport = new FakeTransport();
    transport.queueResult = {
      pending_prompt_ids: ["other_prompt", PROMPT_ID],
      running_prompt_ids: [],
    };
    const adapter = await submittedAdapter(transport);

    await expect(adapter.cancel(cancelRequest(), new AbortController().signal)).resolves.toBeUndefined();
    expect(transport.deleted).toEqual([PROMPT_ID]);
    expect(transport.interruptCalls).toBe(0);
  });

  it("interrupts only the exact owned sole running prompt at profile concurrency one", async () => {
    const transport = new FakeTransport();
    transport.queueResult = { pending_prompt_ids: [], running_prompt_ids: [PROMPT_ID] };
    const adapter = await submittedAdapter(transport);

    await expect(adapter.cancel(cancelRequest(), new AbortController().signal)).resolves.toBeUndefined();
    expect(transport.deleted).toEqual([]);
    expect(transport.interruptCalls).toBe(1);
  });

  it("atomically claims duplicate cancellation so only one queue mutation can run", async () => {
    let releaseQueue: ((value: ComfyUiQueueState) => void) | undefined;
    const transport = new FakeTransport();
    transport.queueResult = { pending_prompt_ids: [PROMPT_ID], running_prompt_ids: [] };
    transport.queueImplementation = () => transport.queueCalls === 1
      ? new Promise((resolve) => { releaseQueue = resolve; })
      : Promise.resolve(transport.queueResult);
    const adapter = await submittedAdapter(transport);

    const first = adapter.cancel(cancelRequest(), new AbortController().signal);
    await vi.waitFor(() => expect(transport.queueCalls).toBe(1));
    const second = adapter.cancel(cancelRequest(), new AbortController().signal);
    const secondOutcome = await second.then(() => undefined, (reason: unknown) => reason);
    releaseQueue?.(transport.queueResult);
    const firstOutcome = await first.then(() => undefined, (reason: unknown) => reason);

    expect(secondOutcome).toBeInstanceOf(ProviderOperationError);
    expect(secondOutcome).toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });
    expect(firstOutcome).toBeUndefined();
    expect(transport.queueCalls).toBe(1);
    expect(transport.deleted).toEqual([PROMPT_ID]);
  });

  it("prevents cancel from mutating while collect owns the terminal claim", async () => {
    let releaseHistory: ((value: ComfyUiHistory) => void) | undefined;
    const transport = new FakeTransport();
    transport.queueResult = { pending_prompt_ids: [PROMPT_ID], running_prompt_ids: [] };
    transport.historyImplementation = () => new Promise((resolve) => { releaseHistory = resolve; });
    const adapter = await submittedAdapter(transport);

    const collecting = adapter.collect(collectRequest(), new AbortController().signal);
    await vi.waitFor(() => expect(transport.historyCalls).toBe(1));
    const cancelOutcome = await adapter.cancel(cancelRequest(), new AbortController().signal)
      .then(() => undefined, (reason: unknown) => reason);
    releaseHistory?.(successfulHistory([OUTPUT]));
    const collectOutcome = await collecting.then(() => undefined, (reason: unknown) => reason);

    expect(cancelOutcome).toBeInstanceOf(ProviderOperationError);
    expect(cancelOutcome).toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });
    expect(collectOutcome).toBeUndefined();
    expect(transport.queueCalls).toBe(0);
    expect(transport.deleted).toEqual([]);
  });

  it("returns CANCEL_UNSAFE without a mutation when interrupt ownership is not provable", async () => {
    const cases: Array<{ readonly profile: SafeProviderProfileV4; readonly queue: ComfyUiQueueState }> = [
      {
        profile: PROFILE,
        queue: { pending_prompt_ids: [], running_prompt_ids: [PROMPT_ID, "other_prompt"] },
      },
      {
        profile: {
          ...PROFILE,
          limits: { ...PROFILE.limits, concurrency: 2 },
        },
        queue: { pending_prompt_ids: [], running_prompt_ids: [PROMPT_ID] },
      },
      {
        profile: PROFILE,
        queue: { pending_prompt_ids: [], running_prompt_ids: [] },
      },
      {
        profile: PROFILE,
        queue: { pending_prompt_ids: [PROMPT_ID], running_prompt_ids: [PROMPT_ID] },
      },
      {
        profile: PROFILE,
        queue: { pending_prompt_ids: ["other_prompt"], running_prompt_ids: [PROMPT_ID] },
      },
    ];

    for (const { profile, queue } of cases) {
      const transport = new FakeTransport();
      transport.queueResult = queue;
      const adapter = await submittedAdapter(transport, { profile });
      await expectFailure(adapter.cancel(cancelRequest(), new AbortController().signal), "CANCEL_UNSAFE");
      expect(transport.deleted).toEqual([]);
      expect(transport.interruptCalls).toBe(0);
    }
  });

  it("honors abort and total deadline with safe failures", async () => {
    const abortTransport = new FakeTransport();
    abortTransport.submitImplementation = (signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("cancelled with token=secret")), { once: true });
    });
    const controller = new AbortController();
    const aborted = adapterFor(abortTransport).adapter.submit(submitRequest(), controller.signal);
    controller.abort();
    await expectFailure(aborted, "CANCELLED");

    const server = await startProviderFixtureServer({
      routes: [
        { method: "POST", path: "/upload/image", responses: [{ json: { name: "uploaded.png", subfolder: "", type: "input" }, status: 200 }] },
        {
          method: "POST",
          path: "/prompt",
          responses: [{ delay_headers_ms: 750, json: { prompt_id: PROMPT_ID }, status: 200 }],
        },
      ],
    });
    servers.push(server);
    const profile = {
      ...PROFILE,
      endpoint: { ...PROFILE.endpoint, origin: server.origin },
      limits: {
        ...PROFILE.limits,
        connect_timeout_ms: 2_000,
        first_byte_timeout_ms: 2_000,
        idle_timeout_ms: 2_000,
        total_timeout_ms: 500,
      },
    } satisfies SafeProviderProfileV4;
    const timeoutAdapter = adapterFor(transportFor(server), { profile }).adapter;
    await expectFailure(
      timeoutAdapter.submit(submitRequest(), new AbortController().signal),
      "SUBMISSION_UNKNOWN",
    );
  });

  it("returns non-retryable SUBMISSION_UNKNOWN when abort arrives after POST /prompt starts", async () => {
    let enteredSubmit: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => { enteredSubmit = resolve; });
    const transport = new FakeTransport();
    transport.submitImplementation = (signal) => new Promise((_resolve, reject) => {
      enteredSubmit?.();
      const stop = () => reject(new Error("ambiguous abort token=secret"));
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    const controller = new AbortController();
    const submission = adapterFor(transport).adapter.submit(submitRequest(), controller.signal);
    await entered;

    controller.abort();

    const failure = await expectFailure(submission, "SUBMISSION_UNKNOWN");
    expect(failure.failure.retryable).toBe(false);
    expect(transport.prompts).toHaveLength(1);
  });

  it("returns SUBMISSION_UNKNOWN for a malformed response after exactly one prompt POST", async () => {
    const transport = new FakeTransport();
    transport.submitImplementation = () => Promise.resolve({ prompt_id: "invalid/prompt" });

    const failure = await expectFailure(
      adapterFor(transport).adapter.submit(submitRequest(), new AbortController().signal),
      "SUBMISSION_UNKNOWN",
    );

    expect(failure.failure.retryable).toBe(false);
    expect(transport.prompts).toHaveLength(1);
  });

  it("normalizes null and malformed runtime requests with a safe correlation fallback", async () => {
    const transport = new FakeTransport();
    const adapter = adapterFor(transport).adapter;
    const operations = [
      adapter.submit(null as never, new AbortController().signal),
      adapter.collect(undefined as never, new AbortController().signal),
      adapter.cancel({ correlation_id: "token=secret /private/path" } as never, new AbortController().signal),
    ];

    for (const operation of operations) {
      const failure = await expectFailure(operation, "CONFIG_INVALID");
      expect(failure.failure).toMatchObject({
        correlation_id: "correlation_00000000000000000000000000",
        detail: "ComfyUI workflow operation failed",
      });
      expect(JSON.stringify(failure.failure)).not.toContain("secret");
      expect(JSON.stringify(failure.failure)).not.toContain("private");
    }
    expect(transport.prompts).toHaveLength(0);
  });

  it("holds workflow concurrency until terminal collection releases it", async () => {
    let releaseFirst: ((value: { readonly prompt_id: string }) => void) | undefined;
    const first = new FakeTransport();
    first.submitImplementation = () => new Promise((resolve) => { releaseFirst = resolve; });
    const second = new FakeTransport();
    second.promptId = "prompt_02";
    const third = new FakeTransport();
    third.promptId = "prompt_03";
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    const firstAdapter = adapterFor(first, { bindings, clock, concurrency }).adapter;
    const secondAdapter = adapterFor(second, { bindings, clock, concurrency }).adapter;
    const thirdAdapter = adapterFor(third, { bindings, clock, concurrency }).adapter;

    const pendingFirst = firstAdapter.submit(submitRequest(), new AbortController().signal);
    await vi.waitFor(() => expect(first.prompts).toHaveLength(1));
    const pendingSecond = secondAdapter.submit(submitRequest(), new AbortController().signal);
    await Promise.resolve();
    expect(second.prompts).toHaveLength(0);
    releaseFirst?.({ prompt_id: PROMPT_ID });
    await pendingFirst;
    await Promise.resolve();
    expect(second.prompts).toHaveLength(0);
    await firstAdapter.collect(collectRequest(), new AbortController().signal);
    await expect(pendingSecond).resolves.toMatchObject({ external_task_ref: "prompt_02" });
    expect(second.prompts).toHaveLength(1);
    const pendingThird = thirdAdapter.submit(submitRequest(), new AbortController().signal);
    await expectFailure(firstAdapter.cancel(cancelRequest(), new AbortController().signal), "CONFIG_INVALID");
    await Promise.resolve();
    expect(third.prompts).toHaveLength(0);
    await secondAdapter.collect(collectRequest({ external_task_ref: "prompt_02" }), new AbortController().signal);
    await expect(pendingThird).resolves.toMatchObject({ external_task_ref: "prompt_03" });
    expect(third.prompts).toHaveLength(1);
  });

  it("releases owned capacity after a terminal collect failure", async () => {
    const first = new FakeTransport();
    first.historyResult = successfulHistory([{ ...OUTPUT, filename: "invalid.txt" }]);
    const second = new FakeTransport();
    second.promptId = "prompt_02";
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    const firstAdapter = adapterFor(first, { bindings, clock, concurrency }).adapter;
    const secondAdapter = adapterFor(second, { bindings, clock, concurrency }).adapter;

    await firstAdapter.submit(submitRequest(), new AbortController().signal);
    const pendingSecond = secondAdapter.submit(submitRequest(), new AbortController().signal);
    await Promise.resolve();
    expect(second.prompts).toHaveLength(0);
    await expectFailure(firstAdapter.collect(collectRequest(), new AbortController().signal), "OUTPUT_INVALID");
    await expect(pendingSecond).resolves.toMatchObject({ external_task_ref: "prompt_02" });
    expect(second.prompts).toHaveLength(1);
  });

  it("redacts thrown transport details and never exposes the graph in failures", async () => {
    const transport = new FakeTransport();
    transport.submitImplementation = () => Promise.reject(new Error(
      `token=secret /private/workflow.json ${JSON.stringify(BUNDLE.graph)}`,
    ));

    const failure = await expectFailure(
      adapterFor(transport).adapter.submit(submitRequest(), new AbortController().signal),
      "SUBMISSION_UNKNOWN",
    );
    const serialized = JSON.stringify(failure.failure);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("workflow.json");
    expect(serialized).not.toContain("PromptNode");
  });

  it("returns SUBMISSION_UNKNOWN without resubmission when the returned prompt cannot be bound", async () => {
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind({
      adapter: ADAPTER,
      client_id: "existing_client",
      external_task_ref: PROMPT_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      submitted_at: new Date(1_752_000_000_000).toISOString(),
      task_id: OTHER_TASK_ID,
      workflow_digest: BUNDLE.descriptor.digest,
    });
    const transport = new FakeTransport();

    await expectFailure(
      adapterFor(transport, { bindings }).adapter.submit(submitRequest(), new AbortController().signal),
      "SUBMISSION_UNKNOWN",
    );
    expect(transport.prompts).toHaveLength(1);
  });
});

describe("ComfyUI exact-loopback transport", () => {
  it("aborts stalled resource iteration, calls return, and never reaches upload or prompt", async () => {
    const server = await startProviderFixtureServer({
      routes: [{ method: "POST", path: "/upload/image", responses: [{ json: { name: "unused.png", subfolder: "", type: "input" }, status: 200 }] }],
    });
    servers.push(server);
    let enteredNext: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => { enteredNext = resolve; });
    const returned = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
    const stalled: ResolvedWorkflowResource = {
      content_type: "image/png",
      filename: "stalled.png",
      size: 4,
      stream: {
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              enteredNext?.();
              return new Promise<IteratorResult<Uint8Array>>(() => undefined);
            },
            return: returned,
          };
        },
      },
    };
    const controller = new AbortController();
    const upload = transportFor(server).upload(stalled, controller.signal);
    await entered;

    controller.abort();

    await expectFailure(upload, "CANCELLED");
    expect(returned).toHaveBeenCalledTimes(1);
    expect(server.requests()).toEqual([]);
  }, 1_000);

  it("applies the workflow deadline while a resource iterator next call is stalled", async () => {
    const server = await startProviderFixtureServer({
      routes: [{ method: "POST", path: "/upload/image", responses: [{ json: { name: "unused.png", subfolder: "", type: "input" }, status: 200 }] }],
    });
    servers.push(server);
    const returned = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
    const stalled: ResolvedWorkflowResource = {
      content_type: "image/png",
      filename: "stalled.png",
      size: 4,
      stream: {
        [Symbol.asyncIterator]() {
          return {
            next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined),
            return: returned,
          };
        },
      },
    };
    const profile = {
      ...PROFILE,
      endpoint: { ...PROFILE.endpoint, origin: server.origin },
      limits: { ...PROFILE.limits, total_timeout_ms: 25 },
    } satisfies SafeProviderProfileV4;
    const transport = new ComfyUiLocalTransport({
      capability: capabilityFor(server.origin),
      limits: profile.limits,
      origin: server.origin,
    });
    const adapter = adapterFor(transport, {
      profile,
      resolveResource: () => Promise.resolve(stalled),
    }).adapter;

    await expectFailure(adapter.submit(submitRequest(), new AbortController().signal), "TIMEOUT");
    expect(returned).toHaveBeenCalledTimes(1);
    expect(server.requests()).toEqual([]);
  }, 1_000);

  it("posts exactly once to /prompt and reads only the bound prompt history", async () => {
    const server = await startProviderFixtureServer({
      routes: [
        { method: "POST", path: "/prompt", responses: [{ json: {
          node_errors: {},
          number: 1,
          prompt_id: PROMPT_ID,
        }, status: 200 }] },
        { method: "GET", path: `/history/${PROMPT_ID}`, responses: [{ json: {
          [PROMPT_ID]: {
            outputs: { "3": { images: [OUTPUT] } },
            prompt: [1, PROMPT_ID, {}, { client_id: CLIENT_ID }, ["3"]],
            status: { completed: true, messages: [], status_str: "success" },
          },
        }, status: 200 }] },
      ],
    });
    servers.push(server);
    const transport = transportFor(server);

    await expect(transport.submit({ "1": { inputs: { text: "hello" } } }, CLIENT_ID, new AbortController().signal))
      .resolves.toEqual({ prompt_id: PROMPT_ID });
    await expect(transport.history(PROMPT_ID, new AbortController().signal)).resolves.toEqual(successfulHistory([OUTPUT]));
    expect(server.requests().map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /prompt",
      `GET /history/${PROMPT_ID}`,
    ]);
  });

  it("accepts only matching bounded WebSocket completion events and ignores another prompt", async () => {
    const server = await startProviderFixtureServer({
      routes: [{ method: "GET", path: "/queue", responses: [{ json: { queue_pending: [], queue_running: [] }, status: 200 }] }],
      websocket_routes: [{
        frames: [
          { bytes: new Uint8Array([1, 2, 3]), delay_ms: 0 },
          { delay_ms: 0, json: { data: { prompt_id: "other_prompt" }, type: "execution_success" } },
          { delay_ms: 0, json: { data: { prompt_id: PROMPT_ID }, type: "execution_success" } },
        ],
        path: "/ws",
      }],
    });
    servers.push(server);
    const transport = transportFor(server);

    await expect(transport.waitForCompletion(CLIENT_ID, PROMPT_ID, new AbortController().signal)).resolves.toBe("success");
    expect(server.websocketRequests()).toEqual([{
      path: "/ws",
      query: [{ name: "clientId", value: CLIENT_ID }],
    }]);
  });

  it.each([
    ["execution_error", "error"],
    ["execution_interrupted", "interrupted"],
  ] as const)("surfaces a matching %s event as %s", async (type, status) => {
    const server = await startProviderFixtureServer({
      routes: [{ method: "GET", path: "/queue", responses: [{ json: { queue_pending: [], queue_running: [] }, status: 200 }] }],
      websocket_routes: [{
        frames: [{ delay_ms: 0, json: { data: { exception_message: "secret /private/path", prompt_id: PROMPT_ID }, type } }],
        path: "/ws",
      }],
    });
    servers.push(server);

    const error = await transportFor(server).waitForCompletion(
      CLIENT_ID,
      PROMPT_ID,
      new AbortController().signal,
    ).then(() => undefined, (reason: unknown) => reason);
    expect(error).toMatchObject({ comfyui_status: status });
    expect(String(error)).not.toContain("secret");
    expect(String(error)).not.toContain("private");
  });

  it("uses exact /queue mutation routes and creates a validated /view URL", async () => {
    const server = await startProviderFixtureServer({
      routes: [
        { method: "GET", path: "/queue", responses: [{ json: {
          queue_pending: [[2, PROMPT_ID, {}, {}, []]],
          queue_running: [[1, "running_prompt", {}, {}, []]],
        }, status: 200 }] },
        { method: "POST", path: "/queue", responses: [{ json: {}, status: 200 }] },
        { method: "POST", path: "/interrupt", responses: [{ json: {}, status: 200 }] },
      ],
    });
    servers.push(server);
    const transport = transportFor(server);

    await expect(transport.queue(new AbortController().signal)).resolves.toEqual({
      pending_prompt_ids: [PROMPT_ID],
      running_prompt_ids: ["running_prompt"],
    });
    await transport.deletePending(PROMPT_ID, new AbortController().signal);
    await transport.interrupt(new AbortController().signal);
    expect(transport.viewUrl(OUTPUT)).toBe(
      `${server.origin}/view?filename=fixture.png&subfolder=outputs&type=output`,
    );
    expect(server.requests().map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /queue",
      "POST /queue",
      "POST /interrupt",
    ]);
  });

  it("reads a validated /view output through the exact local capability", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const requests: string[] = [];
    const origin = await startViewServer(requests, [{
      body: bytes,
      headers: { "content-type": "image/png" },
      status: 200,
    }]);
    const transport = new ComfyUiLocalTransport({
      capability: capabilityFor(origin),
      limits: PROFILE.limits,
      origin,
    });

    await expect(transport.readView(OUTPUT, new AbortController().signal))
      .resolves.toEqual({
        body: bytes,
        content_type: "image/png",
      });
    expect(requests).toEqual([
      "/view?filename=fixture.png&subfolder=outputs&type=output",
    ]);
  });

  it("rejects invalid, redirected, and oversized /view output", async () => {
    const requests: string[] = [];
    const origin = await startViewServer(requests, [
      { body: new Uint8Array(), headers: { location: "/view" }, status: 307 },
      {
        body: new Uint8Array(),
        headers: {
          "content-length": String((8 * 1024 * 1024) + 1),
          "content-type": "image/png",
        },
        status: 200,
      },
    ]);
    const transport = new ComfyUiLocalTransport({
      capability: capabilityFor(origin),
      limits: PROFILE.limits,
      origin,
    });

    await expect(transport.readView({
      ...OUTPUT,
      filename: "../private.png",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.readView(OUTPUT, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    await expect(transport.readView(OUTPUT, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(requests).toHaveLength(2);
  });

  it("rejects forged capabilities, origin mismatches, aliases, credentials, and redirects", async () => {
    const server = await startProviderFixtureServer({
      routes: [{ method: "POST", path: "/prompt", responses: [{ headers: { location: "/prompt-2" }, json: {}, status: 307 }] }],
    });
    servers.push(server);
    const capability = capabilityFor(server.origin);

    for (const options of [
      { capability: { ...capability }, origin: server.origin },
      { capability, origin: server.origin.replace("127.0.0.1", "localhost") },
      { capability, origin: server.origin.replace("http://", "http://user:pass@") },
      { capability, origin: `${server.origin}/api` },
    ]) {
      expect(() => new ComfyUiLocalTransport({ ...options, limits: PROFILE.limits })).toThrow();
    }

    await expect(transportFor(server).submit({}, CLIENT_ID, new AbortController().signal))
      .rejects.toBeInstanceOf(ProviderOperationError);
    expect(server.requests()).toHaveLength(1);
  });

  it("bounds prompt responses and does not read proxy environment variables", async () => {
    const oversized = `prompt_${"a".repeat(300)}`;
    const server = await startProviderFixtureServer({
      routes: [{ method: "POST", path: "/prompt", responses: [{ json: { prompt_id: oversized }, status: 200 }] }],
    });
    servers.push(server);
    const before = createHash("sha256").update(JSON.stringify(process.env)).digest("hex");

    await expect(transportFor(server).submit({}, CLIENT_ID, new AbortController().signal))
      .rejects.toBeInstanceOf(ProviderOperationError);
    expect(createHash("sha256").update(JSON.stringify(process.env)).digest("hex")).toBe(before);
  });
});
