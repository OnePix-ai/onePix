import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  pipelineRequestSchema,
  taskRunSchema,
  templateBundleRefSchema,
  type PipelineRequestV1,
  type TaskEventPayloadV1,
  type TaskId,
} from "@onepix/domain";
import {
  FfmpegRuntimeResolver,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import type {
  CredentialLease,
  CredentialResolverPort,
  ProviderConfigSnapshot,
  ProviderProfileId,
} from "@onepix/model-ports";
import { PipelineRunner, type PipelineCheckpointV1 } from "@onepix/pipelines";
import {
  FsArtifactStore,
  FsCheckpointStore,
  FsProviderSnapshotStore,
  FsTaskStore,
} from "@onepix/persistence";
import {
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
import {
  ImmutableTemplateBundleLoader,
  ImmutableTemplateCatalog,
} from "@onepix/resources/node";

import {
  UtilityProviderHost,
} from "../../apps/desktop/src/utility/provider/host.js";
import {
  UtilityPipelineExecutionAdapter,
} from "../../apps/desktop/src/utility/runtime.js";
import {
  createUtilityStandardServices,
} from "../../apps/desktop/src/utility/standard/services.js";

const repositoryRoot = new URL("../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const roots: string[] = [];
const now = "2026-07-29T00:00:00.000Z";
const pipelineClock = { now: () => new Date(now) };
const profileId =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const credentialA = "credential_01j00000000000000000000000";
const credentialB = "credential_01j00000000000000000000001";
const taskA = "task_00000000000000000000000011" as TaskId;
const taskB = "task_00000000000000000000000012" as TaskId;
const taskMissingCredential =
  "task_00000000000000000000000013" as TaskId;
const taskMissingCapability =
  "task_00000000000000000000000014" as TaskId;
const taskMissingSnapshot =
  "task_00000000000000000000000015" as TaskId;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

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

class OfflineProviderHttp {
  readonly availableCredentials = new Set([credentialA, credentialB]);
  readonly calls: Array<{
    readonly credential_ref: string;
    readonly model_id: string;
  }> = [];
  readonly firstAStarted = deferred<void>();
  #blockFirstA = true;

  async request(
    request: ProviderHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    const body = JSON.parse(
      new TextDecoder().decode(request.body),
    ) as { readonly model: string };
    const credentialRef = request.authorization?.credential_ref;
    if (credentialRef === undefined) {
      throw new Error("Provider authorization was not supplied");
    }
    this.calls.push({
      credential_ref: credentialRef,
      model_id: body.model,
    });
    if (!this.availableCredentials.has(credentialRef)) {
      return {
        body: new TextEncoder().encode(JSON.stringify({
          body: "raw upstream body",
          credential: credentialRef,
          path: "/Users/private/provider.json",
          url: "https://upstream.example/private",
        })),
        headers: {},
        status: 401,
      };
    }
    if (body.model === "fixture-text-a" && this.#blockFirstA) {
      this.#blockFirstA = false;
      this.firstAStarted.resolve();
      await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(new Error("Private cancellation detail"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    return completion(
      body.model,
      JSON.stringify({ narrations: [`Narration from ${body.model}.`] }),
    );
  }
}

function completion(model: string, content: string): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        index: 0,
        message: { content, role: "assistant" },
      }],
      model,
    })),
    headers: {},
    status: 200,
  };
}

function snapshot(
  revision: number,
  modelId: string,
  credentialRef: string,
): ProviderConfigSnapshot {
  const adapter = { id: "openai-compatible", version: "1.0.0" } as const;
  return createProviderConfigSnapshot({
    defaults: {
      text: { model_id: modelId, provider_id: "fixture-provider" },
    },
    profiles: [{
      adapter,
      credential_ref: credentialRef,
      display_name: `Fixture ${modelId}`,
      enabled: true,
      limits: {
        concurrency: 1,
        connect_timeout_ms: 1_000,
        first_byte_timeout_ms: 1_000,
        idle_timeout_ms: 1_000,
        max_attempts: 1,
        retry_base_delay_ms: 1,
        retry_max_delay_ms: 1,
        total_timeout_ms: 60_000,
      },
      models: [{
        adapter,
        capabilities: ["text"],
        input_modalities: ["text"],
        model_id: modelId,
        output_modalities: ["text", "json"],
        parameter_schema: {},
        provider_id: "fixture-provider",
        verified: true,
        version: "2026-07-29",
      }],
      origin: "https://offline-provider.invalid",
      profile_id: profileId,
      provider_id: "fixture-provider",
      proxy: null,
    }],
    revision,
    schema_version: 1,
  });
}

