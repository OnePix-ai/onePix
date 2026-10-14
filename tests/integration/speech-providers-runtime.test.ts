import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  FfmpegRuntimeResolver,
  VerifiedSpeechAudioProcessor,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import {
  generationArtifactRefSchema,
  type CredentialLease,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
  WorkflowTaskBindingStore,
  type ComfyUiHistory,
  type ComfyUiOutputFile,
  type ComfyUiQueueState,
  type ComfyUiTransportPort,
  type ComfyUiWorkflowMaterializeRequest,
  type ProviderSemaphoreClock,
  type ResolvedWorkflowResource,
} from "@onepix/provider-adapters";
import { FsArtifactStore, FsProviderSnapshotStore } from "@onepix/persistence";

import { UtilityProviderHost } from "../../apps/desktop/src/utility/provider/host.js";
import { loadUtilityWorkflowCatalog } from "../../apps/desktop/src/utility/provider/workflow-catalog.js";
import {
  createUtilityEdgeSpeechProbe,
  createUtilitySpeechArtifactWriter,
  createUtilityWorkflowSpeechFinalizer,
} from "../../apps/desktop/src/utility/speech/artifacts.js";
import {
  createUtilityEdgeSpeechRuntime,
  type EdgeTtsAudioStream,
  type EdgeTtsClient,
  type EdgeTtsClientFactory,
} from "../../apps/desktop/src/utility/speech/edge-runtime.js";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const resourcesRoot = join(repositoryRoot, "resources");
const edgeOrigin = "https://speech.platform.bing.com";
const taskA = "task_01j00000000000000000000000" as const;
const taskB = "task_01j00000000000000000000001" as const;
const taskRestored = "task_01j00000000000000000000002" as const;
const taskRepeat = "task_01j00000000000000000000003" as const;
const taskComfy = "task_01j00000000000000000000004" as const;
const taskCancel = "task_01j00000000000000000000005" as const;
const correlation = "correlation_01j00000000000000000000000" as const;
const roots: string[] = [];
const artifactClock = { now: () => new Date("2026-08-03T00:00:00.000Z") };

class ProviderClock implements ProviderSemaphoreClock {
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }

  now(): number {
    return 0;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }
}

class FixtureComfyTransport implements ComfyUiTransportPort {
  readonly deleted: string[] = [];
  readonly prompts: Array<{
    readonly client_id: string;
    readonly prompt: Record<string, unknown>;
  }> = [];
  readonly uploaded: ResolvedWorkflowResource[] = [];
  historyResult: ComfyUiHistory = {
    completed: true,
    outputs: {
      "4": {
        audio: [{ filename: "fixture.mp3", subfolder: "outputs", type: "output" }],
      },
    },
    status: "success",
  };
  queueResult: ComfyUiQueueState = {
    pending_prompt_ids: [],
    running_prompt_ids: [],
  };
  interruptCalls = 0;
  #sequence = 0;

  async deletePending(promptId: string): Promise<void> {
    this.deleted.push(promptId);
  }

  async history(): Promise<ComfyUiHistory> {
    return this.historyResult;
  }

  async interrupt(): Promise<void> {
    this.interruptCalls += 1;
  }

  async queue(): Promise<ComfyUiQueueState> {
    return this.queueResult;
  }

  async submit(prompt: Record<string, unknown>, clientId: string): Promise<{
    readonly prompt_id: string;
  }> {
    this.prompts.push({ client_id: clientId, prompt });
    this.#sequence += 1;
    return { prompt_id: `prompt_${this.#sequence.toString().padStart(2, "0")}` };
  }

  async upload(resource: ResolvedWorkflowResource): Promise<{
    readonly name: string;
    readonly subfolder: string;
    readonly type: "input";
  }> {
    this.uploaded.push(resource);
    return { name: "fixture.bin", subfolder: "", type: "input" };
  }

  viewUrl(output: ComfyUiOutputFile): string {
    return `http://127.0.0.1:8188/view?filename=${encodeURIComponent(output.filename)}`;
  }

  async waitForCompletion(): Promise<"success"> {
    return "success";
  }
}

const credentialResolver: CredentialResolverPort = {
  async resolve(): Promise<CredentialLease> {
    throw new Error("Speech providers integration must remain credential-free");
  },
};

