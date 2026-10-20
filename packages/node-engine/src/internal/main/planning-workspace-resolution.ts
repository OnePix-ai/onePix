import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { assetRootBindingSchema, assetVersionRefSchema, sameResourceScope, sha256Schema, type AssetPublicationV1, type AssetVersionRefV1, type TaskWorkspaceRecordV1 } from "@onepix/domain";
import type { AssetAdoptionRequestV1 } from "@onepix/application";
import { canonicalCreationValue } from "@onepix/application";
import type { PlanningAttachmentOwnerV1 } from "@onepix/agent-contracts";
import type { ProjectRepository } from "@onepix/persistence";
import type { ResourceScope, TaskSessionId, TaskSessionV1 } from "@onepix/domain";
import type { PlanningDraftRequest } from "./agent-document-import-service.js";
interface Dependencies {
  readonly globalWorkspaceRoot: string;
  readonly projects: Pick<ProjectRepository, "get">;
  readonly tasks: {
    // A fresh canonical metadata read; rendering a task detail is not an ownership prerequisite.
    get(taskSessionId: TaskSessionId): Promise<Pick<TaskSessionV1, "task_session_id" | "project_id"> | undefined>;
  };
}

/** Scope is authenticated from retained host roots and actual task records, never a renderer hash. */
export async function resolvePlanningWorkspace(dependencies: Dependencies, request: PlanningDraftRequest | PlanningAttachmentOwnerV1, signal: AbortSignal): Promise<Pick<PlanningAttachmentOwnerV1, "scope" | "workspace_digest" | "task_session_id">> {
  const projectId = "workspace" in request ? request.workspace.project_id : request.scope.kind === "project" ? request.scope.project_id : undefined;
  const scope: ResourceScope = projectId ? {
    kind: "project",
    project_id: projectId
  } : {
    kind: "global"
  };
  const taskId = request.task_session_id;
  const readRoot = async () => {
    signal.throwIfAborted();
    const project = projectId ? await dependencies.projects.get(projectId) : undefined;
    if (projectId && !project) throw Error("planning_attachment_workspace_denied");
    const root = project?.root_path ?? dependencies.globalWorkspaceRoot;
    if (!isAbsolute(root) || normalize(root) !== root) {
      throw Error("planning_attachment_workspace_denied");
    }
    const identity = await lstat(root, {
      bigint: true
    });
    if (!identity.isDirectory() || identity.isSymbolicLink() || (await realpath(root)) !== root) {
      throw Error("planning_attachment_workspace_denied");
    }
    signal.throwIfAborted();
    return {
      scope,
      root,
      dev: identity.dev.toString(10),
      ino: identity.ino.toString(10),
      ...(project ? {
        project_created_at: project.created_at
      } : {}),
      domain: taskId ? "task" : "standalone",
      ...(taskId ? {
        task_session_id: taskId
      } : {})
    };
  };
  const before = await readRoot();
  const checkTask = async () => {
    if (!taskId) return;
    signal.throwIfAborted();
    const task = await dependencies.tasks.get(taskId);
    signal.throwIfAborted();
    if (!task || task.task_session_id !== taskId || task.project_id !== projectId) {
      throw Error("planning_attachment_workspace_denied");
    }
    signal.throwIfAborted();
  };
  await checkTask();
  const after = await readRoot();
  await checkTask();
  const final = await readRoot();
  if (canonicalCreationValue(before) !== canonicalCreationValue(after) || canonicalCreationValue(before) !== canonicalCreationValue(final)) {
    throw Error("planning_attachment_workspace_changed");
  }
  return {
    scope,
    workspace_digest: createHash("sha256").update(canonicalCreationValue(before)).digest("hex"),
    ...(taskId ? {
      task_session_id: taskId
    } : {})
  };
}

interface AssetSourceScopeProof {
 readonly version: AssetVersionRefV1;
 readonly root_binding: AssetPublicationV1["root_binding"];
 readonly authorization_digest: string;
}
interface AssetTargetScopeProof {
 readonly target_task_id: string;
 readonly target_work: AssetAdoptionRequestV1["target_work"];
 readonly target_scope: ResourceScope;
 readonly root_binding: AssetPublicationV1["root_binding"];
 readonly admission_digest: string;
}
/** Main-owned permission resolvers read original actions/grants. Utility supplies no proof or path. */
export async function resolveAssetAdoptionScopes(options: {
 readonly source: { authorize(version: AssetVersionRefV1, signal: AbortSignal): Promise<AssetSourceScopeProof> };
 readonly target: { authorize(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetTargetScopeProof> };
 readonly workspaces: { load(taskId: string): Promise<TaskWorkspaceRecordV1 | undefined> };
 readonly files: { workspaceRoot(scope: ResourceScope): Promise<{ root_identity: string; revision: number }> };
}, request: AssetAdoptionRequestV1, signal: AbortSignal) {
 signal.throwIfAborted();
 const source = await options.source.authorize(request.version, signal), target = await options.target.authorize(request, signal);
 assetVersionRefSchema.parse(source.version); assetRootBindingSchema.parse(source.root_binding); assetRootBindingSchema.parse(target.root_binding);
 sha256Schema.parse(source.authorization_digest); sha256Schema.parse(target.admission_digest);
 if (canonicalCreationValue(source.version) !== canonicalCreationValue(request.version) || !sameResourceScope(source.root_binding.scope, request.version.scope)) throw Error("asset_source_scope_denied");
 const checkTarget = async () => {
  const workspace = await options.workspaces.load(request.target_task_id);
  const scope: ResourceScope = workspace?.project_id ? { kind: "project", project_id: workspace.project_id } : { kind: "global" };
  if (!workspace || workspace.task_id !== request.target_task_id || !sameResourceScope(scope, request.target_scope) || !sameResourceScope(target.target_scope, request.target_scope) || !sameResourceScope(target.root_binding.scope, request.target_scope) || target.target_task_id !== request.target_task_id || canonicalCreationValue(target.target_work) !== canonicalCreationValue(request.target_work)) throw Error("asset_target_scope_denied");
 };
 await checkTarget();
 for (let round = 0; round < 2; round++) for (const binding of [source.root_binding, target.root_binding]) {
  signal.throwIfAborted(); const root = await options.files.workspaceRoot(binding.scope);
  if (root.root_identity !== binding.identity || root.revision !== binding.revision) throw Error("asset_scope_root_changed");
 }
 await checkTarget(); signal.throwIfAborted();
 return { source, target };
}

/** Rebinding resolves only the already authorized scope; client input never selects a path or identity. */
export async function resolveAssetRootRebind(options: {
 readonly authorize: (version: AssetVersionRefV1, signal: AbortSignal) => Promise<AssetPublicationV1["root_binding"]>;
 readonly files: { workspaceRoot(scope: ResourceScope): Promise<{root_identity: string; revision: number}> };
}, version: AssetVersionRefV1, signal: AbortSignal) {
 const ref = assetVersionRefSchema.parse(version), original = assetRootBindingSchema.parse(await options.authorize(ref, signal));
 if (!sameResourceScope(original.scope, ref.scope)) throw Error("asset_root_rebind_denied");
 signal.throwIfAborted(); const before = await options.files.workspaceRoot(ref.scope);
 await options.authorize(ref, signal); const after = await options.files.workspaceRoot(ref.scope);
 if (canonicalCreationValue(before) !== canonicalCreationValue(after)) throw Error("asset_root_rebind_changed");
 signal.throwIfAborted(); return assetRootBindingSchema.parse({...original, identity:before.root_identity, revision:before.revision});
}
