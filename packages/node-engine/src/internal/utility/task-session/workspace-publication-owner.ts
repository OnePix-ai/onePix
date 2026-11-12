import { assertCreationAdmissionNotCancelled } from "./creation-cancellation.js";
import { creationAdmissionIdentity, creationAdmissionAuthorization } from "@onepix/agent-contracts";
import { canonicalCreationValue } from "@onepix/application";
import { createHash } from "node:crypto";
import { creationAdmissionSchema } from "@onepix/agent-contracts";
import { pipelineRequestSchema, taskIdSchema, taskRunSchema, taskWorkspaceRecordSchema, taskOwnershipScope, type TaskWorkspaceRecordV1 } from "@onepix/domain";
import { FileCreationJournalStore, FileCreationAdmissionStore, FileCreationSessionStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FsTaskStore, FsTaskWorkspaceStore } from "@onepix/persistence";

export interface WorkspacePublicationOwner {
  readonly output_owner_task_id: string;
  readonly workspace: TaskWorkspaceRecordV1;
  readonly expected_root_identity?: string;
  readonly expected_root_revision?: number;
}
interface Dependencies {
  series?:{resolve(admission:import("@onepix/agent-contracts").CreationAdmissionV2,workspace:TaskWorkspaceRecordV1):Promise<WorkspacePublicationOwner|undefined>};
  assets?: { resolve(taskId: string): Promise<WorkspacePublicationOwner | undefined> };
  tasks: Pick<FsTaskStore, "loadRun">;
  metadata: Pick<FileTaskSessionStore, "get">;
  workspaces: Pick<FsTaskWorkspaceStore, "load">;
  admissions: Pick<FileCreationAdmissionStore, "get">;
  sessions: Pick<FileCreationSessionStore, "get" | "getDocument">;
  owners: Pick<FileWorkspaceOwnerStore, "get">;
  journal: Pick<FileCreationJournalStore, "visit">;
}
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