let root: string;
let tasksRoot: string;
let artifactStore: FsArtifactStore;
let processor: VerifiedSpeechAudioProcessor;
let runtime: VerifiedFfmpegRuntime;
let verifiedMp3: Uint8Array;
let verifiedWav: Uint8Array;
let workflowCatalog: Awaited<ReturnType<typeof loadUtilityWorkflowCatalog>>;
let artifactSequence = 0;
let preparedSequence = 0;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-speech-providers-speech-"));
  roots.push(root);
  tasksRoot = join(root, "tasks");
  artifactStore = new FsArtifactStore(tasksRoot, artifactClock);
  runtime = await new FfmpegRuntimeResolver().resolve({
    isPackaged: false,
    repositoryRoot,
  });
  const mediaRoot = join(root, "media");
  await mkdir(mediaRoot, { mode: 0o700 });
  processor = new VerifiedSpeechAudioProcessor({
    resolveRuntime: async () => runtime,
    utilityRoot: mediaRoot,
  });
  const wav = new Uint8Array(await readFile(
    join(repositoryRoot, "tests", "fixtures", "media", "bgm.wav"),
  ));
  verifiedWav = (await processor.process({
    budget: { max_bytes: 64 * 1024 * 1024, max_duration_seconds: 60 },
    bytes: wav,
    correlation_id: correlation,
    format: "wav",
    input_format: "auto",
    task_id: taskA,
  }, new AbortController().signal)).bytes;
  verifiedMp3 = (await processor.process({
    budget: { max_bytes: 64 * 1024 * 1024, max_duration_seconds: 60 },
    bytes: wav,
    correlation_id: correlation,
    format: "mp3",
    input_format: "auto",
    task_id: taskB,
  }, new AbortController().signal)).bytes;
  workflowCatalog = await loadUtilityWorkflowCatalog({
    onePixRoot: join(root, ".onepix"),
    resourcesRoot,
  });
});

afterAll(async () => {
  await Promise.all(roots.splice(0).map((path) =>
    rm(path, { force: true, recursive: true })
  ));
});

function edgeProfile(label: string): SafeProviderProfileV4 {
  const adapter = { id: "edge-speech", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "edge-speech",
    config: {},
    credential_kind: "none",
    display_name: label,
    enabled: true,
    endpoint: { kind: "edge-speech", origin: edgeOrigin, proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      max_attempts: 1,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 10,
      total_timeout_ms: 2_000,
    },
    models: [{
      adapter,
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "edge-read-aloud",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "edge-speech",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "edge-speech",
    result_origins: [],
    template_id: "edge-speech",
    template_version: 1,
  };
}

function comfyProfile(): SafeProviderProfileV4 {
  const adapter = { id: "comfyui", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "comfyui-speech",
    config: {},
    credential_kind: "none",
    display_name: "Local ComfyUI Speech",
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
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 10,
      total_timeout_ms: 2_000,
    },
    models: [{
      adapter,
      capabilities: ["speech", "workflow"],
      input_modalities: ["text"],
      model_id: "workflow-runtime",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "comfyui.local",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000002",
    provider_id: "comfyui.local",
    result_origins: [],
    template_id: "comfyui-local",
    template_version: 1,
  };
}

function snapshot(
  profile: SafeProviderProfileV4,
  revision: number,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      speech: {
        model_id: profile.provider_id === "edge-speech"
          ? "edge-read-aloud"
          : "workflow-runtime",
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      },
    },
    profiles: [profile],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function speechRequest(
  taskId: SpeechSynthesisRequest["task_id"],
  overrides: Partial<SpeechSynthesisRequest> = {},
): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 60, max_text_characters: 1_000 },
    correlation_id: correlation,
    format: "wav",
    speed: 1,
    task_id: taskId,
    text: "A reviewed narration",
    voice: "zh-CN-YunjianNeural",
    ...overrides,
  };
}

function audioStream(bytes: Uint8Array): EdgeTtsAudioStream {
  return {
    completed: Promise.resolve(),
    destroy() {},
    async *[Symbol.asyncIterator]() {
      yield new Uint8Array(bytes);
    },
  };
}

