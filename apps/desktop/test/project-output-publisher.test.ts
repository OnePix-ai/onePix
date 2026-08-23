import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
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
  type ProjectOutputIntentPreparation,
  type ProjectOutputIntentRecordV1,
  type ProjectOutputIntentStore,
  type ProjectRepository,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
  ProjectOutputPublisher,
  type ProjectOutputPublisherDependencies,
  type ProjectOutputWarning,
} from "../src/utility/project-output-publisher.js";

const NOW = "2026-08-14T01:00:00.000Z";
const LATER = "2026-08-14T01:01:00.000Z";
const TASK_ID = `task_${"b".repeat(26)}` as TaskId;
const PROJECT_ID = `project_${"a".repeat(26)}` as ProjectId;
const PROJECT_ROOT = "/trusted/project-root";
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

  async markCommitted(
    intent: ProjectOutputIntentPreparation,
  ): Promise<ProjectOutputIntentRecordV1> {
    this.events.push("intent-committed");
    if (this.failCommitted) throw new Error("durable commit mark failed");
    this.record = transition(this.record, intent, "committed");
    return this.record;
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
    manifest_sha256: manifest(records),
    prepared_at: NOW,
    project_id: PROJECT_ID,
    protocol_version: "1.1",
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
}): ProjectOutputPublisher {
  return new ProjectOutputPublisher({
    artifacts: input.artifacts,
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
  status: "already-committed-exact" | "committed" = "committed",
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
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  it("returns global output before touching native, project, artifact, or intent dependencies", async () => {
    const untouched = () => { throw new Error("global path touched project publication"); };
    const target = new ProjectOutputPublisher({
      get artifacts() { return { get: untouched, list: untouched, put: untouched } as never; },
      get intents() { untouched(); return undefined as never; },
      get nativeClient() { untouched(); return undefined as never; },
      get projects() { untouched(); return undefined as never; },
      workspaces: { load: async () => workspace("global") },
    });

    await expect(target.complete(TASK_ID)).resolves.toBeUndefined();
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
    "probes an exact durable %s intent without reading artifact bytes",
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
        return committed(request, acknowledge, "already-committed-exact");
      });

      await createPublisher({ artifacts, intents, nativeClient: native }).complete(TASK_ID);

      expect(operation).toBe("probe");
      expect(artifacts.getCounts.size).toBe(0);
      expect(intents.record).toMatchObject({ attempt_id: ATTEMPT_ID, state: "committed" });
    },
  );

  it.each([
    { code: "TARGET_EXISTS" as const, status: "failed" as const },
    { code: "TIMEOUT" as const, status: "retained" as const },
  ])("changes a committed probe to durable retained on native $status", async (terminal) => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    intents.record = preparedIntent(entries.map(({ record }) => record), "committed");
    const native = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      expect(request.operation).toBe("probe");
      await acknowledge(terminal);
      return terminal;
    });

    await expect(createPublisher({
      artifacts: artifactStore(entries), intents, nativeClient: native,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(intents.record?.state).toBe("retained");
  });

  it.each(["protocol error", "missing terminal"])(
    "changes a committed probe to durable retained after %s",
    async () => {
      const entries = [artifact("final.mp4", "video")];
      const intents = new MemoryIntentStore();
      intents.record = preparedIntent(entries.map(({ record }) => record), "committed");

      await expect(createPublisher({
        artifacts: artifactStore(entries),
        intents,
        nativeClient: nativeClient(async (request) => {
          expect(request.operation).toBe("probe");
          throw new NativeFsGuardClientError("NATIVE_FS_GUARD_FAILED");
        }),
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(intents.record?.state).toBe("retained");
    },
  );

  it("fails closed without native work for a retained intent", async () => {
    const entries = [artifact("final.mp4", "video")];
    const intents = new MemoryIntentStore();
    intents.record = preparedIntent(entries.map(({ record }) => record), "retained");
    let launched = false;

    await expect(createPublisher({
      artifacts: artifactStore(entries),
      intents,
      nativeClient: nativeClient(async () => {
        launched = true;
        throw new Error("must not launch");
      }),
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(launched).toBe(false);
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

  it("keeps prepared recovery authority when success acknowledgment fails, then probes on restart", async () => {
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
    expect(intents.record?.state).toBe("prepared");
    expect(intents.events.filter((event) => event === "intent-retained")).toHaveLength(0);

    intents.failCommitted = false;
    const restartedNative = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      launches += 1;
      expect(request.operation).toBe("probe");
      return committed(request, acknowledge, "already-committed-exact");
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
      async markCommitted() { throw new Error("not used"); },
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
      markCommitted: async (intent) => {
        if (first) {
          first = false;
          throw new Error("injected durable mark failure");
        }
        return store.markCommitted(intent);
      },
      markRetained: store.markRetained.bind(store),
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
    await expect(store.load(TASK_ID)).resolves.toMatchObject({ state: "prepared" });

    const restarted = new FsProjectOutputIntentStore(
      temporaryRoot,
      { now: () => new Date(LATER) },
    );
    const probeNative = nativeClient(async (request, _nativeArtifacts, acknowledge) => {
      expect(request.operation).toBe("probe");
      return committed(request, acknowledge, "already-committed-exact");
    });
    await createPublisher({
      artifacts: artifactStore(entries), intents: restarted, nativeClient: probeNative,
    }).complete(TASK_ID);

    await expect(restarted.load(TASK_ID)).resolves.toMatchObject({ state: "committed" });
  });

  it("lets TaskCoordinator persist only one failed terminal when native completion is retained", async () => {
    const entries = [artifact("final.mp4", "video")];
    const completion = createPublisher({
      artifacts: artifactStore(entries),
      nativeClient: nativeClient(async () => {
        throw new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED");
      }),
    });
    const saved: TaskRunV1[] = [];
    const published: TaskEventRecordV1[] = [];
    const taskStore: TaskStore = {
      async listInterrupted() { return []; },
      async loadMetadata() { return undefined; },
      async loadRun() { return undefined; },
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
      async cancel() {},
      async resume(): Promise<PipelineExecutionOutcome> { throw new Error("not used"); },
      async start(
        _taskId: TaskId,
        _request: PipelineRequestV1,
        _providerScope: "agent-interactive" | "direct",
        observer: PipelineExecutionObserver,
      ) {
        const payload: TaskEventPayloadV1 = {
          event: {
            output: null,
            schema_version: 1,
            sequence: 0,
            timestamp: NOW,
            type: "pipeline.completed",
          },
          kind: "pipeline",
        };
        await observer.onEvent(payload);
        return { output: null, status: "completed" as const };
      },
    };
    const coordinator = new DefaultTaskCoordinator({
      clock: { now: () => new Date(NOW) },
      completion,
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
      input: { prompt: "test" },
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      schema_version: 1,
    } as PipelineRequestV1;

    await coordinator.start(TASK_ID, request);

    expect(saved.map(({ status }) => status)).toEqual(["running", "failed"]);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ event: { type: "pipeline.failed" } });
  });
});
