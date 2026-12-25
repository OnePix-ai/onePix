import type { CreationCliHost } from "@onepix/agent-execution";
import { FsAgentBatchAdmissionStore } from "@onepix/persistence";
import type { createNodeCreationHost } from "./host.js";
import type { createCliProductionPorts } from "./cli-production.js";
import type { createCliWorkspace } from "./cli-workspace.js";
import { checkDirectReplay } from "./cli-recovery.js";
import { createDirectEpisodes, episodeInputDigest } from "./cli-episodes.js";

type Host = Awaited<ReturnType<typeof createNodeCreationHost>>;
type ObserveResult = Awaited<ReturnType<CreationCliHost["execute"]>>;

/** Use the same direct submission, project binding and status projections as one image-to-video request. */
export function createEpisodeHost(
  host:Host, batchesRoot:string, workspace:ReturnType<typeof createCliWorkspace>,
  production:()=>ReturnType<typeof createCliProductionPorts>, readStatus:(id:string)=>Promise<ObserveResult>,
) {
  const store=new FsAgentBatchAdmissionStore(batchesRoot);
  const taskExists=async (id:string)=>!!await host.creationEntry.originalAdmission(id)
    || !!await host.taskWorkspaceStore.load(id);
  return createDirectEpisodes({
    store:{
      getEpisodes:id=>store.getEpisodes(id),
      listEpisodes:()=>store.listEpisodes(),
      async saveEpisodes(batch,signal) {
        // Batch records and direct workspaces live in separate directories but
        // share a CLI task ID. Hold the same native lease only for admission.
        const owner=host.creationEntry.dependencies.ownership;
        if (!owner) throw Error("execution_owner_unavailable");
        await owner.withTask(batch.batch_id,signal,async active=>{
          if (await taskExists(batch.batch_id)) throw Object.assign(Error("batch_task_conflict"),{code:"IDENTITY_CONFLICT"});
          active.throwIfAborted();
          await owner.admission().verify();
          await store.saveEpisodes(batch);
        });
      },
    },
    snapshotId() {
      const lease = host.providerHost.retainCurrent();
      try { return lease.snapshot_id; } finally { lease.release(); }
    },
    async assertWorkspace(project,batch) {
      return !!await host.projectRepository.get(project) && !await taskExists(batch);
    },
    async verifyLocked(ref,project,signal) {
      try {
        if ("kind" in ref) return await host.frameCuts.verifySource(ref,{output_policy:"project",project_id:project},signal);
        const owner = await host.taskWorkspaceStore.load(ref.task_id);
        if (owner?.project_id !== project || owner.output_policy !== "project") return false;
        return await host.taskResourceStore.withStream(ref,async source => {
          for await (const _chunk of source.chunks) signal.throwIfAborted();
          return source.size > 0 && source.mediaType.startsWith("video/");
        },signal);
      } catch {
        signal.throwIfAborted();
        return false;
      }
    },
    async check(child,signal) {
      return (await production().preflight(child,signal)).value.issues;
    },
    async existing(child) {
      if (await store.getEpisodes(child.task_id)) return "conflict";
      const prior = await host.creationEntry.originalAdmission(child.task_id);
      if (!prior) return false;
      if (prior.batch_parent || prior.series_parent) return "conflict";
      try {
        checkDirectReplay(prior,child.input,undefined,child.workspace);
        return "same";
      } catch { return "conflict"; }
    },
    async observe(task_id,signal,project,inputDigest) {
      signal.throwIfAborted();
      if (await store.getEpisodes(task_id)) return {status:"failed",next_action:"inspect_identity"};
      const original = await host.creationEntry.originalAdmission(task_id);
      if (!original) return;
      // A stable task ID reserves no authority over a task that was submitted
      // independently while this shot was still waiting on a dependency.
      if (original.source.kind !== "direct" || original.batch_parent || original.series_parent ||
          original.scope !== "project" || original.project_id !== project || "kind" in original.request ||
          original.request.pipeline_id !== "image-to-video" || episodeInputDigest(original.request) !== inputDigest) {
        return {status:"failed",next_action:"inspect_identity"};
      }
      const {status,value} = await readStatus(task_id);
      const next_action = value && typeof value === "object" && "next_action" in value && typeof value.next_action === "string"
        ? value.next_action : "status";
      const owner = value && typeof value === "object" && "execution_owner" in value ? value.execution_owner : undefined;
      const execution_owner:"busy"|"free"|"unknown" = owner === "busy" || owner === "free" ? owner : "unknown";
      const publicationOnly = value && typeof value === "object" && "recovery_scope" in value &&
        value.recovery_scope === "publication_only" && "retry_generation" in value && value.retry_generation === false;
      return {status,next_action,task_session_id:original.task_session_id,execution_owner,
        ...(publicationOnly ? {recovery_scope:"publication_only" as const} : {})};
    },
    async recoverPublication(task,session,scope,signal) {
      signal.throwIfAborted();
      const original = await host.creationEntry.originalAdmission(task);
      if (!original || original.task_session_id !== session || original.provider_snapshot?.id !== scope.snapshot_id ||
          original.source.kind !== "direct" || original.batch_parent || original.series_parent || original.batch_budget_owner ||
          original.scope !== "project" || original.project_id !== scope.project_id || "kind" in original.request ||
          original.request.pipeline_id !== "image-to-video" || episodeInputDigest(original.request) !== scope.input_digest) {
        throw Error("publication_admission_mismatch");
      }
      await host.creationEntry.resume(task,session,{publicationOnly:original.identity_digest,signal});
    },
    dispatch(child,expected_snapshot_id,signal) {
      return host.creationEntry.start(child.task_id,child.input,undefined,{
        signal,expected_snapshot_id,prepare:()=>workspace.prepareTaskWorkspace(child.task_id,child.workspace),
      });
    },
  });
}