function createHost(options: {
  readonly comfyTransport?: FixtureComfyTransport;
  readonly edgeRuntime?: (profile: SafeProviderProfileV4) => ReturnType<
    typeof createUtilityEdgeSpeechRuntime
  >;
}): UtilityProviderHost {
  const writer = createUtilitySpeechArtifactWriter(artifactStore);
  const finalizer = createUtilityWorkflowSpeechFinalizer({
    artifactStore,
    ids: {
      nextArtifactId: () =>
        `art_${(artifactSequence++).toString(36).padStart(26, "0")}`,
    },
    processor,
  });
  return new UtilityProviderHost({
    clock: new ProviderClock(),
    credentialResolver,
    ids: {
      preparedProviderRegistryId: () =>
        `provider_prepared_${(preparedSequence++).toString(36).padStart(26, "0")}`,
    },
    speech: {
      artifactWriter: writer,
      createEdgeRuntime(profile) {
        if (options.edgeRuntime === undefined) {
          throw new Error("Unexpected Edge runtime creation");
        }
        return options.edgeRuntime(profile);
      },
      probe: createUtilityEdgeSpeechProbe(processor),
      workflowFinalizer: finalizer,
    },
    workflows: {
      bindings: new WorkflowTaskBindingStore(),
      catalog: workflowCatalog,
      clientId: () => "client_01j00000000000000000000000",
      createComfyUiRuntime() {
        const transport = options.comfyTransport;
        if (transport === undefined) {
          throw new Error("Unexpected ComfyUI runtime creation");
        }
        return {
          materializer: {
            async materialize(input: ComfyUiWorkflowMaterializeRequest) {
              const digest = createHash("sha256").update(verifiedMp3).digest("hex");
              await artifactStore.put({
                bytes: verifiedMp3,
                kind: input.kind,
                path: `workflow/${digest}.mp3`,
                task_id: input.task_id,
              });
              return generationArtifactRefSchema.parse({
                digest,
                id: `art_${digest.slice(0, 26)}`,
                kind: input.kind,
                schema_version: 1,
                task_id: input.task_id,
              });
            },
          },
          transport,
        };
      },
      resources: {
        async resolve(): Promise<never> {
          throw new Error("Speech providers do not resolve workflow resources");
        },
      },
      runningHubMaterializer: {
        async materialize(): Promise<never> {
          throw new Error("RunningHub is not part of speech-provider integration");
        },
      },
    },
  });
}