const snapshotA = snapshot(101, "fixture-text-a", credentialA);
const snapshotB = snapshot(102, "fixture-text-b", credentialB);
const snapshotWithoutCapability = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 103,
  schema_version: 1,
});

const credentialResolver: CredentialResolverPort = {
  async resolve(): Promise<CredentialLease> {
    throw new Error("Offline Provider transport owns this boundary");
  },
};

function taskRun(taskId: TaskId) {
  return taskRunSchema.parse({
    created_at: now,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    schema_version: 1,
    status: "running",
    task_id: taskId,
    updated_at: now,
  });
}

function trace(snapshotValue: ProviderConfigSnapshot) {
  return {
    provider_snapshot_id: snapshotValue.snapshot_id,
    provider_snapshot_sha256: snapshotValue.snapshot_id.slice(
      "provider_snapshot_".length,
    ),
  };
}

function checkpointForTask(
  source: PipelineCheckpointV1,
  taskId: TaskId,
  snapshotValue: ProviderConfigSnapshot,
): PipelineCheckpointV1 {
  return {
    ...source,
    context: {
      ...source.context,
      provider_snapshot: trace(snapshotValue),
      task_id: taskId,
      workspace_path: `workspaces/${taskId}`,
    },
    task_id: taskId,
  };
}

