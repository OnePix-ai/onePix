import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { ArtifactStore, TaskCompletionPort } from "@onepix/application";
import {
  artifactRecordSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  type ArtifactRecord,
  type TaskId,
} from "@onepix/domain";
import {
  MAX_ARTIFACT_BYTES,
  type ProjectOutputIntentPreparation,
  type ProjectOutputIntentRecordV1,
  type ProjectOutputIntentStore,
  type ProjectRepository,
  type StoredProjectV1,
  type TaskWorkspaceStore,
} from "@onepix/persistence";

import {
  type NativeFsGuardArtifact,
  type NativeFsGuardClient,
  type NativeFsGuardOutcome,
  type NativeFsGuardPublishRequest,
} from "../native-fs-guard/client.js";
import { NATIVE_FS_GUARD_PROTOCOL_VERSION } from "../native-fs-guard/manifest.js";
import {
  NATIVE_FS_GUARD_MAX_ARTIFACTS,
  canonicalNativeManifestSha256,
  validateNativeArtifactSpecifications,
  type NativeArtifactSpecification,
} from "../native-fs-guard/protocol.js";

export interface ProjectOutputWarning {
  readonly code: "PROJECT_OUTPUT_UNAVAILABLE";
  readonly task_id: TaskId;
}

export interface ProjectOutputPublisherDependencies {
  readonly artifacts: ArtifactStore;
  readonly intents: ProjectOutputIntentStore;
  readonly nativeClient: Pick<NativeFsGuardClient, "publish">;
  readonly projects: ProjectRepository;
  readonly warning?: (warning: ProjectOutputWarning) => void;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
}

export class ProjectOutputPublicationError extends Error {
  readonly code = "PROJECT_OUTPUT_FAILED" as const;
  readonly retryable = false;

  constructor() {
    super("Project output publication failed");
    this.name = "ProjectOutputPublicationError";
  }
}

interface PublicationManifest {
  readonly artifactCount: number;
  readonly artifacts: readonly NativeFsGuardArtifact[];
  readonly manifestSha256: string;
  readonly totalBytes: number;
}

export class ProjectOutputPublisher implements TaskCompletionPort {
  readonly #dependencies: ProjectOutputPublisherDependencies;

  constructor(dependencies: ProjectOutputPublisherDependencies) {
    this.#dependencies = dependencies;
  }

  async complete(rawTaskId: TaskId): Promise<void> {
    let taskId: TaskId | undefined;
    let prepared: ProjectOutputIntentPreparation | undefined;
    let callbackStarted = false;
    let callbackCompleted = false;
    try {
      taskId = taskIdSchema.parse(rawTaskId);
      const workspace = taskWorkspaceRecordSchema.parse(
        await this.#dependencies.workspaces.load(taskId),
      );
      if (workspace.task_id !== taskId) throw failure();
      if (workspace.output_policy === "global") return;

      const project = await this.#dependencies.projects.get(workspace.project_id!);
      if (project === undefined || project.project_id !== workspace.project_id) throw failure();
      const publication = await loadPublicationManifest(this.#dependencies.artifacts, taskId);
      const currentIntent = await this.#dependencies.intents.load(taskId);
      let operation: NativeFsGuardPublishRequest["operation"];
      if (currentIntent === undefined) {
        operation = "publish";
        prepared = bindingOf(await this.#dependencies.intents.prepare({
          artifact_count: publication.artifactCount,
          attempt_id: randomUUID(),
          expected_project_revision: project.revision,
          manifest_sha256: publication.manifestSha256,
          project_id: project.project_id,
          protocol_version: NATIVE_FS_GUARD_PROTOCOL_VERSION,
          schema_version: 1,
          slot: randomBytes(1)[0]! & 31,
          task_id: taskId,
          total_bytes: publication.totalBytes,
        }));
      } else {
        assertCurrentIntent(currentIntent, project, publication, taskId);
        if (currentIntent.state === "retained") throw failure();
        operation = "probe";
        prepared = bindingOf(currentIntent);
      }

      const expectedProject = project;
      const request: NativeFsGuardPublishRequest = Object.freeze({
        afterLeaseAcquired: async () => {
          const leasedProject = await this.#dependencies.projects.get(expectedProject.project_id);
          assertSameProject(leasedProject, expectedProject);
        },
        attemptId: prepared.attempt_id,
        expectedRevision: prepared.expected_project_revision,
        manifestSha256: prepared.manifest_sha256,
        operation,
        projectId: prepared.project_id,
        projectRoot: expectedProject.root_path,
        slot: prepared.slot,
        taskId: prepared.task_id,
      });
      const acknowledged = async (outcome: NativeFsGuardOutcome): Promise<void> => {
        if (callbackStarted) throw failure();
        callbackStarted = true;
        if (isExactSuccess(outcome, request)) {
          await this.#dependencies.intents.markCommitted(prepared!);
          callbackCompleted = true;
          return;
        }
        if (outcome.status === "failed" || outcome.status === "retained") {
          await this.#dependencies.intents.markRetained(prepared!);
          callbackCompleted = true;
          return;
        }
        throw failure();
      };
      const outcome = await this.#dependencies.nativeClient.publish(
        request,
        publication.artifacts,
        acknowledged,
      );
      if (!callbackCompleted || !isExactSuccess(outcome, request)) throw failure();
    } catch {
      if (prepared !== undefined && !callbackStarted) {
        await this.#dependencies.intents.markRetained(prepared).catch(() => undefined);
      }
      if (taskId !== undefined) {
        this.#warn(Object.freeze({ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: taskId }));
      }
      throw failure();
    }
  }

  #warn(warning: ProjectOutputWarning): void {
    try {
      this.#dependencies.warning?.(warning);
    } catch {
      // Observability cannot replace the closed publication failure.
    }
  }
}

