import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  pipelineRequestSchema,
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
import {
  FsArtifactStore,
  FsTaskStore,
} from "@onepix/persistence";
import {
  createProviderConfigSnapshot,
  createProviderFailure,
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
import { createStandardRealMediaOwnerFixture, retainStandardOriginalExpectation, standardMediaCaseDeadlineMs } from "../support/standard-real-media-owner-fixture.js";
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
  const firstRequestStarted = new Promise<void>(resolve => { firstRequestStartedResolve = resolve; });
  const calls: Array<{ readonly authorization: string | undefined; readonly model_id: string; readonly url: string }> = [];
  const abortedCalls: number[] = [];
  let blockFirstRequest = true;
  let armed: (() => void) | undefined;
  return {
    calls, abortedCalls, firstRequestStarted,
    armNext() {
      if (armed) throw Error("Controlled cancellation request already armed");
      return new Promise<void>(resolve => { armed = resolve; });
    },
    async request(url: string | URL, options: {
      readonly body?: Uint8Array; readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal;
    }) {
      const body = JSON.parse(new TextDecoder().decode(options.body)) as { readonly model: string };
      const ordinal = calls.length;
      calls.push({ authorization: options.headers?.authorization, model_id: body.model, url: String(url) });
      const started = blockFirstRequest ? firstRequestStartedResolve : armed;
      if (started) {
        blockFirstRequest = false; armed = undefined;
        const signal = options.signal;
        if (!signal) throw Error("Controlled transport must retain its original signal");
        await new Promise<never>((_resolve, reject) => {
          const abort = () => {
            signal.removeEventListener("abort", abort); abortedCalls.push(ordinal);
            reject(new Error("HTTPS fixture aborted"));
          };
          signal.addEventListener("abort", abort, { once: true }); started();
          if (signal.aborted) abort();
        });
      }
      const responseBody = JSON.stringify({
        choices: [{ finish_reason: "stop", index: 0, message: {
          content: JSON.stringify({ narrations: [`Narration from ${body.model}.`] }), role: "assistant",
        } }], model: body.model,
      });
      return { body: (async function* () { yield new TextEncoder().encode(responseBody); })(), headers: {}, statusCode: 200 };
    },
  };
})();

const repositoryRoot = new URL("../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const roots: string[] = [];
const require = createRequire(import.meta.url);
const http = require("node:http") as typeof import("node:http");
const https = require("node:https") as typeof import("node:https");
const net = require("node:net") as typeof import("node:net");
const tls = require("node:tls") as typeof import("node:tls");
const externalIoAttempts: string[] = [];
const networkSpies: Array<{ mockRestore(): void }> = [];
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
const taskCancelled = "task_00000000000000000000000016" as TaskId;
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
        // Held fixture requests must wait for explicit interruption or cancellation.
        total_timeout_ms: standardMediaCaseDeadlineMs,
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
    schema_version: 6,
  });
}

const snapshotWithoutCapability = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 103,
  agent_defaults: {},
  schema_version: 6,
});

function trace(snapshotValue: ProviderConfigSnapshot) {
  return {
    provider_snapshot_id: snapshotValue.snapshot_id,
    provider_snapshot_sha256: snapshotValue.snapshot_id.slice(
      "provider_snapshot_".length,
    ),
  };
}