describe("Standard Provider filesystem integration", () => {
  let runtime: VerifiedFfmpegRuntime;

  beforeAll(async () => {
    runtime = await new FfmpegRuntimeResolver().resolve({
      isPackaged: false,
      repositoryRoot,
    });
  });

  afterAll(async () => {
    await Promise.all(roots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true })
    ));
  });

  it("persists, pins, restores, fails closed, and cleans terminal snapshots", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-fs-"));
    const recoveryRoot = await mkdtemp(
      join(tmpdir(), "onepix-provider-recovery-"),
    );
    roots.push(root, recoveryRoot);
    const tasksRoot = join(root, "tasks");
    const recoveryTasksRoot = join(recoveryRoot, "tasks");
    const http = new OfflineProviderHttp();
    let preparedSequence = 0;
    const host = new UtilityProviderHost({
      clock: new ProviderClock(),
      credentialResolver,
      createHttpTransport: () =>
        http as unknown as ProviderHttpTransport,
      ids: {
        preparedProviderRegistryId: () =>
          `provider_prepared_${(preparedSequence++).toString(36).padStart(26, "0")}`,
      },
    });
    const original = await createHarness(tasksRoot, root, host, runtime);
    const recovery = await createHarness(
      recoveryTasksRoot,
      recoveryRoot,
      host,
      runtime,
    );
    const observer = (events: TaskEventPayloadV1[]) => ({
      onEvent: async (event: TaskEventPayloadV1) => void events.push(event),
    });
    const eventsA: TaskEventPayloadV1[] = [];
    const eventsB: TaskEventPayloadV1[] = [];
    const eventsResume: TaskEventPayloadV1[] = [];

    try {
      await host.applyStartupSnapshot(snapshotA);
      await original.taskStore.saveRun(taskRun(taskA));
      const pendingA = original.execution.start(
        taskA,
        original.request,
        observer(eventsA),
      );
      await http.firstAStarted.promise;
      const persistedA = await original.snapshotStore.loadForTask(taskA);
      const checkpointA = await original.checkpointStore.load(taskA);
      expect(persistedA?.snapshot_id).toBe(snapshotA.snapshot_id);
      expect(checkpointA?.context.provider_snapshot).toEqual(trace(snapshotA));

      await host.applyStartupSnapshot(snapshotB);
      await original.taskStore.saveRun(taskRun(taskB));
      const outcomeB = await original.execution.start(
        taskB,
        original.request,
        observer(eventsB),
      );
      expect(outcomeB.status).toBe("completed");
      expect(await original.taskStore.loadMetadata(taskB)).toMatchObject({
        config: trace(snapshotB),
      });
      expect(await original.snapshotStore.loadForTask(taskB)).toBeUndefined();
      expect(http.calls.map(({ model_id }) => model_id)).toEqual([
        "fixture-text-a",
        "fixture-text-b",
      ]);

      await mkdir(recoveryTasksRoot, { recursive: true });
      await cp(
        join(tasksRoot, taskA),
        join(recoveryTasksRoot, taskA),
        { recursive: true },
      );
      await mkdir(join(recoveryRoot, "media"), {
        mode: 0o700,
        recursive: true,
      });
      expect(
        (await recovery.snapshotStore.loadForTask(taskA))?.snapshot_id,
      ).toBe(snapshotA.snapshot_id);
      expect(await recovery.checkpointStore.load(taskA)).toBeDefined();
      await recovery.taskStore.markUnfinishedInterrupted(now);
      expect((await recovery.taskStore.loadRun(taskA))?.status).toBe(
        "interrupted",
      );

      await original.execution.cancel(taskA);
      const cancelledA = await pendingA;
      expect(cancelledA.status).toBe("cancelled");
      expect(await original.snapshotStore.loadForTask(taskA)).toBeUndefined();

      const resumedA = await recovery.execution.resume(
        taskA,
        observer(eventsResume),
      );
      expect(resumedA.status).toBe("completed");
      expect(await recovery.taskStore.loadMetadata(taskA)).toMatchObject({
        config: trace(snapshotA),
      });
      expect(host.currentSnapshotId()).toBe(snapshotB.snapshot_id);
      expect(await recovery.snapshotStore.loadForTask(taskA)).toBeUndefined();
      expect(await recovery.checkpointStore.load(taskA)).toBeUndefined();
      expect(http.calls.map(({ model_id }) => model_id)).toEqual([
        "fixture-text-a",
        "fixture-text-b",
        "fixture-text-a",
      ]);

      if (checkpointA === undefined) {
        throw new Error("Interrupted checkpoint was not persisted");
      }
      await recovery.taskStore.saveRun(taskRun(taskMissingCredential));
      await recovery.checkpointStore.save(checkpointForTask(
        checkpointA,
        taskMissingCredential,
        snapshotA,
      ));
      await recovery.snapshotStore.saveForTask(
        taskMissingCredential,
        snapshotA,
      );
      http.availableCredentials.delete(credentialA);
      const credentialEvents: TaskEventPayloadV1[] = [];
      const missingCredential = await recovery.execution.resume(
        taskMissingCredential,
        observer(credentialEvents),
      );
      expect(missingCredential).toEqual({
        error: {
          code: "AUTH_FAILED",
          message: "Text provider authentication failed",
          retryable: false,
        },
        status: "failed",
      });
      expect(JSON.stringify({ credentialEvents, missingCredential })).not
        .toMatch(
          /credential_01j|raw upstream body|\/Users\/private|upstream\.example/u,
        );
      expect(
        await recovery.snapshotStore.loadForTask(taskMissingCredential),
      ).toBeUndefined();

      await recovery.taskStore.saveRun(taskRun(taskMissingCapability));
      await recovery.checkpointStore.save(checkpointForTask(
        checkpointA,
        taskMissingCapability,
        snapshotWithoutCapability,
      ));
      await recovery.snapshotStore.saveForTask(
        taskMissingCapability,
        snapshotWithoutCapability,
      );
      const callsBeforeCapability = http.calls.length;
      const missingCapability = await recovery.execution.resume(
        taskMissingCapability,
        observer([]),
      );
      expect(missingCapability).toEqual({
        error: {
          code: "CONFIG_MISSING",
          message: "Text provider is not configured",
          retryable: false,
        },
        status: "failed",
      });
      expect(http.calls).toHaveLength(callsBeforeCapability);
      expect(
        await recovery.snapshotStore.loadForTask(taskMissingCapability),
      ).toBeUndefined();

      await recovery.taskStore.saveRun(taskRun(taskMissingSnapshot));
      const callsBeforeMissing = http.calls.length;
      const missingSnapshot = await recovery.execution.resume(
        taskMissingSnapshot,
        observer([]),
      );
      expect(missingSnapshot).toEqual({
        error: {
          code: "WORKFLOW_FAILED",
          message: "Pipeline execution failed",
          retryable: false,
        },
        status: "failed",
      });
      expect(http.calls).toHaveLength(callsBeforeMissing);
      expect(host.currentSnapshotId()).toBe(snapshotB.snapshot_id);
    } finally {
      host.dispose();
    }
  }, 120_000);
});