async function loadPublicationManifest(
  store: ArtifactStore,
  taskId: TaskId,
): Promise<PublicationManifest> {
  const records = (await store.list(taskId)).map((value) => artifactRecordSchema.parse(value));
  if (records.length === 0 || records.length > NATIVE_FS_GUARD_MAX_ARTIFACTS) throw failure();
  records.sort((left, right) => compareText(left.path, right.path));
  const specifications: NativeArtifactSpecification[] = [];
  let totalBytes = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.task_id !== taskId) throw failure();
    if (
      !Number.isSafeInteger(record.size) ||
      record.size < 0 ||
      record.size > MAX_ARTIFACT_BYTES - totalBytes
    ) {
      throw failure();
    }
    totalBytes += record.size;
    specifications.push(Object.freeze({
      byte_count: record.size,
      index,
      relative_path: record.path,
      sha256: record.sha256,
    }));
  }
  const validated = validateNativeArtifactSpecifications(specifications);
  const artifacts = records.map((record, index) => nativeArtifact(store, taskId, record, index));
  return Object.freeze({
    artifactCount: records.length,
    artifacts: Object.freeze(artifacts),
    manifestSha256: canonicalNativeManifestSha256(validated),
    totalBytes,
  });
}

function nativeArtifact(
  store: ArtifactStore,
  taskId: TaskId,
  record: ArtifactRecord,
  index: number,
): NativeFsGuardArtifact {
  let consumed = false;
  return Object.freeze({
    byteCount: record.size,
    index,
    read: async () => {
      if (consumed) throw failure();
      consumed = true;
      const bytes = await store.get(taskId, record.path);
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength !== record.size ||
        createHash("sha256").update(bytes).digest("hex") !== record.sha256
      ) {
        throw failure();
      }
      return bytes;
    },
    relativePath: record.path,
    sha256: record.sha256,
  });
}

function assertCurrentIntent(
  intent: ProjectOutputIntentRecordV1,
  project: StoredProjectV1,
  publication: PublicationManifest,
  taskId: TaskId,
): void {
  if (
    intent.schema_version !== 1 ||
    intent.protocol_version !== NATIVE_FS_GUARD_PROTOCOL_VERSION ||
    intent.task_id !== taskId ||
    intent.project_id !== project.project_id ||
    intent.expected_project_revision !== project.revision ||
    intent.manifest_sha256 !== publication.manifestSha256 ||
    intent.artifact_count !== publication.artifactCount ||
    intent.total_bytes !== publication.totalBytes
  ) {
    throw failure();
  }
}

function assertSameProject(
  current: StoredProjectV1 | undefined,
  expected: StoredProjectV1,
): void {
  if (
    current === undefined ||
    current.project_id !== expected.project_id ||
    current.revision !== expected.revision ||
    current.root_path !== expected.root_path
  ) {
    throw failure();
  }
}

function bindingOf(record: ProjectOutputIntentRecordV1): ProjectOutputIntentPreparation {
  return Object.freeze({
    artifact_count: record.artifact_count,
    attempt_id: record.attempt_id,
    expected_project_revision: record.expected_project_revision,
    manifest_sha256: record.manifest_sha256,
    project_id: record.project_id,
    protocol_version: record.protocol_version,
    schema_version: record.schema_version,
    slot: record.slot,
    task_id: record.task_id,
    total_bytes: record.total_bytes,
  });
}

function isExactSuccess(
  outcome: NativeFsGuardOutcome,
  request: NativeFsGuardPublishRequest,
): outcome is Extract<NativeFsGuardOutcome, { status: "already-committed-exact" | "committed" }> {
  return (
    (request.operation === "publish" && outcome.status === "committed") ||
    (request.operation === "probe" && outcome.status === "already-committed-exact")
  ) && "attemptId" in outcome &&
    outcome.attemptId === request.attemptId &&
    outcome.manifestSha256 === request.manifestSha256;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function failure(): ProjectOutputPublicationError {
  return new ProjectOutputPublicationError();
}
