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
  CredentialPurpose,
  CredentialRef,
  CredentialResolverPort,
  ProviderConfigSnapshot,
  ProviderProfileId,
  ProviderRegistryLease,
  SpeechSynthesisPort,
  TextGenerationPort,
  WorkflowDescriptor,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import { ProviderOperationError } from "@onepix/model-ports";
import { PipelineRunner, type PipelineCheckpointV1 } from "@onepix/pipelines";
import {
  FsArtifactStore,
  FsCheckpointStore,
  FsProviderSnapshotStore,
  FsTaskStore,
} from "@onepix/persistence";
import {
  createProviderConfigSnapshot,
  createProviderFailure,
  verifyProviderConfigSnapshot,
  WorkflowTaskBindingStore,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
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
import {
  type ProviderHttpTransportRequestExecutor,
  withProviderHttpTransportRequestExecutor,
  withProviderHttpTransportRequestObserver,
} from "../../packages/provider-adapters/src/internal/provider-http-transport-test-seam.js";

const providerHttpsBoundary = (() => {
  let firstRequestStartedResolve!: () => void;
  const firstRequestStarted = new Promise<void>((resolve) => {
    firstRequestStartedResolve = resolve;
  });
  const calls: Array<{
    readonly authorization: string | undefined;
    readonly model_id: string;
    readonly url: string;
  }> = [];
  let blockFirstRequest = true;
  return {
    calls,
    firstRequestStarted,
    async request(
      url: string | URL,
      options: {
        readonly body?: Uint8Array;
        readonly headers?: Readonly<Record<string, string>>;
        readonly signal?: AbortSignal;
      },
    ) {
      const body = JSON.parse(
        new TextDecoder().decode(options.body),
      ) as { readonly model: string };
      calls.push({
        authorization: options.headers?.authorization,
        model_id: body.model,
        url: String(url),
      });
      if (blockFirstRequest) {
        blockFirstRequest = false;
        firstRequestStartedResolve();
        await new Promise<never>((_resolve, reject) => {
          const abort = () => reject(new Error("HTTPS fixture aborted"));
          options.signal?.addEventListener("abort", abort, { once: true });
          if (options.signal?.aborted === true) abort();
        });
      }
      const responseBody = JSON.stringify({
        choices: [{
          finish_reason: "stop",
          index: 0,
          message: {
            content: JSON.stringify({
              narrations: [`Narration from ${body.model}.`],
            }),
            role: "assistant",
          },
        }],
        model: body.model,
      });
      return {
        body: (async function* () {
          yield new TextEncoder().encode(responseBody);
        })(),
        headers: {},
        statusCode: 200,
      };
    },
  };
})();

const repositoryRoot = new URL("../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const roots: string[] = [];
const now = "2026-07-29T00:00:00.000Z";
const pipelineClock = { now: () => new Date(now) };
const profileId =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const credentialA =
  "credential_01j00000000000000000000000" as CredentialRef;
const credentialB =
  "credential_01j00000000000000000000001" as CredentialRef;
const taskA = "task_00000000000000000000000011" as TaskId;
const taskB = "task_00000000000000000000000012" as TaskId;
const taskMissingCredential =
  "task_00000000000000000000000013" as TaskId;
const taskMissingCapability =
  "task_00000000000000000000000014" as TaskId;
const taskMissingSnapshot =
  "task_00000000000000000000000015" as TaskId;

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

class RevocableCredentialResolver implements CredentialResolverPort {
  readonly calls: Array<{
    readonly purpose: CredentialPurpose;
    readonly reference: CredentialRef;
  }> = [];
  readonly #secrets = new Map<CredentialRef, string>([
    [credentialA, "sk-old-provider-secret"],
    [credentialB, "sk-current-provider-secret"],
  ]);

  revoke(reference: CredentialRef): void {
    this.#secrets.delete(reference);
  }

  async resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    this.calls.push({ purpose, reference });
    if (signal.aborted) {
      throw new DOMException("Credential resolution cancelled", "AbortError");
    }
    const secretValue = this.#secrets.get(reference);
    if (secretValue === undefined) {
      throw new ProviderOperationError(createProviderFailure({
        adapter: { id: "provider-core", version: "1.0.0" },
        code: "AUTHENTICATION_FAILED",
        correlation_id: "correlation_00000000000000000000000000",
        detail: [
          reference,
          "raw credential cause",
          "raw upstream body",
          "/Users/private/provider.json",
          "https://upstream.example/private",
        ].join(" "),
        phase: "connect",
        provider_id: "provider-core",
        retryable: false,
      }));
    }
    return Object.freeze({
      async use<T>(
        consumer: (secret: Uint8Array) => Promise<T>,
      ): Promise<T> {
        const secret = new TextEncoder().encode(secretValue);
        try {
          return await consumer(secret);
        } finally {
          secret.fill(0);
        }
      },
    });
  }
}