async function createHarness(
  tasksRoot: string,
  root: string,
  host: UtilityProviderHost,
  runtime: VerifiedFfmpegRuntime,
) {
  const artifactStore = new FsArtifactStore(tasksRoot, pipelineClock);
  const checkpointStore = new FsCheckpointStore(tasksRoot);
  const snapshotStore = new FsProviderSnapshotStore(tasksRoot, {
    verify: verifyProviderConfigSnapshot,
  });
  const taskStore = new FsTaskStore(tasksRoot);
  const catalog = new ImmutableTemplateCatalog(resourcesRoot);
  const entries = await catalog.list();
  const template = entries.find(
    ({ id }) => id === "onepix.1080x1920.static-default",
  );
  if (template === undefined) throw new Error("Static template is unavailable");
  let sequence = 0;
  const assembly = createUtilityStandardServices({
    artifactStore,
    bundleLoader: new ImmutableTemplateBundleLoader(resourcesRoot),
    clock: pipelineClock,
    fixtureCapabilities: true,
    fixtureVideoBytes: new Uint8Array(
      await readFile(join(fixtureRoot, "square-input.mp4")),
    ),
    ids: {
      nextArtifactId: () =>
        `art_${(sequence++).toString(36).padStart(26, "0")}`,
      nextCorrelationId: () =>
        `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
      nextExternalTaskRef: () =>
        `fixture.${(sequence++).toString(36).padStart(26, "0")}`,
      nextRenderRequestId: () =>
        `render_${(sequence++).toString(36).padStart(26, "0")}`,
    },
    renderBridge: {
      async render(payload) {
        const png = new PNG({
          height: payload.request.expected_canvas.height,
          width: payload.request.expected_canvas.width,
        });
        png.data.fill(0xff);
        const bytes = Uint8Array.from(PNG.sync.write(png));
        return {
          correlation_id: payload.request.correlation_id,
          diagnostics: [],
          has_alpha: false,
          height: payload.request.expected_canvas.height,
          png: bytes.buffer,
          png_sha256: createHash("sha256").update(bytes).digest("hex"),
          render_duration_ms: 1,
          schema_version: 1 as const,
          task_id: payload.request.task_id,
          width: payload.request.expected_canvas.width,
        };
      },
    },
    runtimeResolver: async () => runtime,
    taskStore,
    templateCatalog: catalog,
    utilityRoot: join(root, "media"),
  });
  const input = await assembly.requests.create({
    mode: "generate",
    n_scenes: 1,
    narration_max_words: 20,
    narration_min_words: 1,
    schema_version: 1,
    template: templateBundleRefSchema.parse({
      digest: template.digest,
      id: template.id,
      version: template.version,
    }),
    text: "Provider filesystem fixture.",
    title: "Provider fixture",
  });
  const request: PipelineRequestV1 = pipelineRequestSchema.parse({
    input,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    schema_version: 1,
  });
  const execution = new UtilityPipelineExecutionAdapter({
    clock: pipelineClock,
    createRunner(observer) {
      const runner = new PipelineRunner({
        checkpointStore,
        clock: pipelineClock,
        pipelineEventSink: {
          emit: (event) => observer.onEvent({ event, kind: "pipeline" }),
        },
        requestHasher: { hash: async () => "a".repeat(64) },
        sleeper: { sleep: async () => undefined },
        traceSink: {
          emit: (event) => observer.onEvent({ event, kind: "trace" }),
        },
      });
      return {
        resume: (value) =>
          runner.resume(
            value as Parameters<PipelineRunner["resume"]>[0],
          ),
        run: (value) =>
          runner.run({
            ...value,
            input,
          } as Parameters<PipelineRunner["run"]>[0]),
      };
    },
    providerTasks: {
      providers: host,
      snapshots: snapshotStore,
      standardTaskServices: assembly.taskServices,
    },
    registry: assembly.registry,
    services: assembly.services,
    taskRuns: taskStore,
  });
  return {
    checkpointStore,
    execution,
    request,
    snapshotStore,
    taskStore,
  };
}
