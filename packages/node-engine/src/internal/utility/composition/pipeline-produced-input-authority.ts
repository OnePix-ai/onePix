import {lstat,realpath} from "node:fs/promises";
import {join} from "node:path";
import {canonicalCreationValue,pipelineRunCompositionIdentitySchema,productionPlanSchema} from "@onepix/application";
import type {ProviderConfigSnapshot} from "@onepix/model-ports";
import {compositionDigest} from "../media/creation-composition-authority.js";
import {readSealedProductionPlan} from "./production-plan-owner.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Fresh current-production authority only. Historical publication reads never call this to regain effects. */
export async function readProducedInputAuthority(options:DesktopPipelineRunCompositionPortOptions,taskId:string,snapshot:ProviderConfigSnapshot|undefined,signal:AbortSignal){
 signal.throwIfAborted();const sealed=await readSealedProductionPlan(options,taskId,signal),{run,owner,checkpoint}=sealed,plan=productionPlanSchema.parse(sealed.plan);
 const identity=(value:typeof run)=>pipelineRunCompositionIdentitySchema.parse({task_id:value.task_id,created_at:value.created_at,pipeline_id:value.pipeline_id,pipeline_version:value.pipeline_version,provider_invocation_scope:value.provider_invocation_scope,origin:value.origin});
 if(run.status!=="running"||run.pipeline_id!=="asset-based"||run.task_id!==taskId||!same(identity(run),owner.run)||plan.work.digest!==compositionDigest(plan.document)||plan.checkpoint_digest!==compositionDigest(checkpoint)||owner.request_digest!==compositionDigest(owner.request)||plan.request_digest!==owner.request_digest||checkpoint.request_sha256!==owner.request_digest||!same(checkpoint.original_request,owner.request))throw Error("pipeline_produced_original_phase_mismatch");
 if(snapshot&&(snapshot.snapshot_id!==owner.snapshots.provider.id||snapshot.snapshot_id!==`provider_snapshot_${owner.snapshots.provider.digest}`))throw Error("pipeline_produced_original_snapshot_mismatch");
 const path=join(await realpath(options.tasksRoot),taskId),[resolved,stat,workspace]=await Promise.all([realpath(path),lstat(path),options.workspaces.load(taskId)]);
 if(!workspace||!same(workspace,owner.workspace)||stat.isSymbolicLink()||!stat.isDirectory()||resolved!==path||compositionDigest({path,dev:stat.dev,ino:stat.ino})!==owner.workspace_root_digest)throw Error("pipeline_produced_workspace_changed");
 let creation:Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["creationAuthority"]>["resolveProducerOwner"]>>|undefined;
 if(run.origin?.kind==="creation"){
  creation=await options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal);
  const state=sealed.creation?.state;
  if(!creation||!state||!options.creationAuthority?.verifyProducerPhaseIntent||creation.parent.task_id!==taskId||creation.parent.operation_id!==run.origin.operation_id||creation.parent.task_session_id!==run.origin.task_session_id||!same(identity(creation.run),identity(run))||!same(creation.parent.request,owner.request)||!same(state.document,plan.document)||state.session.pending_review||snapshot&&(!creation.parent.provider_snapshot||creation.parent.provider_snapshot.id!==snapshot.snapshot_id||creation.parent.provider_snapshot.digest!==compositionDigest(snapshot)))throw Error("pipeline_produced_creation_authority_changed");
  await options.creationAuthority.verifyProducerPhaseIntent(creation.parent,state,signal);
 }
 signal.throwIfAborted();const current=await options.tasks.loadRun(taskId);
 if(!current||current.status!=="running"||!same(identity(current),identity(run)))throw Error("pipeline_produced_run_changed");
 return {...sealed,plan,creationOwner:creation};
}