describe("Standard Provider filesystem integration", () => {
  let runtime: VerifiedFfmpegRuntime;
  let preserveFailureRoots = false;
  const ownedFixtures: Array<Awaited<ReturnType<typeof createHarness>>> = [];

  beforeAll(async () => {
    const deny = (boundary: string) => () => { externalIoAttempts.push(boundary); throw new TypeError(`External I/O is denied: ${boundary}`); };
    vi.stubGlobal("fetch", deny("fetch"));
    networkSpies.push(
      vi.spyOn(http, "request").mockImplementation(deny("http.request") as typeof http.request),
      vi.spyOn(http, "get").mockImplementation(deny("http.get") as typeof http.get),
      vi.spyOn(https, "request").mockImplementation(deny("https.request") as typeof https.request),
      vi.spyOn(https, "get").mockImplementation(deny("https.get") as typeof https.get),
      vi.spyOn(net, "connect").mockImplementation(deny("net.connect") as typeof net.connect),
      vi.spyOn(net, "createConnection").mockImplementation(deny("net.createConnection") as typeof net.createConnection),
      vi.spyOn(tls, "connect").mockImplementation(deny("tls.connect") as typeof tls.connect),
    );
    runtime = await new FfmpegRuntimeResolver().resolve({
      isPackaged: false,
      repositoryRoot,
    });
  });

  afterEach(({ task }) => {
    if (task.result?.state === "fail") {
      preserveFailureRoots = true;
      // The lifecycle case has already joined in finally; this also covers later assertions.
      for (const fixture of ownedFixtures) fixture.noteCaseFailure();
    }
  });

  afterAll(async () => {
    try {
      if (!preserveFailureRoots && !ownedFixtures.some(fixture => fixture.retainFailureRoot)) {
        await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })));
      }
    } finally {
      vi.unstubAllGlobals(); for (const spy of networkSpies.splice(0)) spy.mockRestore();
    }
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
    roots.push(root);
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
      readonly method: "DELETE" | "GET" | "POST" | "PUT";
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
    const original = await createHarness(root, host, runtime);
    ownedFixtures.push(original);
    let recovery: Awaited<ReturnType<typeof createHarness>> | undefined;
    const observer = (events: TaskEventPayloadV1[]) => ({
      onEvent: async (event: TaskEventPayloadV1) => {
        events.push(event);
      },
    });
    const eventsA: TaskEventPayloadV1[] = [];
    const eventsB: TaskEventPayloadV1[] = [];
    const eventsResume: TaskEventPayloadV1[] = [];
    let pendingA: ReturnType<typeof original.execution.start> | undefined;
    let pendingCancel: ReturnType<typeof original.execution.start> | undefined;

    try {
      // Immutable caller oracle survives the fixture close and is never read from recovery state.
      const originalA = retainStandardOriginalExpectation(await original.requestFor(snapshotA), snapshotA);
      const requestA = originalA.request;
      await host.applyStartupSnapshot(snapshotA);
      pendingA = original.execution.start(
        taskA,
        requestA,
        observer(eventsA),
        snapshotA,
      );
      await Promise.race([providerHttpsBoundary.firstRequestStarted, pendingA.then(() => { throw Error("Original A ended before its controlled transport boundary"); })]);
      expect(credentialResolver.calls.map(({ reference }) => reference))
        .toEqual([credentialA]);
      const persistedA = await original.snapshotStore.loadForTask(taskA);
      const checkpointA = await original.checkpointStore.load(taskA);
      const runningA = await original.taskStore.loadRun(taskA), workspaceA = await original.workspaces.load(taskA);
      expect(runningA).toMatchObject({ status: "running", origin: { kind: "standalone" }, provider_invocation_scope: "direct" });
      expect(workspaceA).toMatchObject({ task_id: taskA, output_policy: "global" });
      expect(persistedA?.snapshot_id).toBe(snapshotA.snapshot_id);
      expect(checkpointA?.context.provider_snapshot).toEqual(trace(snapshotA));

      await host.applyStartupSnapshot(snapshotB);
      const outcomeB = await original.execution.start(
        taskB,
        await original.requestFor(snapshotB),
        observer(eventsB),
        snapshotB,
      );
      expect(outcomeB.status).toBe("completed");
      if (outcomeB.status !== "completed") throw Error("Expected B publication");
      await original.assertPublication(taskB, outcomeB.output);
      expect(await original.taskStore.loadMetadata(taskB)).toMatchObject({
        config: trace(snapshotB),
      });
      expect(await original.snapshotStore.loadForTask(taskB)).toBeUndefined();
      expect(credentialResolver.calls.map(({ reference }) => reference))
        .toEqual([credentialA, credentialB]);
      expect(providerHttpsBoundary.calls.map(({ model_id }) => model_id))
        .toEqual(["fixture-text-a", "fixture-text-b"]);
      expect(transportDispatches).toHaveLength(2);

      if (!checkpointA || !persistedA) throw Error("Original A recovery evidence unavailable");
      await original.execution.interrupt(taskA);
      expect((await pendingA).status).toBe("interrupted");
      const interruptedA = await original.taskStore.loadRun(taskA);
      expect(interruptedA).toEqual(runningA);
      expect(await original.workspaces.load(taskA)).toEqual(workspaceA);
      expect(await original.snapshotStore.loadForTask(taskA)).toEqual(persistedA);
      expect(await original.checkpointStore.load(taskA)).toEqual(checkpointA);
      expect(eventsA.some(payload => payload.kind === "pipeline" && payload.event.type === "pipeline.cancelled")).toBe(false);
      await original.close();
      recovery = await createHarness(root, host, runtime);
      ownedFixtures.push(recovery);
      expect(recovery.layout.tasksRoot).toBe(original.layout.tasksRoot);
      expect(await recovery.taskStore.loadRun(taskA)).toEqual(interruptedA);
      expect(await recovery.workspaces.load(taskA)).toEqual(workspaceA);
      expect(await recovery.snapshotStore.loadForTask(taskA)).toEqual(persistedA);
      expect(await recovery.checkpointStore.load(taskA)).toEqual(checkpointA);

      const resumedA = await recovery.execution.resume(
        taskA,
        observer(eventsResume),
        originalA,
      );
      expect(resumedA.status).toBe("completed");
      if (resumedA.status !== "completed") throw Error("Expected original A resumed publication");
      const publishedA = await recovery.assertPublication(taskA, resumedA.output);
      expect(publishedA.owner.run.created_at).toBe(runningA?.created_at);
      expect(publishedA.owner.workspace).toEqual(workspaceA);
      expect(publishedA.owner.snapshots.provider).toEqual({ id: snapshotA.snapshot_id, digest: snapshotA.snapshot_id.slice("provider_snapshot_".length) });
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

      const cancelStarted = providerHttpsBoundary.armNext();
      pendingCancel = recovery.execution.start(taskCancelled, await recovery.requestFor(snapshotB), observer([]), snapshotB);
      await Promise.race([cancelStarted, pendingCancel.then(() => { throw Error("Original cancel task ended before its controlled transport boundary"); })]);
      await recovery.execution.cancel(taskCancelled);
      expect((await pendingCancel).status).toBe("cancelled");
      expect((await recovery.taskStore.loadRun(taskCancelled))?.status).toBe("cancelled");
      expect(await recovery.snapshotStore.loadForTask(taskCancelled)).toBeUndefined();
      expect(await recovery.artifactStore.list(taskCancelled)).toEqual([]);
      expect(recovery.renderRequests.filter(request => request.task_id === taskCancelled)).toEqual([]);
      expect(providerHttpsBoundary.calls.map(({ model_id }) => model_id)).toEqual(["fixture-text-a", "fixture-text-b", "fixture-text-a", "fixture-text-b"]);
      expect(providerHttpsBoundary.abortedCalls).toEqual([0, 3]);
      expect(transportDispatches).toHaveLength(4);
      expect(host.currentSnapshotId()).toBe(snapshotB.snapshot_id);

      await recovery.seedRecoveryFault(taskMissingCredential, checkpointA, snapshotA, originalA);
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

      await recovery.seedRecoveryFault(taskMissingCapability, checkpointA, snapshotWithoutCapability, { request: requestA, snapshot: snapshotWithoutCapability });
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

      await recovery.seedRecoveryFault(taskMissingSnapshot, checkpointA, undefined, originalA);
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
      expect(externalIoAttempts).toEqual([]);
    } finally {
      try {
        await (recovery ?? original).close();
        await Promise.allSettled([...(pendingA ? [pendingA] : []), ...(pendingCancel ? [pendingCancel] : [])]);
      } catch (error) {
        // Keep the owned root if any original close failed; never remove below unjoined work.
        roots.splice(roots.indexOf(root), 1); throw error;
      } finally {
        host.dispose();
      }
    }
  // Two complete publications, interruption/cancellation, and three denied resumes.
  // Preserve the 120s per-operation deadlines; the enclosing scenario needs its full budget.
  }, 5 * standardMediaCaseDeadlineMs);
});

