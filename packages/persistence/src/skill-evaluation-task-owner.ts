import { createHash } from "node:crypto";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceScopeSchema, sameResourceScope, sha256Schema, taskMetadataSchema, taskWorkspaceRecordSchema, type ResourceScope } from "@onepix/domain";
import { requireOwnerScope, ResourceOwnerError, resourceOwnerResult, snapshotResourceOwnerInput, type ResourceMutationContext } from "@onepix/application";
import { skillEvaluationTaskAdmissionSchema, skillEvaluationTaskRequestSchema, type SkillEvaluationTaskOwner, type SkillEvaluationTaskParentVerifier } from "@onepix/library-management";
import { agentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { getExistingTaskDirectory, getExistingTasksRoot, readAtomicJson, ensureTaskDirectory, ensureTasksRoot, readCreateOnlyAtomicJson, withDirectoryGuard, writeAtomicCanonicalJsonIfAbsent } from "./atomic-json.js";
import type { ProjectRepository } from "./project-repository.js";
import { FsTaskStore } from "./task-store.js";
import { FsTaskWorkspaceStore } from "./task-workspace-store.js";
import { withProcessTaskLock } from "./task-lock.js";

const namespace = "skill-evaluation-task-operations-v1";
const contextSchema = z.object({ actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema, allow_global: z.boolean(), allow_global_write: z.boolean().optional(), operation_id: resourceOperationIdSchema, timestamp: isoDateTimeSchema }).strict();
const projectRootSchema = z.object({ realPath: z.string().min(1), dev: z.number().int().safe().nonnegative(), ino: z.number().int().safe().nonnegative() }).strict();
const ownershipRecordSchema = z.object({ admission: skillEvaluationTaskAdmissionSchema, project_root: projectRootSchema.nullable() }).strict()
  .refine(value => (value.admission.request.scope.kind === "project") === (value.project_root !== null), "Project ownership requires its original directory identity");
type OwnershipRecord = z.infer<typeof ownershipRecordSchema>;
type ProjectRoot = OwnershipRecord["project_root"];
const key = (value: OwnershipRecord) => value.admission.request.operation_id;
const same = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);
export interface FileSkillEvaluationTaskOwnerOptions {
  readonly root: string;
  readonly tasksRoot: string;
  readonly projects: Pick<ProjectRepository, "get">;
  readonly ids: { nextTaskId(): string };
  readonly parent: SkillEvaluationTaskParentVerifier;
  readonly hooks?: { readonly afterAdmission?: () => Promise<void> };
}

