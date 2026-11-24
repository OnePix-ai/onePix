import { createHash } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DefaultTaskCoordinator,
  type ArtifactStore,
  type PipelineExecutionObserver,
  type PipelineExecutionOutcome,
  type TaskEventPublisherPort,
  type TaskStore,
} from "@onepix/application";
import {
  artifactRecordSchema,
  type ArtifactRecord,
  type PipelineRequestV1,
  type ProjectId,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import {
  FsProjectOutputIntentStore,
  MAX_ARTIFACT_BYTES,
  MAX_PUBLICATION_OBSERVATIONS,
  type OriginalPublicationObservation,
  type ProjectOutputIntentPreparation,
  type ProjectOutputIntentRecordV1,
  type ProjectOutputIntentStore,
  type ProjectRepository,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NativeFsGuardClientError,
  type NativeFsGuardArtifact,
  type NativeFsGuardOutcome,
  type NativeFsGuardPublishRequest,
} from "../src/native-fs-guard/client.js";
import {
  canonicalNativeManifestSha256,
  type NativeArtifactSpecification,
} from "../src/native-fs-guard/protocol.js";
import {
  createTaskOutputCompletion,
  ProjectOutputPublisher,
  type ProjectOutputPublisherDependencies,
  type ProjectOutputWarning,
} from "../src/utility/project-output-publisher.js";

const NOW = "2026-08-14T01:00:00.000Z";
const LATER = "2026-08-14T01:01:00.000Z";
const TASK_ID = `task_${"b".repeat(26)}` as TaskId;
const PROJECT_ID = `project_${"a".repeat(26)}` as ProjectId;
let PROJECT_ROOT = "/trusted/project-root";
const ROOT_IDENTITY = "nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef";
const ATTEMPT_ID = "attempt_0123456789abcdef0123456789abcdef";

type NativeClientPort = ProjectOutputPublisherDependencies["nativeClient"];

class MemoryIntentStore implements ProjectOutputIntentStore {
  events: string[] = [];
  failCommitted = false;
  record: ProjectOutputIntentRecordV1 | undefined;

  async load(): Promise<ProjectOutputIntentRecordV1 | undefined> {
    this.events.push("intent-load");
    return this.record;
  }

  async prepare(intent: ProjectOutputIntentPreparation): Promise<ProjectOutputIntentRecordV1> {
    this.events.push("intent-prepare");
    if (this.record !== undefined) throw new Error("intent exists");
    this.record = Object.freeze({
      ...intent,
      prepared_at: NOW,
      state: "prepared",
      updated_at: NOW,
    });
    return this.record;
  }

  async beginObservation(intent: ProjectOutputIntentPreparation): Promise<OriginalPublicationObservation> {
    this.events.push("intent-started");
    this.record = transition(this.record, intent, "retained");
    return Object.freeze({}) as OriginalPublicationObservation;
  }

  async markCommitted(
    intent: ProjectOutputIntentPreparation,
  ): Promise<ProjectOutputIntentRecordV1> {
    this.events.push("intent-committed");
    if (this.failCommitted) throw new Error("durable commit mark failed");
    this.record = Object.freeze({...intent, prepared_at: this.record!.prepared_at, updated_at:LATER, state:"committed"});
    return this.record;
  }

  async markReconciled(intent:ProjectOutputIntentPreparation):Promise<ProjectOutputIntentRecordV1>{
    this.events.push("intent-reconciled");
    if(!this.record || this.failCommitted)throw Error("original completion failed");
    for(const key of Object.keys(intent) as Array<keyof ProjectOutputIntentPreparation>)if(this.record[key]!==intent[key])throw Error("intent mismatch");
    this.record=Object.freeze({...this.record,state:"committed",updated_at:LATER});return this.record;
  }

  async markRetained(
    intent: ProjectOutputIntentPreparation,
  ): Promise<ProjectOutputIntentRecordV1> {
    this.events.push("intent-retained");
    this.record = transition(this.record, intent, "retained");
    return this.record;
  }
}

function transition(
  current: ProjectOutputIntentRecordV1 | undefined,
  intent: ProjectOutputIntentPreparation,
  state: "committed" | "retained",
): ProjectOutputIntentRecordV1 {
  if (current === undefined) throw new Error("missing intent");
  for (const key of Object.keys(intent) as Array<keyof ProjectOutputIntentPreparation>) {
    if (current[key] !== intent[key]) throw new Error("intent mismatch");
  }
  if (
    current.state !== "prepared" &&
    current.state !== state &&
    !(current.state === "committed" && state === "retained")
  ) {
    throw new Error("bad transition");
  }
  return Object.freeze({ ...current, state, updated_at: LATER });
}

function workspace(outputPolicy: "global" | "project" = "project"): TaskWorkspaceRecordV1 {
  return {
    created_at: NOW,
    display_title: "春季新品短片",
    output_policy: outputPolicy,
    ...(outputPolicy === "project" ? { project_id: PROJECT_ID } : {}),
    schema_version: 1,
    task_id: TASK_ID,
    updated_at: NOW,
  };
}

function project(revision = 7, rootPath = PROJECT_ROOT) {
  return Object.freeze({
    created_at: NOW,
    display_name: "春季新品",
    project_id: PROJECT_ID,
    revision,
    root_path: rootPath,
    root_identity: ROOT_IDENTITY,
    schema_version: 1 as const,
    updated_at: NOW,
  });
}

function artifact(path: string, value: string): { bytes: Uint8Array; record: ArtifactRecord } {
  const bytes = new TextEncoder().encode(value);
  return {
    bytes,
    record: artifactRecordSchema.parse({
      created_at: NOW,
      kind: "test",
      path,
      schema_version: 1,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
      task_id: TASK_ID,
    }),
  };
}

function manifest(records: readonly ArtifactRecord[]): string {
  const specifications = [...records]
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
    .map((record, index): NativeArtifactSpecification => ({
      byte_count: record.size,
      index,
      relative_path: record.path,
      sha256: record.sha256,
    }));
  return canonicalNativeManifestSha256(specifications);
}

function preparedIntent(
  records: readonly ArtifactRecord[],
  state: ProjectOutputIntentRecordV1["state"] = "prepared",
): ProjectOutputIntentRecordV1 {
  return Object.freeze({
    artifact_count: records.length,
    attempt_id: ATTEMPT_ID,
    expected_project_revision: 7,
    expected_root_identity: ROOT_IDENTITY,
    output_owner_task_id: TASK_ID,
    manifest_sha256: manifest(records),
    prepared_at: NOW,
    project_id: PROJECT_ID,
    protocol_version: "2.0",
    schema_version: 1,
    slot: 11,
    state,
    task_id: TASK_ID,
    total_bytes: records.reduce((total, record) => total + record.size, 0),
    updated_at: NOW,
  });
}

function artifactStore(
  entries: readonly ReturnType<typeof artifact>[],
  events: string[] = [],
): ArtifactStore & { readonly getCounts: Map<string, number> } {
  const getCounts = new Map<string, number>();
  return {
    getCounts,
    async get(_taskId, path) {
      events.push(`artifact-get:${path}`);
      getCounts.set(path, (getCounts.get(path) ?? 0) + 1);
      return entries.find(({ record }) => record.path === path)?.bytes;
    },
    async list() {
      events.push("artifact-list");
      return entries.map(({ record }) => record);
    },
    async put() {
      throw new Error("not used");
    },
  };
}

function repository(
  get: ProjectRepository["get"],
): ProjectRepository {
  return {
    async create() { throw new Error("not used"); },
    get,
    async list() { throw new Error("not used"); },
    async relocate() { throw new Error("not used"); },
    async remove() { throw new Error("not used"); },
    async rename() { throw new Error("not used"); },
  };
}

function nativeClient(
  publish: (
    request: NativeFsGuardPublishRequest,
    artifacts: readonly NativeFsGuardArtifact[],
    acknowledge: (outcome: NativeFsGuardOutcome) => Promise<void> | void,
  ) => Promise<NativeFsGuardOutcome>,
): NativeClientPort {
  return { publish };
}

function createPublisher(input: {
  readonly artifacts: ArtifactStore;
  readonly intents?: ProjectOutputIntentStore;
  readonly nativeClient: NativeClientPort;
  readonly projects?: ProjectRepository;
  readonly warnings?: ProjectOutputWarning[];
  readonly workspace?: TaskWorkspaceRecordV1;
  readonly outputOwner?: ProjectOutputPublisherDependencies["outputOwner"];
}): ProjectOutputPublisher {
  return new ProjectOutputPublisher({
    artifacts: input.artifacts,
    globalWorkspaceRoot: PROJECT_ROOT,
    globalRootIdentity: async()=>ROOT_IDENTITY,
    outputOwner: input.outputOwner ?? { resolve: async () => ({ output_owner_task_id: TASK_ID, workspace: input.workspace ?? workspace() }) },
    intents: input.intents ?? new MemoryIntentStore(),
    nativeClient: input.nativeClient,
    projects: input.projects ?? repository(async () => project()),
    warning: (warning) => input.warnings?.push(warning),
    workspaces: { load: async () => input.workspace ?? workspace() },
  });
}

async function committed(
  request: NativeFsGuardPublishRequest,
  acknowledge: (outcome: NativeFsGuardOutcome) => Promise<void> | void,
  status: "exact-publication-proof" | "committed" = "committed",
): Promise<NativeFsGuardOutcome> {
  const outcome = Object.freeze({
    attemptId: request.attemptId,
    manifestSha256: request.manifestSha256,
    status,
  });
  await acknowledge(outcome);
  return outcome;
}

describe("ProjectOutputPublisher", () => {
  let temporaryRoot = "";

  beforeEach(async () => {
    temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-publisher-intent-")));
    PROJECT_ROOT = temporaryRoot;

  });

  it("reconciles only the same retained intent and probes an already committed original", async () => {
    const artifacts = artifactStore([artifact("media/original.mp4", "original")]);
    const original = preparedIntent(await artifacts.list(TASK_ID), "retained");
    const intents = new MemoryIntentStore(), requests: string[] = [];
    const resolve = vi.fn(async () => { throw Error("ordinary owner cannot resolve the failed run"); });
    const resolveReconciliation = vi.fn(async (_taskId: TaskId) => ({ output_owner_task_id: TASK_ID, workspace: workspace() }));
    const publisher = createPublisher({ artifacts, intents, outputOwner: { resolve, resolveReconciliation }, nativeClient: nativeClient(async (request, _artifacts, ack) => {
      requests.push(request.operation);
      expect(request.attemptId).toBe(original.attempt_id);
      await request.afterLeaseAcquired?.();
      return committed(request, ack, request.operation === "probe" ? "exact-publication-proof" : "committed");
    }) });
    await expect(publisher.reconcileOriginal(original, async () => {})).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    intents.record = { ...original, attempt_id: "foreign" };
    await expect(publisher.reconcileOriginal(original, async () => {})).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(requests).toEqual([]);
    intents.record = original;
    await publisher.reconcileOriginal(original, async () => {});
    expect(intents.record?.state).toBe("committed");
    await publisher.reconcileOriginal(original, async () => {});
    expect(requests).toEqual(["reconcile", "probe"]);
    expect(resolve).not.toHaveBeenCalled();
    expect(resolveReconciliation.mock.calls).toEqual(Array.from({ length: 6 }, () => [TASK_ID]));
    expect(intents.events.filter(event => event === "intent-started")).toHaveLength(1);
    expect(intents.events).not.toContain("intent-prepare");
    expect(artifacts.getCounts.size).toBe(0);
  });

  it("requires a dedicated owner for retained original reconciliation", async () => {
    const artifacts = artifactStore([artifact("media/original.mp4", "original")]);
    const original = preparedIntent(await artifacts.list(TASK_ID), "retained");
    const intents = new MemoryIntentStore();
    intents.record = original;
    const dispatch = vi.fn(async () => { throw Error("unexpected native dispatch"); });
    const publisher = createPublisher({ artifacts, intents, nativeClient: nativeClient(dispatch) });
    await expect(publisher.reconcileOriginal(original, async () => {})).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(intents.events).toEqual([]);
  });

  afterEach(async () => {
    // Preserve original scoped fixtures for this unit.
  });

  it.each([false, true])("queues publications before native dispatch and releases the lane after failure=%s", async (failFirst) => {
    const firstEntered = Promise.withResolvers<void>(), releaseFirst = Promise.withResolvers<void>();
    const entries = [artifact("media/final.mp4", "original movie")];
    const secondTask = `task_${"c".repeat(26)}` as TaskId;
    const calls: TaskId[] = [];
    const records = new Map<string, MemoryIntentStore>();
    const forTask = (id: string) => { let store = records.get(id); if (!store) { store = new MemoryIntentStore(); records.set(id, store); } return store; };
    const intents: ProjectOutputIntentStore = {
      load: (id) => forTask(id).load(), prepare: (input) => forTask(input.task_id).prepare(input),
      beginObservation: (input) => forTask(input.task_id).beginObservation(input),
      markCommitted: (input) => forTask(input.task_id).markCommitted(input),
      markReconciled: (input) => forTask(input.task_id).markReconciled(input),
      markRetained: (input) => forTask(input.task_id).markRetained(input),
    };
    const target = new ProjectOutputPublisher({
      artifacts: { ...artifactStore(entries), list: async (id) => entries.map(({ record }) => ({ ...record, task_id: id })) },
      intents, globalWorkspaceRoot: PROJECT_ROOT, globalRootIdentity: async () => ROOT_IDENTITY,
      projects: repository(async () => project()),
      workspaces: { load: async (id) => ({ ...workspace("global"), task_id: id }) },
      outputOwner: { resolve: async (id) => ({ output_owner_task_id: id, workspace: { ...workspace("global"), task_id: id } }) },
      nativeClient: nativeClient(async (request, _artifacts, acknowledge) => {
        calls.push(request.taskId);
        if (calls.length === 1) { firstEntered.resolve(); await releaseFirst.promise; if (failFirst) throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED"); }
        return committed(request, acknowledge);
      }),
    });
    const first = target.complete(TASK_ID).then(() => "completed", () => "failed");
    await firstEntered.promise;
    const second = target.complete(secondTask);
    // The second caller must wait before preparing or dispatching against the shared native root.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeRelease = [...calls];
    releaseFirst.resolve();
    await expect(first).resolves.toBe(failFirst ? "failed" : "completed");
    await expect(second).resolves.toBeUndefined();
    expect(beforeRelease).toEqual([TASK_ID]);
    expect(calls).toEqual([TASK_ID, secondTask]);
    expect((await intents.load(secondTask))?.state).toBe("committed");
    expect((await intents.load(TASK_ID))?.state).toBe(failFirst ? "retained" : "committed");
  });

  it("rejects an authority revoked while queued before another native dispatch", async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let allowed = true, calls = 0, checks = 0;
    const target = createPublisher({ artifacts: artifactStore([artifact("manifest.json", "original")]),
      nativeClient: nativeClient(async (request, _artifacts, acknowledge) => {
        if (++calls === 1) { entered.resolve(); await release.promise; }
        return committed(request, acknowledge);
      }) });
    const first = target.complete(TASK_ID);
    await entered.promise;
    const queued = target.complete(TASK_ID, async () => { checks++; if (!allowed) throw Error("original_export_revoked"); }).then(() => "completed", () => "rejected");
    allowed = false;
    release.resolve();
    await first;
    await expect(queued).resolves.toBe("rejected");
    expect(calls).toBe(1);
    expect(checks).toBe(1);
  });

  it("revalidates the same caller authority again after acquiring the native lease", async () => {
    let allowed = true, checks = 0, reads = 0;
    const intents = new MemoryIntentStore();
    const target = createPublisher({ artifacts: artifactStore([artifact("manifest.json", "original")]), intents,
      nativeClient: nativeClient(async (request, artifacts, acknowledge) => {
        allowed = false;
        await request.afterLeaseAcquired?.();
        for (const artifact of artifacts) { await artifact.read(); reads++; }
        return committed(request, acknowledge);
      }) });
    await expect(target.complete(TASK_ID, async () => { checks++; if (!allowed) throw Error("original_export_revoked"); })).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(checks).toBe(2);
    expect(reads).toBe(0);
    expect(intents.record?.state).toBe("retained");
  });

  it("rejects cancellation during leased root checks before sending a manifest", async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let allowed = true, projectReads = 0, artifactReads = 0;
    const target = createPublisher({ artifacts: artifactStore([artifact("manifest.json", "original")]),
      projects: repository(async () => { if (++projectReads === 2) { entered.resolve(); await release.promise; } return project(); }),
      nativeClient: nativeClient(async (request, artifacts, acknowledge) => {
        await request.afterLeaseAcquired?.();
        for (const artifact of artifacts) { await artifact.read(); artifactReads++; }
        return committed(request, acknowledge);
      }) });
    const result = target.complete(TASK_ID, async () => { if (!allowed) throw Error("original_export_cancelled"); }).then(() => "completed", () => "rejected");
    await entered.promise;
    allowed = false;
    release.resolve();
    await expect(result).resolves.toBe("rejected");
    expect(artifactReads).toBe(0);
  });

  it("publishes configured global workspace instead of skipping kernel output", async () => {
    let observed: NativeFsGuardPublishRequest | undefined;
    const target = createPublisher({
      artifacts: artifactStore([artifact("manifest.json", JSON.stringify({ task_id: TASK_ID }))]),
      workspace: workspace("global"),
      nativeClient: nativeClient(async (request, _artifacts, acknowledge) => {
        observed = request;
        return committed(request, acknowledge);
      }),
    });
    await expect(target.complete(TASK_ID)).resolves.toBeUndefined();
    expect(observed).toMatchObject({ taskId: TASK_ID, outputOwnerTaskId: TASK_ID,
      projectId: "project_00000000000000000000000000", projectRoot: PROJECT_ROOT });
  });

  it("binds a stable owner without changing the kernel manifest's task identity", async () => {
    const ownerTaskId = `task_${"c".repeat(26)}` as TaskId;
    const entries = [artifact("manifest.json", JSON.stringify({ task_id: TASK_ID }))];
    const intents = new MemoryIntentStore();
    const target = createPublisher({ artifacts: artifactStore(entries), intents,
      outputOwner: { resolve: async () => ({ output_owner_task_id: ownerTaskId,
        workspace: { ...workspace(), task_id: ownerTaskId }, expected_root_identity: ROOT_IDENTITY, expected_root_revision: 7 }) },
      nativeClient: nativeClient(async (request, artifacts, acknowledge) => {
        expect(request).toMatchObject({ taskId: TASK_ID, outputOwnerTaskId: ownerTaskId, expectedRootIdentity: ROOT_IDENTITY });
        await request.afterLeaseAcquired?.();
        expect(JSON.parse(new TextDecoder().decode(await artifacts[0]!.read()))).toEqual({ task_id: TASK_ID });
        return committed(request, acknowledge);
      }) });
    await target.complete(TASK_ID);
    expect(intents.record).toMatchObject({ task_id: TASK_ID, output_owner_task_id: ownerTaskId, expected_root_identity: ROOT_IDENTITY });
  });

  it.each(["owner", "scope", "identity", "revision", "admission"] as const)("rejects changed %s evidence after the native lease", async (changed) => {
    let reads = 0;
    const entries = [artifact("manifest.json", JSON.stringify({ task_id: TASK_ID }))];
    const store = artifactStore(entries);
    const target = createPublisher({ artifacts: store,
      outputOwner: { resolve: async () => {
        reads += 1;
        if (reads > 1 && changed === "admission") throw new Error("original admission corrupt");
        return { output_owner_task_id: reads > 1 && changed === "owner" ? `task_${"c".repeat(26)}` : TASK_ID,
          workspace: reads > 1 && changed === "scope" ? workspace("global") : workspace(),
          expected_root_identity: reads > 1 && changed === "identity" ? "1:3" : ROOT_IDENTITY,
          expected_root_revision: reads > 1 && changed === "revision" ? 8 : 7 };
      } },
      nativeClient: nativeClient(async (request, _artifacts, acknowledge) => {
        await request.afterLeaseAcquired?.();
        return committed(request, acknowledge);
      }) });
    await expect(target.complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(store.getCounts.size).toBe(0);
  });

  it("prepares before launch, rechecks only after lease, and streams ordered artifacts once", async () => {
    const events: string[] = [];
    const entries = [artifact("video/final.mp4", "video"), artifact("captions/final.srt", "caption")];
    const artifacts = artifactStore(entries, events);
    const intents = new MemoryIntentStore();
    intents.events = events;
    let projectReads = 0;
    const projects = repository(async () => {
      projectReads += 1;
      events.push(projectReads === 1 ? "project-initial" : "project-after-lease");
      return project();
    });
    let observedRequest: NativeFsGuardPublishRequest | undefined;
    const native = nativeClient(async (request, nativeArtifacts, acknowledge) => {
      events.push("native-launch");
      observedRequest = request;
      expect(nativeArtifacts.map(({ index, relativePath }) => ({ index, relativePath }))).toEqual([
        { index: 0, relativePath: "captions/final.srt" },
        { index: 1, relativePath: "video/final.mp4" },
      ]);
      events.push("lease-acquired");
      await request.afterLeaseAcquired?.();
      for (const item of nativeArtifacts) await item.read();
      return committed(request, acknowledge);
    });

    await createPublisher({ artifacts, intents, nativeClient: native, projects }).complete(TASK_ID);

    expect(events).toEqual([
      "project-initial",
      "artifact-list",
      "intent-load",
      "intent-prepare",
      "intent-started",
      "native-launch",
      "lease-acquired",
      "project-after-lease",
      "artifact-get:captions/final.srt",
      "artifact-get:video/final.mp4",
      "intent-committed",
    ]);
    expect(observedRequest).toMatchObject({
      expectedRevision: 7,
      operation: "publish",
      projectId: PROJECT_ID,
      projectRoot: PROJECT_ROOT,
      taskId: TASK_ID,
    });
    expect(observedRequest?.attemptId).toMatch(/^[A-Za-z0-9_-]{1,255}$/u);
    expect(observedRequest?.slot).toBeGreaterThanOrEqual(0);
    expect(observedRequest?.slot).toBeLessThan(32);
    expect(intents.record).toMatchObject({
      artifact_count: 2,
      manifest_sha256: observedRequest?.manifestSha256,
      state: "committed",
      total_bytes: 12,
    });
    expect([...artifacts.getCounts.values()]).toEqual([1, 1]);
  });

  it.each(["prepared", "committed"] as const)(
    "uses the original %s intent for explicit durable recovery",
    async (state) => {
      const entries = [artifact("final.mp4", "video")];
      const artifacts = artifactStore(entries);
      const intents = new MemoryIntentStore();
      intents.record = preparedIntent(entries.map(({ record }) => record), state);
      let operation: NativeFsGuardPublishRequest["operation"] | undefined;
      const native = nativeClient(async (request, nativeArtifacts, acknowledge) => {
        operation = request.operation;
        expect(nativeArtifacts).toHaveLength(1);
        await request.afterLeaseAcquired?.();
        return committed(request, acknowledge, request.operation==="probe"?"exact-publication-proof":"committed");
      });

      await createPublisher({ artifacts, intents, nativeClient: native }).complete(TASK_ID);

      expect(operation).toBe("reconcile");
      expect(artifacts.getCounts.size).toBe(0);
      expect(intents.record).toMatchObject({ attempt_id: ATTEMPT_ID, state: "committed" });
    },
  );

  it.each([
    { code: "TARGET_EXISTS" as const, status: "failed" as const },
    { code: "TIMEOUT" as const, status: "retained" as const },
  ])("changes a committed recovery to durable retained on native $status", async (terminal) => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    intents.record = preparedIntent(entries.map(({ record }) => record), "committed");
    const native = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      expect(request.operation).toBe("reconcile");
      await acknowledge(terminal);
      return terminal;
    });

    await expect(createPublisher({
      artifacts: artifactStore(entries), intents, nativeClient: native,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record?.state).toBe("retained");
  });

  it.each(["protocol error", "missing terminal"])(
    "changes a committed recovery to durable retained after %s",
    async () => {
      const entries = [artifact("final.mp4", "video")];
      const intents = new MemoryIntentStore();
      intents.record = preparedIntent(entries.map(({ record }) => record), "committed");

      await expect(createPublisher({
        artifacts: artifactStore(entries),
        intents,
        nativeClient: nativeClient(async (request) => {
          expect(request.operation).toBe("reconcile");
          throw new NativeFsGuardClientError("NATIVE_FS_GUARD_FAILED");
        }),
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(intents.record?.state).toBe("retained");
    },
  );

  it("retains the original intent when explicit original recovery is unavailable", async () => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    intents.record = preparedIntent(entries.map(({ record }) => record), "retained");
    let launched = false;

    await expect(createPublisher({
      artifacts: artifactStore(entries),
      intents,
      nativeClient: nativeClient(async request => {
        expect(request.operation).toBe("reconcile");
        expect(request.attemptId).toBe(ATTEMPT_ID);
        launched = true;
        throw new Error("must not launch");
      }),
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(launched).toBe(true);
    expect(intents.record.state).toBe("retained");
  });

  it("marks prepared publication retained when the leased project binding changed", async () => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    let reads = 0;
    const projects = repository(async () => ++reads === 1 ? project() : project(8));
    const native = nativeClient(async (request) => {
      await expect(Promise.resolve(request.afterLeaseAcquired?.())).rejects.toBeDefined();
      throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED");
    });

    await expect(createPublisher({
      artifacts: artifactStore(entries),
      intents,
      nativeClient: native,
      projects,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record).toMatchObject({ state: "retained" });
    expect(intents.events.filter((event) => event === "intent-retained")).toHaveLength(1);
  });

  it.each([
    ["timeout", "NATIVE_FS_GUARD_RETAINED"],
    ["conflict", "NATIVE_FS_GUARD_RETAINED"],
    ["unsupported filesystem", "NATIVE_FS_GUARD_RETAINED"],
    ["malformed response", "NATIVE_FS_GUARD_RETAINED"],
    ["pre-slot failure", "NATIVE_FS_GUARD_FAILED"],
  ] as const)("retains prepared authority after %s without a native terminal", async (_label, code) => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();

    await expect(createPublisher({
      artifacts: artifactStore(entries),
      intents,
      nativeClient: nativeClient(async () => { throw new NativeFsGuardClientError(code); }),
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record?.state).toBe("retained");
  });

  it.each([
    { code: "TARGET_EXISTS" as const, status: "failed" as const },
    { code: "TIMEOUT" as const, status: "retained" as const },
  ])("durably retains a validated native $status terminal and fails completion", async (terminal) => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    const native = nativeClient(async (request, _artifacts, acknowledge) => {
      await request.afterLeaseAcquired?.();
      await acknowledge(terminal);
      return terminal;
    });

    await expect(createPublisher({
      artifacts: artifactStore(entries), intents, nativeClient: native,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record?.state).toBe("retained");
    expect(intents.events.filter((event) => event === "intent-retained")).toHaveLength(1);
  });

  it("keeps reserved retained recovery authority when success acknowledgment fails, then explicitly reconciles on restart", async () => {
    const entries = [artifact("final.mp4", "video")];
    const artifacts = artifactStore(entries);
    const intents = new MemoryIntentStore();
    intents.failCommitted = true;
    let launches = 0;
    const firstNative = nativeClient(async (request, nativeArtifacts, acknowledge) => {
      launches += 1;
      await request.afterLeaseAcquired?.();
      for (const item of nativeArtifacts) await item.read();
      try {
        await committed(request, acknowledge);
      } catch {
        throw new NativeFsGuardClientError("NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED");
      }
      throw new Error("unreachable");
    });

    await expect(createPublisher({
      artifacts, intents, nativeClient: firstNative,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(intents.record?.state).toBe("retained");
    expect(intents.events.filter((event) => event === "intent-retained")).toHaveLength(0);

    intents.failCommitted = false;
    const restartedNative = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      launches += 1;
      expect(request.operation).toBe("reconcile");
      return committed(request, acknowledge, request.operation==="probe"?"exact-publication-proof":"committed");
    });
    await createPublisher({ artifacts, intents, nativeClient: restartedNative }).complete(TASK_ID);

    expect(launches).toBe(2);
    expect(intents.record?.state).toBe("committed");
    expect([...artifacts.getCounts.values()]).toEqual([1]);
  });

  it("rejects a success returned without completing the durable acknowledgment fence", async () => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    const native = nativeClient(async (request) => ({
      attemptId: request.attemptId,
      manifestSha256: request.manifestSha256,
      status: "committed",
    }));

    await expect(createPublisher({
      artifacts: artifactStore(entries), intents, nativeClient: native,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record?.state).toBe("retained");
  });

  it("makes each native artifact read capability single-use and retains on a second read", async () => {
    const entries = [artifact("final.mp4", "video")];
    const artifacts = artifactStore(entries);
    const intents = new MemoryIntentStore();
    const native = nativeClient(async (request, nativeArtifacts) => {
      await request.afterLeaseAcquired?.();
      await nativeArtifacts[0]!.read();
      await expect(nativeArtifacts[0]!.read()).rejects.toBeDefined();
      throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED");
    });

    await expect(createPublisher({ artifacts, intents, nativeClient: native }).complete(TASK_ID))
      .rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(artifacts.getCounts.get("final.mp4")).toBe(1);
    expect(intents.record?.state).toBe("retained");
  });

  it.each([
    ["too many artifacts", Array.from({ length: 16_385 }, (_value, index) =>
      artifact(`artifact-${String(index).padStart(5, "0")}.bin`, "x").record)],
    ["aggregate byte overflow", [artifactRecordSchema.parse({
      created_at: NOW,
      kind: "test",
      path: "oversized.bin",
      schema_version: 1,
      sha256: "d".repeat(64),
      size: MAX_ARTIFACT_BYTES + 1,
      task_id: TASK_ID,
    })]],
  ] as const)("rejects %s before prepare or byte reads", async (_label, records) => {
    const intents = new MemoryIntentStore();
    let launched = false;
    const artifacts: ArtifactStore = {
      async get() { throw new Error("must not read"); },
      async list() { return records; },
      async put() { throw new Error("not used"); },
    };

    await expect(createPublisher({
      artifacts,
      intents,
      nativeClient: nativeClient(async () => {
        launched = true;
        throw new Error("must not launch");
      }),
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record).toBeUndefined();
    expect(launched).toBe(false);
  });

  it("rejects mutated artifact bytes during the single streaming read", async () => {
    const entry = artifact("final.mp4", "video");
    const intents = new MemoryIntentStore();
    const artifacts: ArtifactStore = {
      async get() { return new TextEncoder().encode("evil!"); },
      async list() { return [entry.record]; },
      async put() { throw new Error("not used"); },
    };
    const native = nativeClient(async (request, nativeArtifacts) => {
      await request.afterLeaseAcquired?.();
      await nativeArtifacts[0]!.read();
      throw new Error("unreachable");
    });

    await expect(createPublisher({ artifacts, intents, nativeClient: native }).complete(TASK_ID))
      .rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    expect(intents.record?.state).toBe("retained");
  });

  it("rejects a corrupt durable intent without launching and sanitizes its warning", async () => {
    const entries = [artifact("final.mp4", "video")];
    const warnings: ProjectOutputWarning[] = [];
    let launched = false;
    const intents: ProjectOutputIntentStore = {
      async load() { throw new Error("/private/project/secret-intent.json"); },
      async beginObservation() { throw new Error("not used"); },
      async markCommitted() { throw new Error("not used"); },
      async markReconciled() { throw new Error("not used"); },
      async markRetained() { throw new Error("not used"); },
      async prepare() { throw new Error("not used"); },
    };

    await expect(createPublisher({
      artifacts: artifactStore(entries),
      intents,
      nativeClient: nativeClient(async () => {
        launched = true;
        throw new Error("must not launch");
      }),
      warnings,
    }).complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
      message: "Project output publication failed",
    });

    expect(launched).toBe(false);
    expect(warnings).toEqual([{ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: TASK_ID }]);
    expect(JSON.stringify(warnings)).not.toContain("/private/project");
  });

  it("commits a first publication through the strict filesystem intent binding", async () => {
    const entries = [artifact("final.mp4", "video")];
    const store = new FsProjectOutputIntentStore(
      temporaryRoot,
      { now: () => new Date(NOW) },
    );
    const native = nativeClient(async (request, nativeArtifacts, acknowledge) => {
      await request.afterLeaseAcquired?.();
      for (const item of nativeArtifacts) await item.read();
      return committed(request, acknowledge);
    });

    await createPublisher({
      artifacts: artifactStore(entries), intents: store, nativeClient: native,
    }).complete(TASK_ID);

    await expect(store.load(TASK_ID)).resolves.toMatchObject({ state: "committed" });
  });

  it("uses a durable filesystem intent for acknowledgment-failure restart recovery", async () => {
    const entries = [artifact("final.mp4", "video")];
    const store = new FsProjectOutputIntentStore(
      temporaryRoot,
      { now: () => new Date(NOW) },
    );
    let first = true;
    const failingStore: ProjectOutputIntentStore = {
      load: store.load.bind(store),
      beginObservation: store.beginObservation.bind(store),
      markCommitted: async (intent, observation) => {
        if (first) {
          first = false;
          throw new Error("injected durable mark failure");
        }
        return store.markCommitted(intent, observation);
      },
      markRetained: store.markRetained.bind(store),
      markReconciled:store.markReconciled.bind(store),
      prepare: store.prepare.bind(store),
    };
    const publishNative = nativeClient(async (request, nativeArtifacts, acknowledge) => {
      for (const item of nativeArtifacts) await item.read();
      try {
        return await committed(request, acknowledge);
      } catch {
        throw new NativeFsGuardClientError("NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED");
      }
    });

    await expect(createPublisher({
      artifacts: artifactStore(entries), intents: failingStore, nativeClient: publishNative,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
    await expect(store.load(TASK_ID)).resolves.toMatchObject({ state: "retained" });

    const restarted = new FsProjectOutputIntentStore(
      temporaryRoot,
      { now: () => new Date(LATER) },
    );
    const probeNative = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      expect(request.operation).toBe("reconcile");
      return committed(request, acknowledge, request.operation==="probe"?"exact-publication-proof":"committed");
    });
    await createPublisher({
      artifacts: artifactStore(entries), intents: restarted, nativeClient: probeNative,
    }).complete(TASK_ID);

    await expect(restarted.load(TASK_ID)).resolves.toMatchObject({ state: "committed" });
  });

  it("real journal preserves later publisher failure after reconciliation and recovers the same attempt", async () => {
    const entries=[artifact("final.mp4","video")],store=new FsProjectOutputIntentStore(temporaryRoot,{now:()=>new Date(NOW)});
    const binding=preparedIntent(entries.map(({record})=>record),"prepared");
    const {prepared_at:_,updated_at:__,state:___,...original}=binding;
    await store.prepare(original);await store.markRetained(original);await store.markReconciled(original);
    let dispatched=0;
    const fail=nativeClient(async request=>{dispatched++;expect(request.operation).toBe("reconcile");expect(request.attemptId).toBe(original.attempt_id);throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED");});
    await expect(createPublisher({artifacts:artifactStore(entries),intents:store,nativeClient:fail}).complete(TASK_ID)).rejects.toMatchObject({code:"PROJECT_OUTPUT_FAILED"});
    expect(dispatched).toBe(1);expect((await store.load(TASK_ID))?.state).toBe("retained");
    const recover=nativeClient(async(request,_artifacts,ack)=>{expect(request.operation).toBe("reconcile");expect(request.attemptId).toBe(original.attempt_id);return committed(request,ack);});
    await createPublisher({artifacts:artifactStore(entries),intents:store,nativeClient:recover}).complete(TASK_ID);
    expect((await store.load(TASK_ID))?.state).toBe("committed");
  });

  it("refuses a new native dispatch when the exact bounded original journal is exhausted", async () => {
    const entries=[artifact("final.mp4","video")],store=new FsProjectOutputIntentStore(temporaryRoot,{now:()=>new Date(NOW)});
    const {prepared_at:_,updated_at:__,state:___,...binding}=preparedIntent(entries.map(({record})=>record),"prepared");
    await store.prepare(binding);
    for(let index=0;index<MAX_PUBLICATION_OBSERVATIONS/2;index++){const observation=await store.beginObservation(binding);await store.markReconciled(binding,observation);}
    expect((await store.load(TASK_ID))?.state).toBe("committed");let dispatched=0;
    await expect(createPublisher({artifacts:artifactStore(entries),intents:store,nativeClient:nativeClient(async()=>{dispatched++;throw Error("unreserved execution");})}).complete(TASK_ID)).rejects.toMatchObject({code:"PROJECT_OUTPUT_FAILED"});
    expect(dispatched).toBe(0);expect((await store.load(TASK_ID))?.state).toBe("committed");
  },120000);

  it.each([["standard", "failed"], ["audio-transcription", "completed"]] as const)("projects one %s terminal with status %s", async (pipelineId, expected) => {
    const entries = pipelineId === "standard" ? [artifact("final.mp4", "video")] : [];
    const audio = { schema_version: 1, task_id: TASK_ID, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) };
    const selection = { profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "fixture", model_id: "fixture" };
    const output = pipelineId === "audio-transcription" ? {
      schema_version: 1, task_id: TASK_ID, pipeline: { id: pipelineId, version: "1.0.0" }, audio, selection, transcript: "The original transcript.",
    } : null;
    const publish = vi.fn(async () => { throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED"); });
    const projectOutput = createPublisher({
      artifacts: artifactStore(entries),
      nativeClient: nativeClient(publish),
    });
    const saved: TaskRunV1[] = [];
    const published: TaskEventRecordV1[] = [];
    const taskStore: TaskStore = {
      async listInterrupted() { return []; },
      async loadMetadata() { return undefined; },
      async loadRun() { return saved.at(-1); },
      async loadStoryboard() { return undefined; },
      async markUnfinishedInterrupted() { return []; },
      async saveConfigSnapshot() { throw new Error("not used"); },
      async saveMetadata() { throw new Error("not used"); },
      async saveRun(run) { saved.push(run); },
      async saveStoryboard() { throw new Error("not used"); },
    };
    let journalSequence = 0;
    const publisher: TaskEventPublisherPort = {
      async publish(record) { published.push(record); },
    };
    const execution = {
      async cancel() {}, async interrupt() { throw Error("Unexpected targeted interruption"); },
      async resume(): Promise<PipelineExecutionOutcome> { throw new Error("not used"); },
      async start(
        _taskId: TaskId,
        _request: PipelineRequestV1,
        _providerScope: "agent-interactive" | "direct",
        observer: PipelineExecutionObserver,
      ) {
        const payload: TaskEventPayloadV1 = {
          event: {
            output,
            schema_version: 1,
            sequence: 0,
            timestamp: NOW,
            type: "pipeline.completed",
          },
          kind: "pipeline",
        };
        await observer.onEvent(payload);
        return { output, status: "completed" as const };
      },
    };
    const coordinator = new DefaultTaskCoordinator({
      clock: { now: () => new Date(NOW) },
      completion: createTaskOutputCompletion({
        loadRun: taskStore.loadRun,
        currentSignal: () => undefined,
        verifyTask: async () => {},
        isStagePreview: async () => false,
        publisher: projectOutput,
      }),
      eventJournal: {
        async append(taskId, payload) {
          return {
            ...payload,
            journal_sequence: journalSequence++,
            schema_version: 1,
            task_id: taskId,
          } as TaskEventRecordV1;
        },
        async read() { return published; },
      },
      execution,
      publisher,
      taskStore,
    });
    const request = {
      input: output ? { schema_version: 1, audio, selection, language_hints: [] } : { prompt: "test" },
      pipeline_id: pipelineId,
      pipeline_version: "1.0.0",
      schema_version: 1,
    } as PipelineRequestV1;

    await coordinator.start(TASK_ID, request);

    expect(saved.map(({ status }) => status)).toEqual(["running", expected]);
    expect(saved.map(({ origin }) => origin)).toEqual([{ kind: "standalone" }, { kind: "standalone" }]);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ event: { type: `pipeline.${expected}` } });
    if (output) expect(published[0]).toMatchObject({ event: { output } });
    expect(publish).toHaveBeenCalledTimes(pipelineId === "standard" ? 1 : 0);
  });
});