async function createHarness(root: string, host: UtilityProviderHost, runtime: VerifiedFfmpegRuntime) {
  const owned = await createStandardRealMediaOwnerFixture({
    home: root, repositoryRoot, resourcesRoot, clock: pipelineClock, runtime, provider: host,
    fixtureVideoBytes: new Uint8Array(await readFile(join(fixtureRoot, "square-input.mp4"))),
  });
  const template = (await new ImmutableTemplateCatalog(resourcesRoot).list()).find(
    ({ id }) => id === "onepix.1080x1920.static-default",
  );
  if (!template) { await owned.close(); throw Error("Static template is unavailable"); }
  const requestFor = async (snapshotValue: ProviderConfigSnapshot): Promise<PipelineRequestV1> => {
    const textSelection = snapshotValue.defaults.text;
    if (!textSelection) throw new TypeError("Provider snapshot has no exact Text selection");
    const input = await owned.assembly.requests.create({
      mode: "fixed", schema_version: 2,
      authoring: { schema_version: 1, narration: true, visual_kind: "graphic",
        output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 } },
      speech: { mode: "direct", selection: {
        model_id: "fixture", profile_id: "provider_profile_00000000000000000000000000", provider_id: "deterministic",
      } },
      template: templateBundleRefSchema.parse({ digest: template.digest, id: template.id, version: template.version }),
      text: "Provider filesystem fixture.", text_selection: textSelection, visual: { mode: "none" },
    });
    return pipelineRequestSchema.parse({ input, pipeline_id: "standard", pipeline_version: "1.0.0", schema_version: 1 });
  };
  return { ...owned, get retainFailureRoot() { return owned.retainFailureRoot; }, requestFor };
}