/** Publication consumes only immutable original run provenance, never session latest-run state. */
export async function resolveWorkspacePublicationOwner(rawTaskId: string, dependencies: Dependencies, mode: "publish" | "reconcile" = "publish"): Promise<WorkspacePublicationOwner> {
  const taskId = taskIdSchema.parse(rawTaskId);
  const reconciling = mode === "reconcile";
  if (!reconciling) {
    const assetOwner = await dependencies.assets?.resolve(taskId);
    if (assetOwner) return assetOwner;
  }
  const run = taskRunSchema.parse(await dependencies.tasks.loadRun(taskId));
  const retainedFailure = reconciling && run.status === "failed" && run.error?.code === "WORKFLOW_FAILED" && run.error.retryable === false;
  if (run.task_id !== taskId || (run.status !== "completed" && !retainedFailure && (reconciling || run.status !== "running"))) throw Error("workspace_publication_run_invalid");
  const workspace = taskWorkspaceRecordSchema.parse(await dependencies.workspaces.load(taskId));
  if (workspace.task_id !== taskId) throw Error("workspace_publication_workspace_invalid");
  if (!run.origin) throw Error("workspace_publication_origin_missing");
  if (run.origin.kind === "standalone") {
    if (reconciling) throw Error("workspace_publication_admission_invalid");
    return { output_owner_task_id: taskId, workspace };
  }
  const raw = await dependencies.admissions.get(run.origin.operation_id);
  if (!raw) throw Error("workspace_publication_admission_missing");
  const admission = creationAdmissionSchema.parse(raw);
  const { identity_digest, input_digest } = admission;
  if (admission.operation_id !== run.origin.operation_id || admission.task_session_id !== run.origin.task_session_id || admission.task_id !== taskId ||
      hash(admission.request) !== input_digest || hash(creationAdmissionIdentity(admission)) !== identity_digest || "kind" in admission.request) throw Error("workspace_publication_admission_invalid");
  const request = pipelineRequestSchema.parse(admission.request);
  if (request.pipeline_id !== run.pipeline_id || request.pipeline_version !== run.pipeline_version || taskOwnershipScope(workspace).kind !== admission.scope || workspace.project_id !== admission.project_id) throw Error("workspace_publication_admission_invalid");
  if (reconciling && (admission.source.kind !== "series_child" || !admission.series_parent || !admission.provider_snapshot || request.pipeline_id !== "short-drama" || admission.scope !== "project" || workspace.output_policy !== "project")) throw Error("workspace_publication_admission_invalid");
  const metadata = await dependencies.metadata.get(admission.task_session_id);
  if (!metadata || metadata.task_session_id !== admission.task_session_id || metadata.project_id !== admission.project_id || metadata.output_policy !== workspace.output_policy) throw Error("workspace_publication_destination_invalid");
  const [state, snapshot] = await Promise.all([dependencies.sessions.get(admission.task_session_id), dependencies.sessions.getDocument(admission.task_session_id, admission.document.revision)]);
  const operation = state?.operations.find(value => value.id === admission.operation_id);
  const operationStatuses = retainedFailure ? ["dispatched", "running", "unknown", "failed"] : reconciling ? ["dispatched", "running", "succeeded"] : ["dispatched", "running", "unknown", "succeeded"];
  if (!state || !snapshot || !same(snapshot, admission.document) || state.session.scope !== admission.scope || state.session.project_id !== admission.project_id ||
      !operation?.dispatched_at || operation.provider_id !== "desktop_pipeline" || !operationStatuses.includes(operation.status) || operation.cancel_requested_at ||
      reconciling && operation.provider_receipt !== taskId ||
      operation.input_digest !== admission.input_digest || admission.source.kind === "stage" && operation.admission_digest !== admission.identity_digest || operation.document_revision !== admission.document.revision || operation.input_revision !== admission.input_revision || operation.capability !== request.pipeline_id ||
      !same(operation.resource_versions, admission.document.resource_bindings) || !same(operation.authorization, creationAdmissionAuthorization(admission))) throw Error("workspace_publication_operation_invalid");
  // CreationController persists this original notice before updating operations.
  // Its stable ID is the same cancellation evidence checked by CreationEntry.
  const cancellationId = `control_${hash(`cancel_${hash(taskId).slice(0, 40)}`)}`;
  await dependencies.journal.visit(admission.task_session_id, event => {
    if (event.payload.type === "control.notice" && (event.event_id === cancellationId)) throw Error("workspace_publication_cancelled");
  });
  if (reconciling || admission.source.kind === "stage") await assertCreationAdmissionNotCancelled(admission, dependencies.journal);
  const series = await dependencies.series?.resolve(admission, workspace);
  if (reconciling && (!series || series.output_owner_task_id !== taskId || series.workspace.task_id !== taskId || series.workspace.output_policy !== "project" || series.workspace.project_id !== admission.project_id)) throw Error("workspace_publication_owner_invalid");
  if (series) return series;
  const ref = admission.workspace_output_owner;
  if (!ref) return { output_owner_task_id: taskId, workspace };
  const owner = await dependencies.owners.get(ref.task_session_id);
  if (!owner || owner.revoked || ref.task_session_id !== admission.task_session_id || owner.task_id !== ref.task_id || owner.original_sha256 !== ref.original_sha256 ||
      owner.scope.kind !== admission.scope || (owner.scope.kind === "project" ? owner.scope.project_id : undefined) !== admission.project_id) throw Error("workspace_publication_owner_invalid");
  const ownerWorkspace = taskWorkspaceRecordSchema.parse(await dependencies.workspaces.load(owner.task_id));
  if (ownerWorkspace.task_id !== owner.task_id || taskOwnershipScope(ownerWorkspace).kind !== admission.scope || ownerWorkspace.project_id !== admission.project_id ||
      ownerWorkspace.output_policy !== (owner.source === "initialization" ? admission.scope : metadata.output_policy)) throw Error("workspace_publication_owner_invalid");
  // The source owner authenticates project reads. A separately selected
  // global destination uses the run's immutable destination and publisher fences.
  if (owner.scope.kind !== workspace.output_policy) {
    return { output_owner_task_id: owner.task_id, workspace: { ...workspace, task_id: owner.task_id } };
  }
  return { output_owner_task_id: owner.task_id, workspace: ownerWorkspace, expected_root_identity: owner.root_identity, expected_root_revision: owner.root_revision };
}
export class WorkspacePublicationOwnerResolver {
  readonly #dependencies: Dependencies;
  constructor(options: { root: string; tasksRoot: string; series?:Dependencies["series"]; assets?: { resolve(taskId: string): Promise<WorkspacePublicationOwner | undefined> } }) {
    this.#dependencies = { ...(options.series?{series:options.series}:{}),...(options.assets ? { assets: options.assets } : {}), journal: new FileCreationJournalStore(options.root), tasks: new FsTaskStore(options.tasksRoot), metadata: new FileTaskSessionStore(options.root), workspaces: new FsTaskWorkspaceStore(options.tasksRoot), admissions: new FileCreationAdmissionStore(options.root), sessions: new FileCreationSessionStore(options.root), owners: new FileWorkspaceOwnerStore(options.root) };
  }
  resolve(taskId: string): Promise<WorkspacePublicationOwner> { return resolveWorkspacePublicationOwner(taskId, this.#dependencies); }
  resolveReconciliation(taskId: string): Promise<WorkspacePublicationOwner> { return resolveWorkspacePublicationOwner(taskId, this.#dependencies, "reconcile"); }
}
