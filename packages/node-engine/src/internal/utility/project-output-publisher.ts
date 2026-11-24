import { createHash, randomBytes, randomUUID } from "node:crypto";
import {nativeFileIdentitySchema} from "@onepix/domain";
import type { WorkspacePublicationOwner } from "./task-session/workspace-publication-owner.js";

import type { ArtifactStore, TaskCompletionPort } from "@onepix/application";
import {
  artifactRecordSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  type ArtifactRecord,
  type TaskId,
  type TaskRunV1,
  type ProjectId,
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

interface TaskOutputCompletionDependencies {
  readonly loadRun: (taskId: TaskId) => Promise<TaskRunV1 | undefined>;
  readonly currentSignal: () => AbortSignal | undefined;
  readonly verifyTask: (taskId: TaskId) => Promise<void>;
  readonly isStagePreview: (run: TaskRunV1, signal: AbortSignal) => Promise<boolean>;
  readonly publisher: TaskCompletionPort;
}

export function createTaskOutputCompletion(options: TaskOutputCompletionDependencies): TaskCompletionPort {
  return {
    async complete(taskId, verifyRun) {
      const originalSignal = options.currentSignal();
      const revalidate = async () => {
        originalSignal?.throwIfAborted();
        await verifyRun();
        await options.verifyTask(taskId);
        originalSignal?.throwIfAborted();
      };
      await revalidate();
      const run = await options.loadRun(taskId);
      // The transcription result lives in task metadata and the typed terminal event.
      const transcriptOnly = run?.pipeline_id === "audio-transcription" && run.pipeline_version === "1.0.0";
      if (run && (transcriptOnly || await options.isStagePreview(run, originalSignal ?? new AbortController().signal))) {
        await revalidate();
        return;
      }
      await options.publisher.complete(taskId, revalidate);
    },
  };
}

export interface ProjectOutputPublisherDependencies {
  readonly artifacts: ArtifactStore;
  readonly globalWorkspaceRoot: string;
  readonly globalRootIdentity:()=>Promise<string>;
  readonly outputOwner: {
    resolve(taskId: TaskId): Promise<WorkspacePublicationOwner>;
    resolveReconciliation?(taskId: TaskId): Promise<WorkspacePublicationOwner>;
  };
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

type PublicationRoot = Pick<StoredProjectV1, "project_id" | "revision" | "root_path" | "root_identity">;

interface PublicationManifest {
  readonly artifactCount: number;
  readonly artifacts: readonly NativeFsGuardArtifact[];
  readonly manifestSha256: string;
  readonly totalBytes: number;
}

export class ProjectOutputPublisher implements TaskCompletionPort {
  readonly #dependencies: ProjectOutputPublisherDependencies;
  #publicationLane: Promise<void> = Promise.resolve();

  constructor(dependencies: ProjectOutputPublisherDependencies) {
    this.#dependencies = dependencies;
  }

  complete(rawTaskId: TaskId, revalidate?: () => Promise<void>): Promise<void> {
    return this.#enqueue(() => this.#complete(rawTaskId, revalidate));
  }

  /** Never prepares or copies a new publication for a recovery caller. */
  reconcileOriginal(expected: ProjectOutputIntentRecordV1, revalidate: () => Promise<void>): Promise<void> {
    const original = Object.freeze({ ...bindingOf(expected), prepared_at: expected.prepared_at });
    return this.#enqueue(() => this.#complete(original.task_id, revalidate, original));
  }

  #enqueue(execute: () => Promise<void>): Promise<void> {
    // A single desktop publisher can target the same native root from several
    // concurrent runs. Queue before preparing an intent or acquiring its lease;
    // every queued publication still revalidates its original owner and bytes.
    const publication = this.#publicationLane.then(execute);
    this.#publicationLane = publication.catch(() => undefined);
    return publication;
  }

  async #complete(rawTaskId: TaskId, revalidate?: () => Promise<void>, expected?: ProjectOutputIntentPreparation & { prepared_at: string }): Promise<void> {
    let taskId: TaskId | undefined;
    let prepared: ProjectOutputIntentPreparation | undefined;
    let observation:import("@onepix/persistence").OriginalPublicationObservation|undefined;
    let callbackStarted = false;
    let callbackCompleted = false;
    try {
      taskId = taskIdSchema.parse(rawTaskId);
      await revalidate?.();
      const outputOwner = this.#dependencies.outputOwner;
      const resolveOwner = expected ? outputOwner.resolveReconciliation?.bind(outputOwner) : outputOwner.resolve.bind(outputOwner);
      if (!resolveOwner) throw failure();
      const workspace = taskWorkspaceRecordSchema.parse(
        await this.#dependencies.workspaces.load(taskId),
      );
      if (workspace.task_id !== taskId) throw failure();
      const owner = await resolveOwner(taskId);
      const outputOwnerTaskId = taskIdSchema.parse(owner.output_owner_task_id);
      const ownerWorkspace = taskWorkspaceRecordSchema.parse(owner.workspace);
      if (ownerWorkspace.task_id !== outputOwnerTaskId || ownerWorkspace.output_policy !== workspace.output_policy ||
          ownerWorkspace.project_id !== workspace.project_id) throw failure();
      const project = ownerWorkspace.output_policy === "global"
        ? globalProject(this.#dependencies.globalWorkspaceRoot,await this.#dependencies.globalRootIdentity())
        : await this.#dependencies.projects.get(ownerWorkspace.project_id!);
      if (project === undefined || (ownerWorkspace.output_policy === "project" && project.project_id !== ownerWorkspace.project_id)) throw failure();
      if (owner.expected_root_revision !== undefined && owner.expected_root_revision !== project.revision) throw failure();
      const rootIdentity = nativeFileIdentitySchema.parse(project.root_identity);
      if (owner.expected_root_identity !== undefined && owner.expected_root_identity !== rootIdentity) throw failure();
      const publication = await loadPublicationManifest(this.#dependencies.artifacts, taskId);
      const currentIntent = await this.#dependencies.intents.load(taskId);
      if (expected) assertOriginalIntent(currentIntent, expected);
      let operation: NativeFsGuardPublishRequest["operation"];
      if (currentIntent === undefined) {
        operation = "publish";
        prepared = bindingOf(await this.#dependencies.intents.prepare({
          artifact_count: publication.artifactCount,
          attempt_id: randomUUID(),
          expected_project_revision: project.revision,
          expected_root_identity: rootIdentity,
          output_owner_task_id: outputOwnerTaskId,
          manifest_sha256: publication.manifestSha256,
          project_id: project.project_id,
          protocol_version: NATIVE_FS_GUARD_PROTOCOL_VERSION,
          schema_version: 1,
          slot: randomBytes(1)[0]! & 31,
          task_id: taskId,
          total_bytes: publication.totalBytes,
        }));
      } else {
        assertCurrentIntent(currentIntent, project, publication, taskId, outputOwnerTaskId, rootIdentity);
        operation = expected && currentIntent.state === "committed" ? "probe" : "reconcile";
        prepared = bindingOf(currentIntent);
      }

      // Durably reserve uncertainty and completion capacity before any native dispatch.
      if (operation !== "probe") observation = await this.#dependencies.intents.beginObservation(prepared);
      const expectedProject = project;
      const request: NativeFsGuardPublishRequest = Object.freeze({
        afterLeaseAcquired: async () => {
          const leasedProject = ownerWorkspace.output_policy === "global"
            ? globalProject(this.#dependencies.globalWorkspaceRoot,await this.#dependencies.globalRootIdentity())
            : await this.#dependencies.projects.get(expectedProject.project_id);
          assertSameProject(leasedProject, expectedProject);
          if (nativeFileIdentitySchema.parse(leasedProject?.root_identity) !== rootIdentity) throw failure();
          const leasedOwner = await resolveOwner(taskId!);
          if (leasedOwner.output_owner_task_id !== outputOwnerTaskId ||
              leasedOwner.workspace.task_id !== outputOwnerTaskId ||
              leasedOwner.workspace.output_policy !== ownerWorkspace.output_policy ||
              leasedOwner.workspace.project_id !== ownerWorkspace.project_id ||
              leasedOwner.expected_root_identity !== owner.expected_root_identity ||
              leasedOwner.expected_root_revision !== owner.expected_root_revision) throw failure();
          const leasedRunWorkspace = taskWorkspaceRecordSchema.parse(await this.#dependencies.workspaces.load(taskId!));
          if (leasedRunWorkspace.task_id !== taskId || leasedRunWorkspace.output_policy !== workspace.output_policy ||
              leasedRunWorkspace.project_id !== workspace.project_id) throw failure();
          if (expected) assertOriginalIntent(await this.#dependencies.intents.load(taskId!), expected);
          await revalidate?.();
        },
        attemptId: prepared.attempt_id,
        expectedRevision: prepared.expected_project_revision,
        expectedRootIdentity: prepared.expected_root_identity,
        outputOwnerTaskId: prepared.output_owner_task_id,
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
          if (expected) await revalidate?.();
          if(operation==="publish")await this.#dependencies.intents.markCommitted(prepared!,observation);
          else if(operation==="reconcile")await this.#dependencies.intents.markReconciled(prepared!,observation);
          callbackCompleted = true;
          return;
        }
        if (outcome.status === "failed" || outcome.status === "retained") {
          if (observation) await this.#dependencies.intents.markRetained(prepared!);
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
      if (prepared !== undefined && observation !== undefined && !callbackStarted) {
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
  project: PublicationRoot,
  publication: PublicationManifest,
  taskId: TaskId,
  outputOwnerTaskId: TaskId,
  rootIdentity: string,
): void {
  if (
    intent.schema_version !== 1 ||
    intent.protocol_version !== NATIVE_FS_GUARD_PROTOCOL_VERSION ||
    intent.task_id !== taskId ||
    intent.output_owner_task_id !== outputOwnerTaskId ||
    intent.expected_root_identity !== rootIdentity ||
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
  current: PublicationRoot | undefined,
  expected: PublicationRoot,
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
    expected_root_identity: record.expected_root_identity,
    output_owner_task_id: record.output_owner_task_id,
    manifest_sha256: record.manifest_sha256,
    project_id: record.project_id,
    protocol_version: record.protocol_version,
    schema_version: record.schema_version,
    slot: record.slot,
    task_id: record.task_id,
    total_bytes: record.total_bytes,
  });
}

function assertOriginalIntent(current: ProjectOutputIntentRecordV1 | undefined, expected: ProjectOutputIntentPreparation & { prepared_at: string }): void {
  if (!current || current.prepared_at !== expected.prepared_at) throw failure();
  const binding = bindingOf(current);
  if ((Object.keys(binding) as (keyof ProjectOutputIntentPreparation)[]).some(key => binding[key] !== expected[key])) throw failure();
}

function isExactSuccess(
  outcome: NativeFsGuardOutcome,
  request: NativeFsGuardPublishRequest,
): outcome is Extract<NativeFsGuardOutcome, { status: "exact-publication-proof" | "committed" }> {
  return (
    ((request.operation === "publish" || request.operation === "reconcile") && outcome.status === "committed") ||
    (request.operation === "probe" && outcome.status === "exact-publication-proof")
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

export const GLOBAL_OUTPUT_PROJECT_ID: ProjectId = "project_00000000000000000000000000";

function globalProject(rootPath: string, identity: string): PublicationRoot {
  return { project_id: GLOBAL_OUTPUT_PROJECT_ID, revision: 0, root_path: rootPath, root_identity:nativeFileIdentitySchema.parse(identity) };
}
