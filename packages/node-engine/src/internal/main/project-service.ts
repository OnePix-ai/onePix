import { nativeFileIdentitySchema, type NativeFileIdentity } from "@onepix/domain";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, normalize } from "node:path";
import type { TaskSessionStore, TaskStore } from "@onepix/application";

import {
  projectFolderSelectionSchema,
  rendererProjectSummarySchema,
  taskWorkspaceSelectionSchema,
  type ProjectFileNodeV1,
  type ProjectFilePageV1,
  type ProjectFilePreviewV1,
  type ProjectFolderSelectionV1,
  type RendererProjectSummaryV1,
  type TaskWorkspaceSelectionV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import {
  projectIdSchema,
  sameResourceScope,
  taskDisplayTitleSchema,
  taskIdSchema,
  taskOwnershipScope,
  taskSessionIdSchema,
  taskWorkspaceRecordSchema,
  type ProjectId,
  type ResourceRef,
  type TaskId,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import {
  TaskWorkspaceRetryableDeleteError,
  type FileWorkspaceOwnerStore,
  type ProjectRepository,
  type StoredProjectV1,
  type TaskWorkspaceOwnership,
  type TaskWorkspaceStore,
} from "@onepix/persistence";
import type {
  AgentDocumentOwnership,
  ProjectAgentReference,
} from "./project-file-service.js";
import type { ProjectMutationLeasePort } from "./project-mutation-lease.js";

const FOLDER_SELECTION_TTL_MS = 5 * 60_000;
const MAX_SELECTION_ID_ATTEMPTS = 16;
const selectionIdPattern = /^project_selection_[a-z0-9]{26}$/u;

type ProjectServiceErrorCode =
  | "PROJECT_CONFLICT"
  | "PROJECT_INVALID_SELECTION"
  | "PROJECT_NAME_CONFLICT"
  | "PROJECT_UNAVAILABLE"
  | "TASK_WORKSPACE_UNAVAILABLE";

declare const taskWorkspaceCreationReceiptBrand: unique symbol;
export interface TaskWorkspaceCreationReceipt {
  readonly [taskWorkspaceCreationReceiptBrand]: true;
}
interface TaskWorkspaceCreationReceiptState {
  readonly taskIds: readonly TaskId[];
  readonly ownerships: readonly TaskWorkspaceOwnership[];
  readonly pending: TaskWorkspaceOwnership[];
  status: "available" | "consumed" | "in_flight";
}

export class ProjectServiceError extends Error {
  constructor(readonly code: ProjectServiceErrorCode) {
    super("Project operation failed");
    this.name = "ProjectServiceError";
  }
}

interface FolderPickerResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

interface FolderGrant {
  readonly expiresAt: number;
  readonly path: string;
}

interface SelectionQuarantine {
  readonly expiresAt: number;
}

export interface ProjectServiceFilePort {
  registerRoot(path:string):Promise<NativeFileIdentity>;
  verifyRoot(path:string,identity:NativeFileIdentity):Promise<void>;
  planningFileSource(request: {
    readonly node_id: string;
    readonly scope: WorkspaceFileScopeV1;
  }): Promise<{
    readonly proof: string;
    readonly node_id: string;
    readonly scope: WorkspaceFileScopeV1;
    read(): Promise<{
      readonly bytes: Uint8Array;
      readonly display_name: string;
      readonly scope: string;
    }>;
  }>;
  deleteAgentReferenceIfOwned(ownership: AgentDocumentOwnership): Promise<void>;
  invalidateScope(scope: WorkspaceFileScopeV1): void;
  list(request: {
    readonly cursor: string | null;
    readonly parent_node_id: string | null;
    readonly scope: WorkspaceFileScopeV1;
  }): Promise<ProjectFilePageV1>;
  openFolder(scope: WorkspaceFileScopeV1): Promise<void>;
  preview(request: {
    readonly node_id: string;
    readonly scope: WorkspaceFileScopeV1;
  }): Promise<ProjectFilePreviewV1>;
  reference(request: {
    readonly node_id: string;
    readonly scope: WorkspaceFileScopeV1;
    readonly task_id: string;
  }): Promise<{ readonly display_name: string; readonly resource: ResourceRef }>;
  referenceForAgent(request: {
    readonly node_id: string;
    readonly scope: WorkspaceFileScopeV1;
  }): Promise<ProjectAgentReference>;
}

interface ProjectServiceDependencies {
  readonly clock: { now(): Date };
  readonly files: ProjectServiceFilePort;
  readonly mutationLease: ProjectMutationLeasePort;
  readonly nextProjectId: () => string;
  readonly nextSelectionId: () => string;
  readonly picker: {
    showOpenDialog(options: {
      readonly properties: readonly ["openDirectory"];
    }): Promise<FolderPickerResult>;
  };
  readonly projects: ProjectRepository;
  readonly workspaces: TaskWorkspaceStore;
  readonly sessionTitles?: {
    readonly owners: Pick<FileWorkspaceOwnerStore, "get">;
    readonly sessions: Pick<TaskSessionStore, "get">;
    readonly tasks: Pick<TaskStore, "loadMetadata" | "loadRun">;
  };
}

export class ProjectService {
  readonly #clock: { now(): Date };
  readonly #files: ProjectServiceFilePort;
  readonly #grants = new Map<string, FolderGrant>();
  #lastNow = 0;
  readonly #nextProjectId: () => string;
  readonly #nextSelectionId: () => string;
  readonly #mutationLease: ProjectMutationLeasePort;
  readonly #picker: ProjectServiceDependencies["picker"];
  readonly #projects: ProjectRepository;
  readonly #selectionQuarantine = new Map<string, SelectionQuarantine>();
  readonly #workspaceReceipts = new WeakMap<object, TaskWorkspaceCreationReceiptState>();
  readonly #workspaces: TaskWorkspaceStore;
  readonly #sessionTitles: ProjectServiceDependencies["sessionTitles"];

  constructor(dependencies: ProjectServiceDependencies) {
    this.#clock = dependencies.clock;
    this.#files = dependencies.files;
    this.#mutationLease = dependencies.mutationLease;
    this.#nextProjectId = dependencies.nextProjectId;
    this.#nextSelectionId = dependencies.nextSelectionId;
    this.#picker = dependencies.picker;
    this.#projects = dependencies.projects;
    this.#workspaces = dependencies.workspaces;
    this.#sessionTitles = dependencies.sessionTitles;
  }

  async pickFolder(): Promise<ProjectFolderSelectionV1 | undefined> {
    try {
      this.#sweepExpired();
      const selected = await this.#selectFolder();
      if (selected === undefined) return undefined;
      const now = this.#now();
      const expiresAt = now + FOLDER_SELECTION_TTL_MS;
      if (!Number.isSafeInteger(expiresAt)) throw unavailable();
      const selectionId = this.#nextAvailableSelectionId();
      const selection = projectFolderSelectionSchema.parse({
        derived_display_name: basename(selected),
        expires_at: new Date(expiresAt).toISOString(),
        selection_id: selectionId,
      });
      this.#selectionQuarantine.set(selectionId, Object.freeze({ expiresAt }));
      this.#grants.set(selectionId, Object.freeze({ expiresAt, path: selected }));
      return selection;
    } catch (error) {
      throw closed(error);
    }
  }

  async create(
    selectionId: string,
    displayName: string,
  ): Promise<RendererProjectSummaryV1> {
    try {
      const normalizedName = rendererProjectSummarySchema.shape.display_name.parse(
        displayName,
      );
      const grant = this.#consumeGrant(selectionId);
      const root = await canonicalDirectory(grant.path);
      const rootIdentity = await this.#files.registerRoot(root);
      const projectId = projectIdSchema.parse(this.#nextProjectId());
      const timestamp = new Date(this.#now()).toISOString();
      const stored = await this.#projects.create({
        created_at: timestamp,
        display_name: normalizedName,
        project_id: projectId,
        root_path: root,
        root_identity: rootIdentity,
        schema_version: 1,
        updated_at: timestamp,
      });
      return await this.#summary(stored);
    } catch (error) {
      throw createFailure(error);
    }
  }

  async list(): Promise<readonly RendererProjectSummaryV1[]> {
    try {
      const projects = [...await this.#projects.list()].sort((left, right) =>
        Date.parse(right.created_at) - Date.parse(left.created_at) ||
        left.project_id.localeCompare(right.project_id)
      );
      const summaries = await Promise.all(projects.map((project) => this.#summary(project)));
      return Object.freeze(summaries);
    } catch (error) {
      throw closed(error);
    }
  }

  async relocate(
    projectIdValue: ProjectId,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<RendererProjectSummaryV1 | undefined> {
    try {
      const projectId = projectIdSchema.parse(projectIdValue);
      validateExpectedRevision(expectedRevision);
      return await this.#mutationLease.withLease(projectId, async (guard) => {
        throwIfProjectRequestAborted(signal, guard.signal);
        const selected = await this.#selectFolder();
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        if (selected === undefined) return undefined;
        const root = await canonicalDirectory(selected);
        const rootIdentity = await this.#files.registerRoot(root);
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        const timestamp = new Date(this.#now()).toISOString();
        await this.#requireRevision(projectId, expectedRevision);
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        throwIfProjectRequestAborted(signal, guard.signal);
        let relocated: StoredProjectV1;
        try {
          relocated = await this.#projects.relocate(
            projectId,
            root,
            expectedRevision,
            timestamp,
            rootIdentity,
          );
        } catch {
          throw conflict();
        }
        this.#files.invalidateScope({ kind: "project", project_id: projectId });
        return await this.#summary(relocated);
      });
    } catch (error) {
      throw closed(error);
    }
  }

  async remove(
    projectIdValue: ProjectId,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: boolean }> {
    try {
      const projectId = projectIdSchema.parse(projectIdValue);
      validateExpectedRevision(expectedRevision);
      return await this.#mutationLease.withLease(projectId, async (guard) => {
        throwIfProjectRequestAborted(signal, guard.signal);
        await this.#requireRevision(projectId, expectedRevision);
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        throwIfProjectRequestAborted(signal, guard.signal);
        await guard.verifyActive();
        throwIfProjectRequestAborted(signal, guard.signal);
        let removed: boolean;
        try {
          removed = await this.#projects.remove(projectId, expectedRevision);
        } catch {
          throw conflict();
        }
        if (!removed) throw conflict();
        this.#files.invalidateScope({ kind: "project", project_id: projectId });
        return Object.freeze({ removed });
      });
    } catch (error) {
      throw closed(error);
    }
  }

  async rename(
    projectIdValue: ProjectId,
    displayName: string,
    expectedRevision: number,
  ): Promise<RendererProjectSummaryV1> {
    try {
      const projectId = projectIdSchema.parse(projectIdValue);
      const normalizedName = rendererProjectSummarySchema.shape.display_name.parse(
        displayName,
      );
      await this.#requireRevision(projectId, expectedRevision);
      let renamed: StoredProjectV1;
      try {
        renamed = await this.#projects.rename(
          projectId,
          normalizedName,
          expectedRevision,
          new Date(this.#now()).toISOString(),
        );
      } catch (error) {
        if (errorCode(error) === "PROJECT_NAME_CONFLICT") {
          throw new ProjectServiceError("PROJECT_NAME_CONFLICT");
        }
        throw conflict();
      }
      this.#files.invalidateScope({ kind: "project", project_id: projectId });
      return await this.#summary(renamed);
    } catch (error) {
      throw closed(error);
    }
  }

  async listFiles(
    scope: WorkspaceFileScopeV1,
    parentNodeId: string | null,
    cursor: string | null,
  ): Promise<ProjectFilePageV1> {
    const page = await this.#files.list({ cursor, parent_node_id: parentNodeId, scope });
    const items = await Promise.all(page.items.map(node => this.#withTaskTitle(node, page.scope)));
    return { ...page, items };
  }

  async #withTaskTitle(node: ProjectFileNodeV1, scope: WorkspaceFileScopeV1): Promise<ProjectFileNodeV1> {
    if (node.kind !== "directory") return node;
    const taskId = taskIdSchema.safeParse(/^onepix-output\/([^/]+)$/u.exec(node.relative_path)?.[1]);
    if (!taskId.success) return node;
    const workspace = await this.#workspaces.load(taskId.data).catch(() => undefined);
    if (workspace?.task_id !== taskId.data) return node;
    if (scope.kind === "project" && workspace.project_id !== scope.project_id) return node;
    const session = await this.#sessionForOutputFolder(workspace).catch(() => undefined);
    if (scope.kind === "global" && workspace.output_policy !== "global" && session?.output_policy !== "global") {
      return node;
    }
    return { ...node, task_title: session?.display_title ?? workspace.display_title };
  }

  async #sessionForOutputFolder(workspace: TaskWorkspaceRecordV1) {
    if (!this.#sessionTitles) return undefined;
    const { owners, sessions, tasks } = this.#sessionTitles;
    const input = (await tasks.loadMetadata(workspace.task_id))?.input;
    if (input?.kind === "creation-workspace") {
      const sessionId = taskSessionIdSchema.safeParse(input.task_session_id);
      if (!sessionId.success) return undefined;
      const owner = await owners.get(sessionId.data);
      if (owner?.task_id !== workspace.task_id || owner.original_sha256 !== input.original_sha256 ||
          !sameResourceScope(owner.scope, taskOwnershipScope(workspace))) return undefined;
      const session = await sessions.get(sessionId.data);
      return session?.project_id === workspace.project_id ? session : undefined;
    }

    const origin = (await tasks.loadRun(workspace.task_id))?.origin;
    if (origin?.kind !== "creation") return undefined;
    const sessionId = taskSessionIdSchema.safeParse(origin.task_session_id);
    if (!sessionId.success) return undefined;
    const session = await sessions.get(sessionId.data);
    return session?.project_id === workspace.project_id && session?.run_task_ids.includes(workspace.task_id)
      ? session : undefined;
  }

  previewFile(
    scope: WorkspaceFileScopeV1,
    nodeId: string,
  ): Promise<ProjectFilePreviewV1> {
    return this.#files.preview({ node_id: nodeId, scope });
  }

  referenceFile(
    scope: WorkspaceFileScopeV1,
    nodeId: string,
    taskId: TaskId,
  ): Promise<{ readonly display_name: string; readonly resource: ResourceRef }> {
    return this.#files.reference({ node_id: nodeId, scope, task_id: taskId });
  }

  async planningFileSource(scope: WorkspaceFileScopeV1, nodeId: string) {
    const source = await this.#files.planningFileSource({ node_id: nodeId, scope });
    return {
      ...source,
      scope: source.scope.kind === "global"
        ? { kind: "global" as const }
        : { kind: "project" as const, project_id: source.scope.project_id },
    };
  }

  referenceFileForAgentOwned(
    scope: WorkspaceFileScopeV1,
    nodeId: string,
  ): Promise<ProjectAgentReference> {
    return this.#files.referenceForAgent({ node_id: nodeId, scope });
  }

  deleteAgentReferenceIfOwned(ownership: AgentDocumentOwnership): Promise<void> {
    return this.#files.deleteAgentReferenceIfOwned(ownership);
  }

  openFolder(scope: WorkspaceFileScopeV1): Promise<void> {
    return this.#files.openFolder(scope);
  }

  async renameTask(
    taskIdValue: TaskId,
    displayTitle: string,
  ): Promise<TaskWorkspaceRecordV1> {
    try {
      const taskId = taskIdSchema.parse(taskIdValue);
      const title = taskDisplayTitleSchema.parse(displayTitle);
      return await this.#workspaces.rename(
        taskId,
        title,
        new Date(this.#now()).toISOString(),
      );
    } catch (error) {
      if (error instanceof ProjectServiceError) throw error;
      throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
    }
  }

  async createTaskWorkspaces(
    taskIdsValue: readonly TaskId[],
    workspaceValue: TaskWorkspaceSelectionV1,
  ): Promise<TaskWorkspaceCreationReceipt> {
    const created: TaskId[] = [];
    const ownerships: TaskWorkspaceOwnership[] = [];
    try {
      const taskIds = taskIdsValue.map((taskId) => taskIdSchema.parse(taskId));
      if (new Set(taskIds).size !== taskIds.length || taskIds.length === 0) {
        throw unavailable();
      }
      const workspace = taskWorkspaceSelectionSchema.parse(workspaceValue);
      if (workspace.project_id !== undefined) {
        const project = await this.#projects.get(workspace.project_id);
        if (
          project === undefined ||
          (await this.#summary(project)).availability !== "available"
        ) {
          throw unavailable();
        }
      }
      const timestamp = new Date(this.#now()).toISOString();
      for (const taskId of taskIds) {
        const record = taskWorkspaceRecordSchema.parse({
          created_at: timestamp,
          display_title: workspace.display_title,
          output_policy: workspace.output_policy,
          ...(workspace.project_id === undefined
            ? {}
            : { project_id: workspace.project_id }),
          schema_version: 1,
          task_id: taskId,
          updated_at: timestamp,
        });
        const outcome = await this.#workspaces.createOwned(record);
        if (outcome.ownership !== undefined) ownerships.push(outcome.ownership);
        if (outcome.status === "failed") throw outcome.error;
        created.push(taskId);
      }
      const receipt = Object.freeze({}) as TaskWorkspaceCreationReceipt;
      this.#workspaceReceipts.set(receipt, {
        ownerships: Object.freeze([...ownerships]),
        pending: [...ownerships],
        status: "available",
        taskIds: Object.freeze([...created]),
      });
      return receipt;
    } catch (error) {
      await this.#deleteOwned(ownerships);
      throw closedWorkspace(error);
    }
  }

  async deleteTaskWorkspaces(receipt: TaskWorkspaceCreationReceipt): Promise<void> {
    const state = this.#workspaceReceipts.get(receipt);
    if (state === undefined || state.status !== "available") {
      throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
    }
    state.status = "in_flight";
    let parsed: TaskId[];
    try {
      if (state.taskIds.length !== state.ownerships.length) {
        throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
      }
      parsed = state.taskIds.map((taskId) => taskIdSchema.parse(taskId));
      if (new Set(parsed).size !== parsed.length) {
        throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
      }
    } catch {
      state.status = "consumed";
      throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
    }
    try {
      await this.#deletePendingOwned(state.pending);
      state.status = "consumed";
    } catch {
      state.status = state.pending.length === 0 ? "consumed" : "available";
      throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
    }
  }

  #consumeGrant(selectionId: string): FolderGrant {
    if (!selectionIdPattern.test(selectionId)) throw invalidSelection();
    const grant = this.#grants.get(selectionId);
    if (grant === undefined) throw invalidSelection();
    this.#grants.delete(selectionId);
    if (this.#now() >= grant.expiresAt) throw invalidSelection();
    return grant;
  }

  async #deleteOwned(
    ownerships: readonly TaskWorkspaceOwnership[],
    reportFailure = false,
  ): Promise<void> {
    let failed = false;
    for (const ownership of [...ownerships].reverse()) {
      try {
        await this.#workspaces.deleteIfOwned(ownership);
      } catch {
        failed = true;
      }
    }
    if (reportFailure && failed) {
      throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
    }
  }

  async #deletePendingOwned(pending: TaskWorkspaceOwnership[]): Promise<void> {
    let failed = false;
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      try {
        await this.#workspaces.deleteIfOwned(pending[index]!);
        pending.splice(index, 1);
      } catch (error) {
        if (!(error instanceof TaskWorkspaceRetryableDeleteError)) {
          pending.splice(index, 1);
        }
        failed = true;
      }
    }
    if (failed) throw new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
  }

  #now(): number {
    let timestamp: number;
    try {
      const value = this.#clock.now();
      if (Object.getPrototypeOf(value) !== Date.prototype) throw unavailable();
      timestamp = value.getTime();
    } catch {
      throw unavailable();
    }
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
    this.#lastNow = Math.max(this.#lastNow, timestamp);
    return this.#lastNow;
  }

  async #requireRevision(
    projectId: ProjectId,
    expectedRevision: number,
  ): Promise<StoredProjectV1> {
    validateExpectedRevision(expectedRevision);
    const current = await this.#projects.get(projectId);
    if (current === undefined || current.revision !== expectedRevision) {
      throw conflict();
    }
    return current;
  }

  async #selectFolder(): Promise<string | undefined> {
    const result = await this.#picker.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (
      result === null ||
      typeof result !== "object" ||
      typeof result.canceled !== "boolean" ||
      !Array.isArray(result.filePaths)
    ) {
      throw unavailable();
    }
    if (result.canceled) {
      if (result.filePaths.length !== 0) throw unavailable();
      return undefined;
    }
    if (result.filePaths.length !== 1) throw unavailable();
    return validateSelectedPath(result.filePaths[0]);
  }

  async #summary(project: StoredProjectV1): Promise<RendererProjectSummaryV1> {
    return rendererProjectSummarySchema.parse({
      availability: await this.#availability(project),
      display_name: project.display_name,
      project_id: project.project_id,
      revision: project.revision,
      schema_version: 1,
    });
  }

  async #availability(project:StoredProjectV1):Promise<RendererProjectSummaryV1["availability"]> {
    const ordinary=await projectAvailability(project.root_path);
    if(ordinary!=="available")return ordinary;
    try{await this.#files.verifyRoot(project.root_path,nativeFileIdentitySchema.parse(project.root_identity));return "available";}
    catch{return "unreadable";}
  }

  #sweepExpired(): void {
    const now = this.#now();
    for (const [selectionId, grant] of this.#grants) {
      if (now >= grant.expiresAt) this.#grants.delete(selectionId);
    }
    for (const [selectionId, quarantine] of this.#selectionQuarantine) {
      if (now >= quarantine.expiresAt && !this.#grants.has(selectionId)) {
        this.#selectionQuarantine.delete(selectionId);
      }
    }
  }

  #nextAvailableSelectionId(): string {
    for (let attempt = 0; attempt < MAX_SELECTION_ID_ATTEMPTS; attempt += 1) {
      const selectionId = this.#nextSelectionId();
      if (
        selectionIdPattern.test(selectionId) &&
        !this.#grants.has(selectionId) &&
        !this.#selectionQuarantine.has(selectionId)
      ) {
        return selectionId;
      }
    }
    throw unavailable();
  }
}

function validateSelectedPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    !isAbsolute(value)
  ) {
    throw unavailable();
  }
  const selected = normalize(value);
  if (selected !== value || basename(selected).length === 0) throw unavailable();
  return selected;
}

async function canonicalDirectory(value: string): Promise<string> {
  try {
    const canonical = await realpath(value);
    const metadata = await lstat(canonical);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw unavailable();
    return validateSelectedPath(canonical);
  } catch {
    throw unavailable();
  }
}

async function projectAvailability(
  rootPath: string,
): Promise<RendererProjectSummaryV1["availability"]> {
  try {
    const metadata = await lstat(rootPath);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) return "unreadable";
    return (await realpath(rootPath)) === rootPath ? "available" : "unreadable";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "missing" : "unreadable";
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
}

function invalidSelection(): ProjectServiceError {
  return new ProjectServiceError("PROJECT_INVALID_SELECTION");
}

function conflict(): ProjectServiceError {
  return new ProjectServiceError("PROJECT_CONFLICT");
}

function validateExpectedRevision(expectedRevision: number): void {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw conflict();
  }
}

function throwIfProjectRequestAborted(...signals: Array<AbortSignal | undefined>): void {
  if (signals.some((signal) => signal?.aborted)) throw unavailable();
}

function unavailable(): ProjectServiceError {
  return new ProjectServiceError("PROJECT_UNAVAILABLE");
}

function createFailure(error: unknown): ProjectServiceError {
  if (error instanceof ProjectServiceError) return error;
  if (errorCode(error) === "PROJECT_NAME_CONFLICT") {
    return new ProjectServiceError("PROJECT_NAME_CONFLICT");
  }
  return unavailable();
}

function closedWorkspace(error: unknown): ProjectServiceError {
  if (
    error instanceof ProjectServiceError &&
    error.code === "PROJECT_UNAVAILABLE"
  ) {
    return error;
  }
  return new ProjectServiceError("TASK_WORKSPACE_UNAVAILABLE");
}

function closed(error: unknown): ProjectServiceError {
  return error instanceof ProjectServiceError ? error : unavailable();
}