describe("Speech providers offline runtime integration", () => {
  it("keeps task leases isolated, restores A, and repeats Edge safely without external connections", async () => {
    const invocations: string[] = [];
    const closed: string[] = [];
    let factoryCreations = 0;
    const host = createHost({
      edgeRuntime(profile) {
        const label = profile.display_name;
        const clientFactory: EdgeTtsClientFactory = () => {
          factoryCreations += 1;
          const client: EdgeTtsClient = {
            close() {
              closed.push(label);
            },
            async connect() {},
            async stream() {
              invocations.push(label);
              return audioStream(verifiedWav);
            },
          };
          return client;
        };
        return createUtilityEdgeSpeechRuntime({
          async authorizeOrigin(origin) {
            expect(origin).toBe(edgeOrigin);
            return {
              addresses: [{ address: "13.107.5.88", family: 4 as const }],
              origin: edgeOrigin,
            };
          },
          clientFactory,
          limits: profile.limits,
        });
      },
    });
    const snapshotA = snapshot(edgeProfile("Snapshot A"), 1);
    const snapshotB = snapshot(edgeProfile("Snapshot B"), 2);
    const snapshotStore = new FsProviderSnapshotStore(tasksRoot, {
      verify: verifyProviderConfigSnapshot,
    });
    await snapshotStore.saveForTask(taskA, snapshotA);
    await host.applyStartupSnapshot(snapshotA);
    const leaseA = host.retainCurrent();
    await host.applyStartupSnapshot(snapshotB);
    const leaseB = host.retainCurrent();

    const resultA = await leaseA.resolveSpeech(leaseA.defaults.speech!).synthesize(
      speechRequest(taskA),
      new AbortController().signal,
    );
    const resultB = await leaseB.resolveSpeech(leaseB.defaults.speech!).synthesize(
      speechRequest(taskB),
      new AbortController().signal,
    );
    expect(invocations).toEqual(["Snapshot A", "Snapshot B"]);
    expect(resultA).toMatchObject({ channels: 1, format: "wav", sample_rate: 24_000 });
    expect(resultA.artifact.task_id).toBe(taskA);
    expect(resultB.artifact.task_id).toBe(taskB);

    const saved = await snapshotStore.loadForTask(taskA);
    expect(saved?.snapshot_id).toBe(snapshotA.snapshot_id);
    const restored = await host.restore(saved!, taskA);
    const restoredResult = await restored.resolveSpeech(restored.defaults.speech!).synthesize(
      speechRequest(taskRestored),
      new AbortController().signal,
    );
    expect(invocations.at(-1)).toBe("Snapshot A");
    expect(restoredResult.artifact.task_id).toBe(taskRestored);

    const summaries = [];
    for (let index = 0; index < 20; index += 1) {
      const result = await leaseA.resolveSpeech(leaseA.defaults.speech!).synthesize(
        speechRequest(taskRepeat),
        new AbortController().signal,
      );
      summaries.push({
        adapter: `${result.adapter.id}@${result.adapter.version}`,
        channels: result.channels,
        digest: result.artifact.digest,
        external_connections: 0,
        format: result.format,
        sample_rate: result.sample_rate,
      });
    }
    expect(new Set(summaries.map((value) => JSON.stringify(value))).size).toBe(1);
    expect(summaries.every(({ external_connections }) => external_connections === 0)).toBe(true);
    expect(factoryCreations).toBe(23);
    expect(closed).toHaveLength(factoryCreations);

    restored.release();
    leaseB.release();
    leaseA.release();
    host.dispose();
  }, 60_000);

  it("executes only reviewed ComfyUI tts-edge Speech and preserves explicit Workflow", async () => {
    const transport = new FixtureComfyTransport();
    const host = createHost({ comfyTransport: transport });
    await host.applyStartupSnapshot(snapshot(comfyProfile(), 3));
    const lease = host.retainCurrent();
    const speech = lease.resolveSpeech(lease.defaults.speech!);

    const result = await speech.synthesize(
      speechRequest(taskComfy),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      adapter: { id: "comfyui", version: "1.0.0" },
      channels: 1,
      format: "wav",
      sample_rate: 24_000,
    });
    expect(result.artifact.task_id).toBe(taskComfy);
    expect(transport.prompts).toHaveLength(1);
    expect(transport.prompts[0]?.prompt).toMatchObject({
      "3": { inputs: { value: "A reviewed narration" } },
      "4": { class_type: "SaveAudioMP3" },
      "7": { inputs: { value: "zh-CN-YunjianNeural" } },
      "8": { inputs: { value: 1 } },
    });
    const records = await artifactStore.list(taskComfy);
    const published = records.find(({ sha256 }) => sha256 === result.artifact.digest);
    expect(published?.path).toBe(`speech/${result.artifact.digest}.wav`);
    expect(await artifactStore.get(taskComfy, published!.path)).toEqual(
      expect.objectContaining({ byteLength: expect.any(Number) }),
    );

    const submitCount = transport.prompts.length;
    await expect(speech.synthesize(speechRequest(taskComfy, {
      reference_audio: {
        digest: "a".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskComfy,
      },
    }), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(transport.prompts).toHaveLength(submitCount);

    const workflow = lease.resolveWorkflow({
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "comfyui.local",
      workflow_id: "tts-edge",
    }, "tts-edge");
    const submission = await workflow.submit({
      artifacts: [],
      correlation_id: correlation,
      parameters: {
        speed: 1,
        text: "Explicit reviewed workflow",
        voice: "zh-CN-YunjianNeural",
      },
      resources: [],
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "comfyui.local",
        workflow_id: "tts-edge",
      },
      task_id: taskCancel,
    }, new AbortController().signal);
    transport.queueResult = {
      pending_prompt_ids: [submission.external_task_ref],
      running_prompt_ids: [],
    };
    await workflow.cancel({
      correlation_id: correlation,
      external_task_ref: submission.external_task_ref,
      profile_id: "provider_profile_01j00000000000000000000002",
      task_id: taskCancel,
    }, new AbortController().signal);
    expect(transport.deleted).toEqual([submission.external_task_ref]);

    lease.release();
    host.dispose();
  }, 60_000);

  it("closes an active Edge client exactly once when synthesis is cancelled", async () => {
    let start!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      start = resolveStarted;
    });
    const close = vi.fn();
    const destroy = vi.fn();
    const client: EdgeTtsClient = {
      close,
      async connect() {},
      async stream() {
        return {
          completed: new Promise<void>(() => undefined),
          destroy,
          [Symbol.asyncIterator]() {
            return {
              next: () => {
                start();
                return new Promise<IteratorResult<Uint8Array>>(() => undefined);
              },
            };
          },
        };
      },
    };
    const host = createHost({
      edgeRuntime(profile) {
        return createUtilityEdgeSpeechRuntime({
          async authorizeOrigin() {
            return {
              addresses: [{ address: "13.107.5.88", family: 4 as const }],
              origin: edgeOrigin,
            };
          },
          clientFactory: () => client,
          limits: profile.limits,
        });
      },
    });
    await host.applyStartupSnapshot(snapshot(edgeProfile("Cancelable Edge"), 4));
    const lease = host.retainCurrent();
    const controller = new AbortController();
    const pending = lease.resolveSpeech(lease.defaults.speech!).synthesize(
      speechRequest(taskCancel),
      controller.signal,
    );
    await started;
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(pending).rejects.toMatchObject({
      failure: { code: "CANCELLED", phase: "cancel" },
    });
    expect(destroy).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();

    lease.release();
    host.dispose();
  });
});