function snapshot(
  revision: number,
  modelId: string,
  credentialRef: string,
  origin: string,
): ProviderConfigSnapshot {
  const adapter = { id: "openai-compatible", version: "1.0.0" } as const;
  return createProviderConfigSnapshot({
    defaults: {
      text: {
        model_id: modelId,
        profile_id: profileId,
        provider_id: "fixture-provider",
      },
    },
    profiles: [{
      adapter,
      alias: `fixture-${modelId}`,
      config: {},
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin, proxy: null },
      profile_id: profileId,
      provider_id: "fixture-provider",
      result_origins: [origin],
      template_id: "openai-compatible",
      template_version: 1,
    }],
    revision,
    agent_defaults: {},
    schema_version: 5,
  });
}

const snapshotWithoutCapability = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 103,
  agent_defaults: {},
  schema_version: 5,
});

function taskRun(taskId: TaskId) {
  return taskRunSchema.parse({
    created_at: now,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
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

  it("derives workflow capability descriptors only from the retained provider lease", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-workflow-capability-"));
    roots.push(root);
    const tasksRoot = join(root, "tasks");
    const artifactStore = new FsArtifactStore(tasksRoot, pipelineClock);
    const taskStore = new FsTaskStore(tasksRoot);
    let sequence = 0;
    const assembly = createUtilityStandardServices({
      artifactStore,
      bundleLoader: new ImmutableTemplateBundleLoader(resourcesRoot),
      clock: pipelineClock,
      fixtureCapabilities: false,
      ids: {
        nextArtifactId: () => `art_${(sequence++).toString(36).padStart(26, "0")}`,
        nextCorrelationId: () => `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
        nextExternalTaskRef: () => `workflow.${(sequence++).toString(36).padStart(26, "0")}`,
        nextRenderRequestId: () => `render_${(sequence++).toString(36).padStart(26, "0")}`,
      },
      renderBridge: {
        async render() {
          throw new Error("Rendering is not used by this capability test");
        },
      },
      runtimeResolver: async () => runtime,
      taskStore,
      templateCatalog: new ImmutableTemplateCatalog(resourcesRoot),
      utilityRoot: join(root, "media"),
    });
    const workflow: WorkflowDescriptor = {
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "d".repeat(64),
      display_name: "Lease image workflow",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-lease",
    };
    const text: TextGenerationPort = {
      async generate() {
        throw new Error("Text generation is not used by this capability test");
      },
    };
    const workflowPort = {} as WorkflowExecutionPort;
    const lease = {
      catalog: [],
      defaults: { text: { model_id: "text", profile_id: profileId, provider_id: "text" } },
      release() {},
      resolveImage() { throw new Error("unused"); },
      resolveSpeech() { throw new Error("unused"); },
      resolveTranscription() { throw new Error("unused"); },
      resolveText: () => text,
      videoInputRoles() { throw new Error("unused"); },
      resolveVideo() { throw new Error("unused"); },
      resolveVision() { throw new Error("unused"); },
      resolveWorkflow(selection, workflowId) {
        expect(selection).toEqual({
          model_id: "workflow-runtime",
          profile_id: profileId,
          provider_id: "comfyui.local",
          workflow_id: "image-lease",
        });
        expect(workflowId).toBe("image-lease");
        return workflowPort;
      },
      retain() { return this; },
      snapshot: snapshotWithoutCapability,
      snapshot_id: snapshotWithoutCapability.snapshot_id,
      workflow_catalog: [{ alias: "local-comfyui", profile_id: profileId, workflow }],
    } satisfies ProviderRegistryLease;

    const task = assembly.taskServices.create(lease);
    await expect(task.services.capabilities.resolve({
      media_kind: "image",
      registry_identity: "image-lease",
      selection: {
        model_id: "workflow-runtime",
        profile_id: profileId,
        provider_id: "comfyui.local",
        workflow_id: "image-lease",
      },
    }, new AbortController().signal)).resolves.toEqual({
      adapter: workflow.adapter,
      execution: "workflow",
      media_kind: "image",
      registry_identity: "image-lease",
      runninghub_eligible: false,
      selection: {
        model_id: "workflow-runtime",
        profile_id: profileId,
        provider_id: "comfyui.local",
        workflow_id: "image-lease",
      },
      supports_cancel: true,
    });
  });

  it("publishes direct Speech through the exact retained lease on the task filesystem", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-speech-lease-"));
    roots.push(root);
    const tasksRoot = join(root, "tasks");
    const artifactStore = new FsArtifactStore(tasksRoot, pipelineClock);
    const taskStore = new FsTaskStore(tasksRoot);
    let sequence = 0;
    const assembly = createUtilityStandardServices({
      artifactStore,
      bundleLoader: new ImmutableTemplateBundleLoader(resourcesRoot),
      clock: pipelineClock,
      fixtureCapabilities: false,
      ids: {
        nextArtifactId: () => `art_${(sequence++).toString(36).padStart(26, "0")}`,
        nextCorrelationId: () => `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
        nextExternalTaskRef: () => `workflow.${(sequence++).toString(36).padStart(26, "0")}`,
        nextRenderRequestId: () => `render_${(sequence++).toString(36).padStart(26, "0")}`,
      },
      renderBridge: {
        async render() {
          throw new Error("Rendering is not used by this Speech test");
        },
      },
      runtimeResolver: async () => runtime,
      taskStore,
      templateCatalog: new ImmutableTemplateCatalog(resourcesRoot),
      utilityRoot: join(root, "media"),
    });
    const speechSelection = {
      model_id: "speech-exact",
      profile_id: profileId,
      provider_id: "speech-provider",
    };
    const resolvedSelections: unknown[] = [];
    const speech: SpeechSynthesisPort = {
      async synthesize(request) {
        const bytes = new TextEncoder().encode("exact retained speech");
        const record = await artifactStore.put({
          bytes,
          kind: "audio",
          path: "speech/exact-retained.wav",
          task_id: request.task_id,
        });
        return {
          adapter: { id: "fixture-speech", version: "1.0.0" },
          artifact: {
            digest: record.sha256,
            id: "art_01k00000000000000000000031",
            kind: "audio",
            schema_version: 1,
            task_id: request.task_id,
          },
          channels: 1,
          diagnostics: [],
          duration_seconds: 0.5,
          format: request.format,
          sample_rate: 24_000,
        };
      },
    };
    const unsupported = () => {
      throw new Error("Unexpected capability resolution");
    };
    const lease = {
      catalog: [{
        alias: "Exact Speech",
        model: {
          adapter: { id: "fixture-speech", version: "1.0.0" },
          capabilities: ["speech"],
          input_modalities: ["text"],
          model_id: speechSelection.model_id,
          output_modalities: ["audio"],
          parameter_schema: {},
          provider_id: speechSelection.provider_id,
          verified: true,
          version: "2026-08-15",
        },
        profile_id: speechSelection.profile_id,
      }],
      defaults: {
        speech: speechSelection,
        text: { model_id: "text", profile_id: profileId, provider_id: "text" },
      },
      release() {},
      resolveImage: unsupported,
      resolveSpeech(selection: unknown) {
        resolvedSelections.push(selection);
        return speech;
      },
      resolveTranscription() { throw new Error("unused"); },
      resolveText: () => ({
        async generate() {
          throw new Error("Text generation is not used by this Speech test");
        },
      }),
      videoInputRoles: unsupported,
      resolveVideo: unsupported,
      resolveVision: unsupported,
      resolveWorkflow: unsupported,
      retain() { return this; },
      snapshot: snapshotWithoutCapability,
      snapshot_id: snapshotWithoutCapability.snapshot_id,
      workflow_catalog: [],
    } satisfies ProviderRegistryLease;

    const task = assembly.taskServices.create(lease);
    await expect(task.services.assets.synthesizeSpeech({
      budget: { max_duration_seconds: 60, max_text_characters: 1_000 },
      correlation_id: "correlation_01k00000000000000000000031",
      format: "wav",
      selection: speechSelection,
      speed: 1,
      task_id: taskA,
      text: "Exact retained Speech.",
      voice: "fixture-voice",
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact: { kind: "audio", task_id: taskA },
      path: "speech/exact-retained.wav",
    });
    expect(resolvedSelections).toEqual([speechSelection]);
    await expect(artifactStore.list(taskA)).resolves.toHaveLength(1);
  });

  it("persists, pins, restores, fails closed, and cleans terminal snapshots", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-fs-"));
    const recoveryRoot = await mkdtemp(
      join(tmpdir(), "onepix-provider-recovery-"),
    );
    roots.push(root, recoveryRoot);
    const tasksRoot = join(root, "tasks");
    const recoveryTasksRoot = join(recoveryRoot, "tasks");
    const providerOrigin = "https://offline-provider.example";
    const snapshotA = snapshot(
      101,
      "fixture-text-a",
      credentialA,
      providerOrigin,
    );
    const snapshotB = snapshot(
      102,
      "fixture-text-b",
      credentialB,
      providerOrigin,
    );
    const credentialResolver = new RevocableCredentialResolver();
    const transportDispatches: Array<{
      readonly idempotent: boolean;
      readonly method: "DELETE" | "GET" | "POST";
    }> = [];
    let preparedSequence = 0;
    const host = new UtilityProviderHost({
      clock: new ProviderClock(),
      credentialResolver,
      createHttpTransport: () => new ProviderHttpTransport(
        withProviderHttpTransportRequestExecutor(
          withProviderHttpTransportRequestObserver({
            credentialResolver,
            endpointPolicy: new ProviderEndpointPolicy({
              lookup: async () => [{
                address: "93.184.216.34",
                family: 4,
              }],
            }),
          }, (request) => transportDispatches.push(request)),
          providerHttpsBoundary.request as
            unknown as ProviderHttpTransportRequestExecutor,
        ),
      ),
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
    let pendingA: ReturnType<typeof original.execution.start> | undefined;

    try {
      await host.applyStartupSnapshot(snapshotA);
      await original.taskStore.saveRun(taskRun(taskA));
      pendingA = original.execution.start(
        taskA,
        await original.requestFor(snapshotA),
        observer(eventsA),
      );
      await providerHttpsBoundary.firstRequestStarted;
      expect(credentialResolver.calls.map(({ reference }) => reference))
        .toEqual([credentialA]);
      const persistedA = await original.snapshotStore.loadForTask(taskA);
      const checkpointA = await original.checkpointStore.load(taskA);
      expect(persistedA?.snapshot_id).toBe(snapshotA.snapshot_id);
      expect(checkpointA?.context.provider_snapshot).toEqual(trace(snapshotA));

      await host.applyStartupSnapshot(snapshotB);
      await original.taskStore.saveRun(taskRun(taskB));
      const outcomeB = await original.execution.start(
        taskB,
        await original.requestFor(snapshotB),
        observer(eventsB),
      );
      expect(outcomeB.status).toBe("completed");
      expect(await original.taskStore.loadMetadata(taskB)).toMatchObject({
        config: trace(snapshotB),
      });
      expect(await original.snapshotStore.loadForTask(taskB)).toBeUndefined();
      expect(credentialResolver.calls.map(({ reference }) => reference))
        .toEqual([credentialA, credentialB]);
      expect(providerHttpsBoundary.calls.map(({ model_id }) => model_id))
        .toEqual(["fixture-text-a", "fixture-text-b"]);
      expect(transportDispatches).toHaveLength(2);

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
      expect(credentialResolver.calls.map(({ reference }) => reference))
        .toEqual([credentialA, credentialB, credentialA]);
      expect(providerHttpsBoundary.calls.map(({ model_id }) => model_id))
        .toEqual([
          "fixture-text-a",
          "fixture-text-b",
          "fixture-text-a",
        ]);
      expect(providerHttpsBoundary.calls.map(({ authorization }) =>
        authorization
      )).toEqual([
        "Bearer sk-old-provider-secret",
        "Bearer sk-current-provider-secret",
        "Bearer sk-old-provider-secret",
      ]);
      expect(transportDispatches).toHaveLength(3);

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
      const dispatchesBeforeMissingCredential = transportDispatches.length;
      const httpsCallsBeforeMissingCredential =
        providerHttpsBoundary.calls.length;
      credentialResolver.revoke(credentialA);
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
      expect(credentialResolver.calls.at(-1)).toMatchObject({
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: profileId,
          provider_id: "fixture-provider",
        },
        reference: credentialA,
      });
      expect(transportDispatches).toHaveLength(
        dispatchesBeforeMissingCredential,
      );
      expect(providerHttpsBoundary.calls).toHaveLength(
        httpsCallsBeforeMissingCredential,
      );
      const authenticationFailure = {
        code: "AUTH_FAILED",
        message: "Text provider authentication failed",
        retryable: false,
      } as const;
      expect(credentialEvents).toEqual(expect.arrayContaining([
        {
          event: expect.objectContaining({
            error: authenticationFailure,
            type: "pipeline.failed",
          }),
          kind: "pipeline",
        },
        {
          event: expect.objectContaining({
            attributes: expect.objectContaining({
              error: authenticationFailure,
            }),
            name: "pipeline.failed",
          }),
          kind: "trace",
        },
      ]));
      const serializedCredentialFailure = JSON.stringify({
        credentialEvents,
        missingCredential,
      });
      for (const forbidden of [
        credentialA,
        "sk-old-provider-secret",
        "raw credential cause",
        "raw upstream body",
        "/Users/private/provider.json",
        "https://upstream.example/private",
        providerOrigin,
        "/v1/chat/completions",
      ]) {
        expect(serializedCredentialFailure).not.toContain(forbidden);
      }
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
      const callsBeforeCapability = transportDispatches.length;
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
      expect(transportDispatches).toHaveLength(callsBeforeCapability);
      expect(
        await recovery.snapshotStore.loadForTask(taskMissingCapability),
      ).toBeUndefined();

      await recovery.taskStore.saveRun(taskRun(taskMissingSnapshot));
      const callsBeforeMissing = transportDispatches.length;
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
      expect(transportDispatches).toHaveLength(callsBeforeMissing);
      expect(host.currentSnapshotId()).toBe(snapshotB.snapshot_id);
    } finally {
      await original.execution.cancel(taskA);
      await pendingA;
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
  const requestFor = async (
    snapshotValue: ProviderConfigSnapshot,
  ): Promise<PipelineRequestV1> => {
    const textSelection = snapshotValue.defaults.text;
    if (textSelection === undefined) {
      throw new TypeError("Provider snapshot has no exact Text selection");
    }
    const input = await assembly.requests.create({
      mode: "fixed",
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: {
          model_id: "fixture",
          profile_id: "provider_profile_00000000000000000000000000",
          provider_id: "deterministic",
        },
      },
      template: templateBundleRefSchema.parse({
        digest: template.digest,
        id: template.id,
        version: template.version,
      }),
      text: "Provider filesystem fixture.",
      text_selection: textSelection,
      visual: { mode: "none" },
    });
    return pipelineRequestSchema.parse({
      input,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
  };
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
          runner.run(value as Parameters<PipelineRunner["run"]>[0]),
      };
    },
    providerTasks: {
      bindings: new WorkflowTaskBindingStore(),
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
    requestFor,
    snapshotStore,
    taskStore,
  };
}
