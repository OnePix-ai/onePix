import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRefSchema, resourceScopeSchema, taskMetadataSchema, taskWorkspaceRecordSchema, type ResourceScope } from "@onepix/domain";
import { requireOwnerScope, ResourceOwnerError, resourceOwnerResult, snapshotResourceOwnerInput, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { stylePreviewTaskAdmissionSchema, stylePreviewTaskRequestSchema, type StylePreviewTaskAdmission } from "@onepix/library-management";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { getExistingTaskDirectory, ensureTaskDirectory, ensureTasksRoot, readCreateOnlyAtomicJson, withDirectoryGuard, writeAtomicCanonicalJson, writeAtomicCanonicalJsonIfAbsent } from "./atomic-json.js";
import type { ProjectRepository } from "./project-repository.js";
import { FsTaskStore } from "./task-store.js";
import { FsTaskWorkspaceStore } from "./task-workspace-store.js";
import { withProcessTaskLock } from "./task-lock.js";

const namespace = "style-preview-operations-v1";
const contextSchema = z.object({ actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema, allow_global: z.boolean(), allow_global_write: z.boolean().optional(), operation_id: resourceOperationIdSchema, timestamp: isoDateTimeSchema }).strict();
const key = (value: Pick<StylePreviewTaskAdmission, "scope" | "operation_id">) => canonicalAgentJson({ scope: value.scope, operation_id: value.operation_id });

export interface FileStylePreviewTaskOwnerOptions {
  readonly root: string;
  readonly tasksRoot: string;
  readonly projects: Pick<ProjectRepository, "get">;
  readonly ids: { nextTaskId(): string };
  readonly hooks?: { readonly afterAdmission?: () => Promise<void> };
}

/** Persists operation admission and actual task ownership before any renderer grants or artifacts. */
export class FileStylePreviewTaskOwner {
  readonly #options: FileStylePreviewTaskOwnerOptions;
  readonly #tasks: FsTaskStore;
  readonly #workspaces: FsTaskWorkspaceStore;
  constructor(options: FileStylePreviewTaskOwnerOptions) {
    this.#options = { ...options };
    this.#tasks = new FsTaskStore(options.tasksRoot);
    this.#workspaces = new FsTaskWorkspaceStore(options.tasksRoot);
  }
  ensure(rawContext: ResourceMutationContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceOwnerInput(rawContext, contextSchema);
      const request = snapshotResourceOwnerInput(rawRequest, stylePreviewTaskRequestSchema);
      const scope = request.style.scope;
      requireOwnerScope(context, scope);
      await this.#assertProject(scope);
      const identifier = key({ scope, operation_id: context.operation_id });
      return withAgentRecordLease(this.#options.root, namespace, identifier, async () => {
        let admitted = await readAgentRecord(this.#options.root, namespace, identifier, value => stylePreviewTaskAdmissionSchema.parse(value), key);
        const binding = { schema_version: 1 as const, operation_id: context.operation_id, actor: context.actor, scope, created_at: context.timestamp, request };
        if (admitted) {
          const { task_id: _task, ...previous } = admitted;
          if (canonicalAgentJson(previous) !== canonicalAgentJson(binding)) throw new ResourceOwnerError("operation_conflict", "Style preview operation is already bound to another source, scene or authorization");
        } else {
          admitted = stylePreviewTaskAdmissionSchema.parse({ ...binding, task_id: this.#options.ids.nextTaskId() });
          await writeAgentRecord(this.#options.root, namespace, identifier, admitted);
        }
        await this.#options.hooks?.afterAdmission?.();
        await this.#claim(admitted);
        const expectedWorkspace = taskWorkspaceRecordSchema.parse({
          schema_version: 1, task_id: admitted.task_id, display_title: "样式预览", created_at: admitted.created_at, updated_at: admitted.created_at,
          output_policy: scope.kind === "project" ? "project" : "global", ...(scope.kind === "project" ? { project_id: scope.project_id } : {}),
        });
        if (!await this.#workspaces.load(admitted.task_id)) {
          try { await this.#workspaces.create(expectedWorkspace); }
          catch { if (!await this.#workspaces.load(admitted.task_id)) throw new ResourceOwnerError("recovery_required", "Style preview workspace creation needs recovery"); }
        }
        const workspace = await this.#workspaces.load(admitted.task_id);
        if (!workspace || workspace.project_id !== expectedWorkspace.project_id || workspace.output_policy !== expectedWorkspace.output_policy || workspace.created_at !== expectedWorkspace.created_at) {
          throw new ResourceOwnerError("revision_conflict", "Style preview task workspace belongs to another owner");
        }
        const metadata = taskMetadataSchema.parse({ task_id: admitted.task_id, status: "pending", created_at: admitted.created_at, input: { kind: "style-preview", admission: admitted } });
        await withProcessTaskLock(this.#options.tasksRoot, admitted.task_id, async () => {
          const directory = await ensureTaskDirectory(this.#options.tasksRoot, admitted.task_id);
          await writeAtomicCanonicalJsonIfAbsent(directory.path, "metadata.json", metadata, directory.identity);
          const actual = await readCreateOnlyAtomicJson(directory.path, "metadata.json", value => taskMetadataSchema.parse(value), directory.identity);
          if (!actual || actual.task_id !== admitted.task_id || actual.created_at !== admitted.created_at || actual.config !== undefined || canonicalAgentJson(actual.input) !== canonicalAgentJson(metadata.input)) {
            throw new ResourceOwnerError("revision_conflict", "Style preview metadata belongs to another task operation");
          }
        });
        if (await this.#tasks.loadRun(admitted.task_id)) throw new ResourceOwnerError("revision_conflict", "Style preview task cannot adopt an existing pipeline run");
        await this.#assertProject(scope);
        return admitted;
      });
    });
  }
  /** Recovery checks the original claim and directory; it never allocates or repairs task state. */
  verify(rawContext: ResourceMutationContext, expectedDirectoryDigest?: string) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceOwnerInput(rawContext, contextSchema);
      const identifier = key({ scope: context.task_scope, operation_id: context.operation_id });
      const admission = await readAgentRecord(this.#options.root, namespace, identifier, value => stylePreviewTaskAdmissionSchema.parse(value), key);
      if (!admission || admission.operation_id !== context.operation_id || admission.actor !== context.actor || admission.created_at !== context.timestamp) throw new ResourceOwnerError("recovery_required", "Original style preview admission is unavailable");
      requireOwnerScope(context, admission.scope); await this.#assertProject(admission.scope);
      return withProcessTaskLock(this.#options.tasksRoot, admission.task_id, async () => {
        const directory = await getExistingTaskDirectory(this.#options.tasksRoot, admission.task_id);
        if (!directory) throw new ResourceOwnerError("recovery_required", "Original style preview directory is unavailable");
        return withDirectoryGuard(directory.path, async guard => {
          await guard.assertStable();
          const stat = await lstat(directory.path), resolved = await realpath(directory.path);
          const directory_digest = createHash("sha256").update(canonicalAgentJson({ path: resolved, dev: stat.dev, ino: stat.ino })).digest("hex");
          if (expectedDirectoryDigest && directory_digest !== expectedDirectoryDigest) throw new ResourceOwnerError("recovery_required", "Original style preview directory was replaced");
          const claim = await readCreateOnlyAtomicJson(directory.path, "style-preview-owner.json", value => stylePreviewTaskAdmissionSchema.parse(value), directory.identity);
          const workspace = await readCreateOnlyAtomicJson(directory.path, "workspace.json", value => taskWorkspaceRecordSchema.parse(value), directory.identity);
          const metadata = await readCreateOnlyAtomicJson(directory.path, "metadata.json", value => taskMetadataSchema.parse(value), directory.identity);
          if (!claim || canonicalAgentJson(claim) !== canonicalAgentJson(admission) || !workspace || workspace.task_id !== admission.task_id || workspace.created_at !== admission.created_at || workspace.output_policy !== admission.scope.kind || workspace.project_id !== (admission.scope.kind === "project" ? admission.scope.project_id : undefined) || !metadata || metadata.task_id !== admission.task_id || metadata.created_at !== admission.created_at || metadata.config !== undefined || canonicalAgentJson(metadata.input) !== canonicalAgentJson({ kind: "style-preview", admission }) || await this.#tasks.loadRun(admission.task_id)) throw new ResourceOwnerError("recovery_required", "Original style preview task ownership is unavailable");
          await guard.assertStable();
          return { admission, directory_digest };
        }, directory.identity);
      });
    });
  }
  /** Host calls only after the common media service verified and published the complete preview. */
  complete(rawContext: ResourceMutationContext, rawAdmission: unknown, rawManifest: unknown, rawCompletedAt: string, recoveryDirectoryDigest?: string) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceOwnerInput(rawContext, contextSchema);
      const admission = snapshotResourceOwnerInput(rawAdmission, stylePreviewTaskAdmissionSchema);
      const manifest = snapshotResourceOwnerInput(rawManifest, resourceRefSchema);
      const completedAt = isoDateTimeSchema.parse(rawCompletedAt);
      requireOwnerScope(context, admission.scope);
      if (context.operation_id !== admission.operation_id || context.actor !== admission.actor || context.timestamp !== admission.created_at || manifest.task_id !== admission.task_id || Date.parse(completedAt) < Date.parse(admission.created_at)) {
        throw new ResourceOwnerError("operation_conflict", "Preview completion differs from its original operation");
      }
      const identifier = key(admission);
      const original = await readAgentRecord(this.#options.root, namespace, identifier, value => stylePreviewTaskAdmissionSchema.parse(value), key);
      if (!original || canonicalAgentJson(original) !== canonicalAgentJson(admission)) throw new ResourceOwnerError("operation_conflict", "Preview completion has no matching original admission");
      if (recoveryDirectoryDigest) unwrapResource(await this.verify(context, recoveryDirectoryDigest));
      else unwrapResource(await this.ensure(context, admission.request));
      return withAgentRecordLease(this.#options.root, namespace, identifier, () => withProcessTaskLock(this.#options.tasksRoot, admission.task_id, async () => {
        const directory = recoveryDirectoryDigest ? await getExistingTaskDirectory(this.#options.tasksRoot, admission.task_id) : await ensureTaskDirectory(this.#options.tasksRoot, admission.task_id);
        if (!directory) throw new ResourceOwnerError("recovery_required", "Original style preview directory is unavailable");
        if (recoveryDirectoryDigest) {
          const stat = await lstat(directory.path), path = await realpath(directory.path);
          if (createHash("sha256").update(canonicalAgentJson({ path, dev: stat.dev, ino: stat.ino })).digest("hex") !== recoveryDirectoryDigest) throw new ResourceOwnerError("recovery_required", "Original style preview directory was replaced");
        }
        const actual = await readCreateOnlyAtomicJson(directory.path, "metadata.json", value => taskMetadataSchema.parse(value), directory.identity);
        const input = { kind: "style-preview", admission }, result = { manifest_ref: manifest };
        if (!actual || actual.task_id !== admission.task_id || actual.created_at !== admission.created_at || actual.config !== undefined || canonicalAgentJson(actual.input) !== canonicalAgentJson(input) || await this.#tasks.loadRun(admission.task_id)) {
          throw new ResourceOwnerError("revision_conflict", "Preview completion cannot replace another task owner");
        }
        if (actual.status === "completed") {
          if (canonicalAgentJson(actual.result) !== canonicalAgentJson(result) || !actual.completed_at) throw new ResourceOwnerError("revision_conflict", "Preview already completed with another manifest");
          return actual;
        }
        if (actual.status !== "pending" || actual.result != null || actual.completed_at != null) throw new ResourceOwnerError("revision_conflict", "Preview metadata has a conflicting terminal state");
        const completed = taskMetadataSchema.parse({ ...actual, status: "completed", result, completed_at: completedAt });
        await writeAtomicCanonicalJson(directory.path, "metadata.json", completed, directory.identity);
        return completed;
      }));
    });
  }
  async #claim(admission: StylePreviewTaskAdmission): Promise<void> {
    await withProcessTaskLock(this.#options.tasksRoot, admission.task_id, async () => {
      await ensureTasksRoot(this.#options.tasksRoot);
      const directory = await ensureTaskDirectory(this.#options.tasksRoot, admission.task_id);
      const claim = await readCreateOnlyAtomicJson(directory.path, "style-preview-owner.json", value => stylePreviewTaskAdmissionSchema.parse(value), directory.identity);
      if (claim) {
        if (canonicalAgentJson(claim) !== canonicalAgentJson(admission)) throw new ResourceOwnerError("revision_conflict", "Task is claimed by another style preview operation");
        return;
      }
      await withDirectoryGuard(directory.path, async guard => {
        await guard.assertStable();
        const files = await readdir(directory.path);
        await guard.assertStable();
        if (files.length) throw new ResourceOwnerError("revision_conflict", "Generated style preview task ID is already occupied");
      }, directory.identity);
      await writeAtomicCanonicalJsonIfAbsent(directory.path, "style-preview-owner.json", admission, directory.identity);
      const actual = await readCreateOnlyAtomicJson(directory.path, "style-preview-owner.json", value => stylePreviewTaskAdmissionSchema.parse(value), directory.identity);
      if (canonicalAgentJson(actual) !== canonicalAgentJson(admission)) throw new ResourceOwnerError("revision_conflict", "Style preview task claim was replaced");
    });
  }
  async #assertProject(scope: ResourceScope): Promise<void> {
    if (scope.kind === "global") return;
    const project = await this.#options.projects.get(scope.project_id);
    if (!project) throw new ResourceOwnerError("not_found", "Style preview project is no longer registered");
    const stat = await lstat(project.root_path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(project.root_path) !== project.root_path) {
      throw new ResourceOwnerError("scope_denied", "Style preview project directory is unavailable");
    }
  }
}