/** Creates actual task ownership before evidence publication; no model grant or pipeline run is created. */
export class FileSkillEvaluationTaskOwner implements SkillEvaluationTaskOwner {
  readonly #options: FileSkillEvaluationTaskOwnerOptions;
  readonly #verify: SkillEvaluationTaskParentVerifier["verify"];
  readonly #tasks: FsTaskStore;
  readonly #workspaces: FsTaskWorkspaceStore;
  constructor(options: FileSkillEvaluationTaskOwnerOptions) {
    if (typeof options.parent?.verify !== "function") throw new Error("Skill evaluation requires original parent verification");
    this.#options = { ...options };
    this.#verify = options.parent.verify.bind(options.parent);
    this.#tasks = new FsTaskStore(options.tasksRoot);
    this.#workspaces = new FsTaskWorkspaceStore(options.tasksRoot);
  }
  verify(rawContext: ResourceMutationContext, rawRequest: Parameters<SkillEvaluationTaskOwner["verify"]>[1], rawTaskId: string, signal: AbortSignal) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceOwnerInput(rawContext, contextSchema);
      const request = snapshotResourceOwnerInput(rawRequest, skillEvaluationTaskRequestSchema);
      const taskId = skillEvaluationTaskAdmissionSchema.shape.task_id.parse(rawTaskId);
      if (request.operation_id !== context.operation_id || !sameResourceScope(request.scope, context.task_scope)) throw new ResourceOwnerError("operation_conflict", "Evaluation differs from its original operation or scope");
      requireOwnerScope(context, request.resource_ref.scope);
      const parent = async () => {
        signal.throwIfAborted();
        await this.#verify(snapshotResourceOwnerInput(context, contextSchema), snapshotResourceOwnerInput(request, skillEvaluationTaskRequestSchema), signal);
        signal.throwIfAborted();
      };
      await parent();
      const record = await this.#readOriginal(request.operation_id, signal);
      const expected = { schema_version: 1, actor: context.actor, created_at: context.timestamp, request, task_id: taskId };
      if (!same(record.admission, expected)) throw new ResourceOwnerError("operation_conflict", "Evaluation task differs from its original admission");
      await this.#assertProject(request.scope, record.project_root, signal);
      const directory = await getExistingTaskDirectory(this.#options.tasksRoot, taskId);
      signal.throwIfAborted();
      if (!directory) throw new ResourceOwnerError("not_found", "Evaluation task directory is missing");
      const checkTask = async () => withDirectoryGuard(directory.path, async guard => {
        signal.throwIfAborted();
        const identity = guard.identityToken();
        const [claim, workspace, metadata, run] = await Promise.all([
          readAtomicJson(directory.path, "skill-evaluation-owner.json", value => ownershipRecordSchema.parse(value), identity),
          readAtomicJson(directory.path, "workspace.json", value => taskWorkspaceRecordSchema.parse(value), identity),
          readAtomicJson(directory.path, "metadata.json", value => taskMetadataSchema.parse(value), identity),
          readAtomicJson(directory.path, "run.json", () => true, identity),
        ]);
        signal.throwIfAborted();
        if (!same(claim, record) || !workspace || !metadata) throw new ResourceOwnerError("revision_conflict", "Evaluation task ownership is missing or changed");
        const scope = request.scope, admission = record.admission;
        if (workspace.task_id !== taskId || workspace.output_policy !== scope.kind || workspace.project_id !== (scope.kind === "project" ? scope.project_id : undefined) || workspace.created_at !== admission.created_at) throw new ResourceOwnerError("revision_conflict", "Evaluation workspace belongs to another owner");
        if (metadata.task_id !== taskId || metadata.created_at !== admission.created_at || metadata.config !== undefined || !same(metadata.input, { kind: "skill-evaluation", admission }) || metadata.status !== "pending" || metadata.result != null || metadata.completed_at != null || run !== undefined) throw new ResourceOwnerError("revision_conflict", "Evaluation task metadata or pipeline state changed");
        await guard.assertStable();
        signal.throwIfAborted();
      }, directory.identity);
      await checkTask();
      await parent();
      await this.#assertProject(request.scope, record.project_root, signal);
      if (!same(await this.#readOriginal(request.operation_id, signal), record)) throw new ResourceOwnerError("revision_conflict", "Evaluation original admission changed during verification");
      await checkTask();
      signal.throwIfAborted();
      return record.admission;
    });
  }
  /** The ordinary agent reader creates namespaces/quarantines files; authorization reads must do neither. */
  async #readOriginal(operationId: string, signal: AbortSignal): Promise<OwnershipRecord> {
    signal.throwIfAborted();
    const directory = await getExistingTasksRoot(join(this.#options.root, namespace));
    signal.throwIfAborted();
    if (!directory) throw new ResourceOwnerError("not_found", "Evaluation original admission is missing");
    return withDirectoryGuard(directory.path, async guard => {
      const name = recordFileName(operationId);
      const fence = async () => {
        signal.throwIfAborted();
        const files = await readdir(directory.path);
        await guard.assertStable();
        signal.throwIfAborted();
        if (files.some(file => file.startsWith(`${name}.`) && file.endsWith(".bad"))) throw new ResourceOwnerError("recovery_required", "Evaluation task has quarantined original admission");
      };
      await fence();
      const record = await readAtomicJson(directory.path, name, raw => {
        const envelope = z.object({ schema_version: z.literal(1), digest: sha256Schema, record: z.unknown() }).strict().parse(raw);
        if (createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex") !== envelope.digest) throw new ResourceOwnerError("recovery_required", "Evaluation original admission digest differs");
        const value = ownershipRecordSchema.parse(envelope.record);
        if (key(value) !== operationId) throw new ResourceOwnerError("operation_conflict", "Evaluation original admission key differs");
        return value;
      }, directory.identity);
      await fence();
      if (!record) throw new ResourceOwnerError("not_found", "Evaluation original admission is missing");
      return record;
    }, directory.identity);
  }
  ensure(rawContext: ResourceMutationContext, rawRequest: Parameters<SkillEvaluationTaskOwner["ensure"]>[1], signal: AbortSignal) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceOwnerInput(rawContext, contextSchema);
      const request = snapshotResourceOwnerInput(rawRequest, skillEvaluationTaskRequestSchema);
      signal.throwIfAborted();
      if (request.operation_id !== context.operation_id || !sameResourceScope(request.scope, context.task_scope)) throw new ResourceOwnerError("operation_conflict", "Evaluation differs from its original resource operation or task scope");
      requireOwnerScope(context, request.resource_ref.scope);
      const verify = async () => {
        signal.throwIfAborted();
        // The trusted verifier receives its own detached values, never the persisted binding's mutable objects.
        await this.#verify(snapshotResourceOwnerInput(context, contextSchema), snapshotResourceOwnerInput(request, skillEvaluationTaskRequestSchema), signal);
        signal.throwIfAborted();
      };
      await verify();
      const observedRoot = await this.#readProjectRoot(request.scope, signal);
      return withAgentRecordLease(this.#options.root, namespace, request.operation_id, async () => {
        signal.throwIfAborted();
        const directory = await agentRecordNamespaceReference(this.#options.root, namespace), name = recordFileName(request.operation_id);
        signal.throwIfAborted();
        if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new ResourceOwnerError("recovery_required", "Evaluation task has quarantined original admission");
        signal.throwIfAborted();
        let record = await readAgentRecord(this.#options.root, namespace, request.operation_id, value => ownershipRecordSchema.parse(value), key, directory.identity);
        signal.throwIfAborted();
        const binding = { schema_version: 1 as const, actor: context.actor, created_at: context.timestamp, request };
        if (record) {
          const { task_id: _task, ...previous } = record.admission;
          if (!same(previous, binding)) throw new ResourceOwnerError("operation_conflict", "Evaluation operation already belongs to another parent, source or authorization");
        } else {
          record = ownershipRecordSchema.parse({ admission: { ...binding, task_id: this.#options.ids.nextTaskId() }, project_root: observedRoot });
          await verify();
          await writeAgentRecord(this.#options.root, namespace, request.operation_id, record);
          signal.throwIfAborted();
        }
        const admitted = record.admission;
        await this.#assertProject(request.scope, record.project_root, signal);
        await this.#options.hooks?.afterAdmission?.();
        await verify();
        await this.#assertProject(request.scope, record.project_root, signal);
        await this.#claim(record, signal);
        if (await this.#tasks.loadRun(admitted.task_id)) throw new ResourceOwnerError("revision_conflict", "Evaluation task cannot adopt a pipeline run");
        signal.throwIfAborted();
        const scope = request.scope;
        const expected = taskWorkspaceRecordSchema.parse({ schema_version: 1, task_id: admitted.task_id, display_title: "Skill 评估", created_at: admitted.created_at, updated_at: admitted.created_at, output_policy: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}) });
        const previousWorkspace = await this.#workspaces.load(admitted.task_id);
        signal.throwIfAborted();
        if (!previousWorkspace) {
          try { await this.#workspaces.create(expected); }
          catch { signal.throwIfAborted(); if (!await this.#workspaces.load(admitted.task_id)) throw new ResourceOwnerError("recovery_required", "Evaluation workspace creation needs recovery"); }
        }
        signal.throwIfAborted();
        const workspace = await this.#workspaces.load(admitted.task_id);
        signal.throwIfAborted();
        if (!workspace || workspace.task_id !== expected.task_id || workspace.project_id !== expected.project_id || workspace.output_policy !== expected.output_policy || workspace.created_at !== expected.created_at) throw new ResourceOwnerError("revision_conflict", "Evaluation workspace belongs to another owner");
        const metadata = taskMetadataSchema.parse({ task_id: admitted.task_id, status: "pending", created_at: admitted.created_at, input: { kind: "skill-evaluation", admission: admitted } });
        const admission = admitted;
        await withProcessTaskLock(this.#options.tasksRoot, admitted.task_id, async () => {
          signal.throwIfAborted();
          const taskDirectory = await ensureTaskDirectory(this.#options.tasksRoot, admission.task_id);
          signal.throwIfAborted();
          await writeAtomicCanonicalJsonIfAbsent(taskDirectory.path, "metadata.json", metadata, taskDirectory.identity);
          signal.throwIfAborted();
          const actual = await readCreateOnlyAtomicJson(taskDirectory.path, "metadata.json", value => taskMetadataSchema.parse(value), taskDirectory.identity);
          signal.throwIfAborted();
          if (!actual || actual.task_id !== admission.task_id || actual.created_at !== admission.created_at || actual.config !== undefined || !same(actual.input, metadata.input) || actual.status !== "pending" || actual.result != null || actual.completed_at != null) throw new ResourceOwnerError("revision_conflict", "Evaluation metadata belongs to another task operation or terminal state");
        });
        signal.throwIfAborted();
        if (await this.#tasks.loadRun(admitted.task_id)) throw new ResourceOwnerError("revision_conflict", "Evaluation task cannot adopt a pipeline run");
        signal.throwIfAborted();
        await verify();
        await this.#assertProject(scope, record.project_root, signal);
        return admitted;
      });
    });
  }
  async #claim(record: OwnershipRecord, signal: AbortSignal): Promise<void> {
    const admission = record.admission;
    await withProcessTaskLock(this.#options.tasksRoot, admission.task_id, async () => {
      signal.throwIfAborted();
      await ensureTasksRoot(this.#options.tasksRoot);
      signal.throwIfAborted();
      const directory = await ensureTaskDirectory(this.#options.tasksRoot, admission.task_id);
      signal.throwIfAborted();
      const claim = await readCreateOnlyAtomicJson(directory.path, "skill-evaluation-owner.json", value => ownershipRecordSchema.parse(value), directory.identity);
      signal.throwIfAborted();
      if (claim) {
        if (!same(claim, record)) throw new ResourceOwnerError("revision_conflict", "Task is claimed by another evaluation");
        return;
      }
      await withDirectoryGuard(directory.path, async guard => {
        await guard.assertStable();
        signal.throwIfAborted();
        const files = await readdir(directory.path);
        await guard.assertStable();
        signal.throwIfAborted();
        if (files.length) throw new ResourceOwnerError("revision_conflict", "Generated evaluation task ID is already occupied");
      }, directory.identity);
      signal.throwIfAborted();
      await writeAtomicCanonicalJsonIfAbsent(directory.path, "skill-evaluation-owner.json", record, directory.identity);
      signal.throwIfAborted();
      const actual = await readCreateOnlyAtomicJson(directory.path, "skill-evaluation-owner.json", value => ownershipRecordSchema.parse(value), directory.identity);
      signal.throwIfAborted();
      if (!same(actual, record)) throw new ResourceOwnerError("revision_conflict", "Evaluation task claim was replaced");
    });
  }
  async #assertProject(scope: ResourceScope, expected: ProjectRoot, signal: AbortSignal): Promise<void> {
    const actual = await this.#readProjectRoot(scope, signal);
    signal.throwIfAborted();
    if (!same(actual, expected)) throw new ResourceOwnerError("scope_denied", "Evaluation project differs from its original directory identity");
  }
  async #readProjectRoot(scope: ResourceScope, signal: AbortSignal): Promise<ProjectRoot> {
    signal.throwIfAborted();
    if (scope.kind === "global") return null;
    const project = await this.#options.projects.get(scope.project_id);
    signal.throwIfAborted();
    if (!project) throw new ResourceOwnerError("not_found", "Evaluation project is no longer registered");
    return withDirectoryGuard(project.root_path, async guard => {
      await guard.assertStable();
      signal.throwIfAborted();
      const identity = projectRootSchema.parse(guard.identityToken());
      if (identity.realPath !== project.root_path) throw new ResourceOwnerError("scope_denied", "Evaluation project directory is not canonical");
      return identity;
    });
  }
}
