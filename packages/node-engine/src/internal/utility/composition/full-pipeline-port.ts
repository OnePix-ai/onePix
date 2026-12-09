import {NativeProductionStageStore} from "../short-drama/records.js";
import {assertDramaDeliveryPublication,dramaFinalRecordSchema} from "../short-drama/delivery.js";
import {shortDramaContextSchema} from "@onepix/pipelines";
import {canAdvanceCreationStage,pipelineCheckpointSchema,type PipelineCheckpointV1,taskOwnershipScope} from "@onepix/domain";
import {creationVisibleTitle} from "@onepix/domain";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import type {HistoricalCompositionParent} from "./historical-scene-policy.js";
import {assertLocalRepairParent,assertLocalRepairOriginalBinding,localRepairAuthorized,assertLocalRepairBinding,localRepairLink} from "./local-composition-repair.js";
import {FileLocalCompositionRepairStore} from "@onepix/persistence";
import {deriveLocalCompositionRepair,type LocalCompositionRepairV1,type CompositionExecutionJournal,type PipelineRunCompositionPublication} from "@onepix/application";
import {resolveFinalProductionTiming,verifyFinalProductionTiming,verifyCompletedProduction} from "./final-production-timing.js";
import {z} from "zod";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {localStyleExecutionReport} from "./style-local-effects.js";
import {finalProductionTimingSchema,finalProductionTimingContext,resolvedStylePlanSchema} from "@onepix/application";
import {assertRetainedAudioSourceProofs,completedRetainedAudioSource,retainedAudioSource,retainedAudioTargets} from "./retained-audio-sources.js";
import { readPipelineStyleExecution,recordPipelineStyleExecution } from "./style-execution.js";
import {readSealedProductionPlan} from "./production-plan-owner.js";
import {verifyFeedbackStoryboardSources} from "./phase-feedback-storyboard.js";
import {feedbackStoryboardOwnerId} from "./phase-feedback-authority.js";
import { DesktopPipelineSourceOwner } from "./pipeline-source-owner.js";
import type { FullPipelineMaterializeRequest } from "@onepix/pipelines";
import type { PipelineRunStyleScenes } from "./pipeline-run-style-owner.js";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  checkCreationCommitAdmission, canonicalCreationValue, capabilitySelectionSchema, standardInputSchema, assetBasedInputSchema, pipelineRunCompositionIdentitySchema,
  pipelineRunCompositionRecordSchema, selectedCompositionArtifacts, defaultCompositionInputBytes,
  shortDramaFinalCompositionInputBytes, shortDramaFinalCompositionBudgetPolicy,
  type CheckpointStore, type PipelineRunCompositionRecord, type TaskStore,
} from "@onepix/application";
import { videoCreationDocumentSchema, historyJsonValueSchema, pipelineRequestSchema, type ResourceRef, type ArtifactRef, type TaskId, type TaskRunV1, type TaskSessionId } from "@onepix/domain";
import { compositionSceneSchema, compositionSourceEvidenceSchema, planComposition, type CompositionScene } from "@onepix/media";
import { FfmpegMediaExecutor } from "@onepix/media/node";
import { FileStyleRenderAttemptStore, FileCompositionExecutionStore, FilePipelineRunCompositionStore, type TaskWorkspaceStore } from "@onepix/persistence";
import type { FullPipelineCompositionPort, FullPipelineCompositionRequest, FullPipelineCompositionPublication } from "@onepix/pipelines";
import { assetBasedArtifactInventoryItemSchema, standardArtifactInventoryItemSchema,shortDramaSourceInventoryItemSchema } from "@onepix/pipelines/composition-sources";
import { assertInventoryArtifactIdentity, compositionDigest, retainedStoryboardFailure, verifiedCompositionBytes, type DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
import { CompositionExecutionService, type CompositionExecutionServiceOptions, type AuthorizedCompositionExecution, type VerifiedCompositionPublication } from "../media/composition-execution-service.js";

const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
export function requiresPipelineSourceReceipt(operation: string, shot: { source?: unknown; source_artifact?: unknown; source_work?: unknown } | undefined) {
  return operation === "materialized" || operation === "music" || operation === "effect" || operation === "visual" && Boolean(shot?.source || shot?.source_artifact || shot?.source_work);
}
export async function verifyPipelineSourceInventory(
  inventory: readonly { operation: string; frame_index: number | null; artifact: import("@onepix/domain").ArtifactRef; source_receipt?: ResourceRef | undefined; effect_source?: ResourceRef | undefined }[],
  input: ReturnType<typeof ownerSourceInput>,
  expected: Pick<import("@onepix/application").PipelineSourceMaterialization, "run" | "request" | "workspace" | "workspace_root_digest">,
  verify: (ref: ResourceRef) => Promise<import("@onepix/application").PipelineSourceMaterialization>,
  plan?: import("@onepix/application").ProductionPlan,
) {
  const materializations=new Map<string,import("@onepix/application").PipelineSourceMaterialization>();
  // Dependencies need their original proof even when only the generated result enters the timeline.
  for (const item of inventory) {
    const originalShot = item.frame_index === null ? undefined : input?.authoring?.shots?.[item.frame_index];
    const target=item.frame_index===null?undefined:plan?.effective.shots[item.frame_index]?.id??originalShot?.id;
    const override=plan?.source_overrides.find(value=>value.shot_id===target);
    const shot=override?{...originalShot,id:target,source:undefined,source_artifact:undefined,source_work:override.artifact}:originalShot;
    if (requiresPipelineSourceReceipt(item.operation, shot) && !item.source_receipt) throw Error("pipeline_composition_materialized_receipt_missing");
    if (!item.source_receipt) continue;
    const materialization = await verify(item.source_receipt);
    const selectedSource = item.operation === "effect" ? item.effect_source : item.operation === "music" ? input?.bgm.music : shot?.source;
    const selectedArtifact = item.operation === "visual" ? shot?.source_artifact : undefined;
    const logical=item.operation==="visual"||item.operation==="materialized"?shot?.source_work:undefined;
    if (logical&&!same(materialization.logical_selection,{kind:"creation-work",original:logical,target:{role:"visual",shot_id:target}})||plan&&!same(materialization.production_plan,plan)||materialization.phase !== "production" || !same(materialization.run, expected.run) || !same(materialization.request, expected.request) || !same(materialization.workspace, expected.workspace) || materialization.workspace_root_digest !== expected.workspace_root_digest || !same(materialization.intended.artifact, item.artifact) ||
        selectedSource && !same(materialization.selection, { kind: "task-resource", ref: selectedSource }) || selectedArtifact && !same(materialization.selection, { kind: "specialized-output", artifact: selectedArtifact })) throw Error("pipeline_composition_source_materialization_mismatch");
    materializations.set(canonicalCreationValue(item.source_receipt),materialization);
  }
  return materializations;
}

export interface DesktopPipelineRunCompositionPortOptions extends Omit<CompositionExecutionServiceOptions, "authority" | "store"> {
  readonly retainedImageConfiguration?: (taskId: string, selection: import("@onepix/application").CapabilitySelection, snapshot: NonNullable<import("@onepix/agent-contracts").CreationAdmissionV2["provider_snapshot"]>, signal: AbortSignal) => Promise<import("@onepix/model-ports").ImageGenerationConstraints | undefined>;
  readonly temporaryVideoHostingEnabled?: () => Promise<boolean>;
  readonly resources:CompositionExecutionServiceOptions["resources"] & Partial<Pick<import("@onepix/persistence").TaskResourceStore,"putDerivedMedia" | "snapshotStream">>;
  readonly dramaFinal?:Pick<import("../short-drama/final-sources.js").NativeDramaFinalSources,"read">;
  readonly dramaPreparation?:Pick<import("../short-drama/phase-sources.js").NativeDramaPhaseSources,"read">;
  readonly recipes?: import("./pipeline-recipe-owner.js").PipelineRecipeOwner;
  readonly styleScenes?: PipelineRunStyleScenes;
  readonly stylePreparation?: Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation, "prepare"> & Partial<Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation,"verifyChoice" | "resolvePlan">>;
  readonly manualMetadata?:Pick<import("@onepix/application").TaskSessionStore,"get">;
  readonly localProductionFence?:{assertActive(taskId:string):void};
  readonly nativeAdmission?:()=>import("@onepix/application").CreationCommitAdmission|undefined;
  readonly root: string;
  readonly tasksRoot: string;
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
  readonly checkpoints: CheckpointStore;
  /** Required only for a run with real creation provenance. */
  readonly creationAuthority?: Pick<DesktopCreationCompositionAuthority, "resolveProducerOwner"> & Partial<Pick<DesktopCreationCompositionAuthority, "readOriginalSource" | "originalSourceSelection" | "verifyProducerPhaseIntent" | "resolveRetainedStoryboardOwner">>;
  readonly sessions?: import("@onepix/application").CreationSessionStore;
  readonly feedbackAuthority?:Pick<import("./phase-feedback-authority.js").DesktopPhaseFeedbackAuthority,"verify">;
}
const intentOf = (owner: PipelineRunCompositionRecord) => ({
  execution_id: owner.execution_id,
  owner: { kind: "pipeline-run" as const, admission_id: owner.id, task_id: owner.run.task_id, run_created_at: owner.run.created_at, request_digest: owner.request_digest },
});
export interface RetainedDramaExportRequest {
  readonly task_id: TaskId;
  readonly recovery_id: string;
  /** The native series owner verifies the parent, episode, current work and recovery authority. */
  verifyAuthority(signal: AbortSignal): Promise<void>;
}
type CompleteCompositionPublication = FullPipelineCompositionPublication & Required<Pick<FullPipelineCompositionPublication,"thumbnail">>;
/** Trusted original-run adapter below scheduling and above the shared deterministic compiler. */
export class DesktopPipelineRunCompositionPort implements FullPipelineCompositionPort {
  readonly #owners: FilePipelineRunCompositionStore;
  readonly #executions: FileCompositionExecutionStore;
  readonly #repairs:FileLocalCompositionRepairStore;
  constructor(readonly options: DesktopPipelineRunCompositionPortOptions) {
    this.#owners = new FilePipelineRunCompositionStore(options.root);
    this.#executions = new FileCompositionExecutionStore(options.root);
    this.#repairs=new FileLocalCompositionRepairStore(options.root);
  }
  async #retainedDramaExport(input:RetainedDramaExportRequest,signal:AbortSignal){
    signal.throwIfAborted();
    await input.verifyAuthority(signal);
    const run=await this.options.tasks.loadRun(input.task_id);
    if(!run||run.task_id!==input.task_id||run.pipeline_id!=="short-drama"||run.origin?.kind!=="creation"||run.status!=="failed")throw Error("retained_export_original_run");
    const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
    const owner=await this.#owners.get(`pipeline_${compositionDigest(identity)}`);
    if(!owner||owner.phase.kind!=="final"||owner.scope.kind!=="project"||!same(owner.run,identity)||
        owner.request_digest!==compositionDigest(owner.request)||owner.checkpoint_digest!==compositionDigest(owner.checkpoint)||owner.document_digest!==compositionDigest(owner.document))throw Error("retained_export_original_owner");
    const producer=await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal,true);
    if(!producer?.parent.series_parent||!same(producer.run,run)||producer.parent.project_id!==owner.scope.project_id||
        producer.parent.task_id!==input.task_id||!same(producer.parent.request,owner.request)||owner.snapshots.creation?.admission_digest!==compositionDigest(producer.parent))throw Error("retained_export_original_series_child");
    const original=(await this.#executions.lookup(intentOf(owner)))?.binding;
    if(!original||original.owner_digest!==compositionDigest(owner)||original.task_id!==run.task_id||!same(original.scope,owner.scope)||
        !same(original.document,owner.document)||original.document_digest!==owner.document_digest||!same(original.variant,owner.variant)||
        !same(original.budget,owner.budget)||!same(original.styles,owner.styles)||
        !same(original.sources,owner.sources.map(source=>({original:source.original,artifact:source.artifact,evidence:compositionSourceEvidenceSchema.parse(source.evidence)})))||
        original.output.id!==`art_${compositionDigest([owner.id,"final"]).slice(0,26)}`)throw Error("retained_export_original_execution");
    const request={task_id:run.task_id,pipeline_id:"short-drama" as const,context:owner.checkpoint.context,document:owner.document};
    const verifyAuthority=async(active:AbortSignal)=>{
      active.throwIfAborted();
      await input.verifyAuthority(active);
      const current=await this.#original(request,active,true,true);
      if(!same(current.owner,owner)||!same(current.run,run)||!same(await this.options.checkpoints.load(run.task_id),owner.checkpoint)||
          await this.#owners.getPublication(owner.id))throw Error("retained_export_original_proof_changed");
      active.throwIfAborted();
    };
    const service=new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async()=>{throw Error("retained_export_producer_forbidden");}}});
    return {owner,service,request:{original,recovery_id:input.recovery_id,verifyAuthority}};
  }
  async preflightRetainedExport(input:RetainedDramaExportRequest,signal:AbortSignal):Promise<void>{
    const {service,request}=await this.#retainedDramaExport(input,signal);
    await service.preflightRetainedExport(request,signal);
  }
  async recoverRetainedExport(input:RetainedDramaExportRequest,signal:AbortSignal):Promise<{readonly status:"ready";readonly publication:CompleteCompositionPublication}|{readonly status:"pending";readonly reason:"unknown"|"publication"}>{
    const {owner,service,request}=await this.#retainedDramaExport(input,signal),result=await service.recoverRetainedExport(request,signal);
    return result.status==="ready"?{status:"ready",publication:await this.#publication(owner,result,signal)}:{status:"pending",reason:result.reason};
  }
  async verifyRetainedExport(input:RetainedDramaExportRequest&{readonly receipt_ref:ResourceRef},signal:AbortSignal):Promise<CompleteCompositionPublication>{
    const {owner,service,request}=await this.#retainedDramaExport(input,signal);
    return this.#publication(owner,await service.verifyRetainedExport({...request,receipt_ref:input.receipt_ref},signal),signal);
  }
  resolveFinalTiming(request:Parameters<NonNullable<FullPipelineCompositionPort["resolveFinalTiming"]>>[0],signal:AbortSignal){return resolveFinalProductionTiming(this.options,request,signal);}
  async verifyCompletedProduction(taskId:string,signal:AbortSignal){
    const active=await this.options.checkpoints.load(taskId);
    if(active?.pipeline_id==="short-drama")return this.#verifyCompletedDramaProduction(taskId,active,signal);
    if(active?.completed_stage!=="post_production"||active.next_stage!=="finalize")return verifyCompletedProduction(this.options,taskId,signal);
    const run=await this.options.tasks.loadRun(taskId);if(!run?.origin||run.origin.kind!=="creation")throw Error("pipeline_local_finalization_owner_missing");
    const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),owner=await this.#owners.get(`pipeline_${compositionDigest(identity)}`),terminal=owner&&await this.#owners.getPublication(owner.id);
    if(!owner||owner.phase.kind!=="final"||!same(owner.run,identity)||!terminal||terminal.owner_digest!==compositionDigest(owner))throw Error("pipeline_local_finalization_owner_missing");
    const timing=finalProductionTimingSchema.parse(owner.checkpoint.context.final_timing),original=await verifyFinalProductionTiming(this.options,timing,owner.checkpoint.context,signal);
    if(!same(original.document,owner.document)||!same(original.checkpoint,owner.checkpoint))throw Error("pipeline_local_finalization_owner_mismatch");
    const proof=await verifyCompletedProduction(this.options,taskId,signal,original.produced_checkpoint),execution=await this.#publicationExecution(owner,terminal,signal);
    if(!execution||!same(execution.binding.document,owner.document)||execution.binding.document_digest!==compositionDigest(owner.document))throw Error("pipeline_local_finalization_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async()=>{throw Error("local_finalization_verification_is_readonly");}}}),publication=await this.#publication(owner,await common.verifyPublished(execution.binding,terminal.receipt_ref,signal,execution.originalPolicy),signal);
    const expected={...original.checkpoint,completed_stage:"post_production",next_stage:"finalize",updated_at:active.updated_at,context:{...owner.checkpoint.context,final_probe:publication.probe,final_video:publication.artifact,composition:{...(publication.style_effects?{style_effects:publication.style_effects}:{}),document:owner.document,owner_id:publication.owner_id,receipt_ref:publication.receipt_ref,work_ref:publication.work_ref},inventory:[...(owner.checkpoint.context.inventory as unknown[]),{artifact:publication.artifact,frame_index:null,operation:"final",path:publication.path,size_bytes:publication.size}],progress:{completed_work:1,total_work:1}}};
    if(!same(active,expected)||!same(active,await this.options.checkpoints.load(taskId)))throw Error("pipeline_local_finalization_checkpoint_mismatch");
    return {...proof,checkpoint_digest:compositionDigest(active),context_digest:compositionDigest(active.context)};
  }
  async #verifyCompletedDramaProduction(taskId: string, checkpoint: PipelineCheckpointV1, signal: AbortSignal) {
    signal.throwIfAborted();
    const finalizing = checkpoint.completed_stage === "post_production" && checkpoint.next_stage === "finalize";
    if (checkpoint.task_id !== taskId || !finalizing &&
        !(checkpoint.completed_stage === "produce_assets" && checkpoint.next_stage === "post_production")) throw Error("drama_local_original_checkpoint");
    const context = shortDramaContextSchema.parse(checkpoint.context);
    if (context.task_id !== taskId || context.input.retained_export || !context.production_preparation ||
        !context.production_work || !context.snapshot || !context.videos || context.output || context.verified ||
        (context.composition !== null) !== finalizing) throw Error("drama_local_original_checkpoint");

    const sealed = await readSealedProductionPlan(this.options, taskId, signal);
    const { run, plan, creation } = sealed;
    const authority = this.options.creationAuthority;
    if (!creation || !authority?.verifyProducerPhaseIntent || !this.options.dramaFinal ||
        run.origin?.kind !== "creation" || !["failed","interrupted"].includes(run.status)) throw Error("drama_local_original_owner");
    const { state } = creation;
    const { parent, run: originalRun } = await authority.resolveProducerOwner(run.origin.operation_id, signal);
    const operation = state.operations.find(row => row.id === parent.operation_id);
    if (!same(run, originalRun) || parent.task_id !== taskId || parent.task_session_id !== run.origin.task_session_id ||
        "kind" in parent.request || parent.request.pipeline_id !== "short-drama" || !parent.provider_snapshot ||
        checkpoint.pipeline_version !== parent.request.pipeline_version ||
        checkpoint.request_sha256 !== parent.input_digest || !same(checkpoint.original_request, parent.request) ||
        !same(context.input, parent.request.input) || context.provider_snapshot?.provider_snapshot_id !== parent.provider_snapshot.id ||
        !operation || !same(plan.document, state.document) || !same(plan, context.production_plan)) throw Error("drama_local_original_owner");
    await authority.verifyProducerPhaseIntent(parent, state, signal);
    const workspace = await this.#workspace(taskId);
    if (!same(workspace.workspace, sealed.owner.workspace) || workspace.root_digest !== sealed.owner.workspace_root_digest)
      throw Error("drama_local_original_workspace");

    const document = videoCreationDocumentSchema.parse(await this.#readOriginalJson(context.production_work, taskId, signal));
    const producedContext = { ...shortDramaContextSchema.parse(sealed.checkpoint.context),
      snapshot: context.snapshot, videos: context.videos, production_plan: plan,
      production_work: context.production_work, inventory: context.inventory };
    if (!same(checkpoint.context, { ...producedContext, composition: context.composition })) throw Error("drama_local_original_checkpoint");
    let sourceCheckpoint = checkpoint;
    if (context.composition) {
      const identity = pipelineRunCompositionIdentitySchema.parse({
        task_id: taskId, created_at: run.created_at, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version,
        provider_invocation_scope: run.provider_invocation_scope, origin: run.origin,
      });
      const owner = await this.#owners.get(`pipeline_${compositionDigest(identity)}`);
      const terminal = owner && await this.#owners.getPublication(owner.id);
      if (!owner || !terminal || owner.phase.kind !== "final" ||
          owner.checkpoint.completed_stage !== "produce_assets" || owner.checkpoint.next_stage !== "post_production" ||
          !same(owner.checkpoint.context, producedContext)) throw Error("drama_local_original_publication");
      if (!same(owner.checkpoint.external_task_refs, checkpoint.external_task_refs)) throw Error("drama_local_original_workflow_refs");
      const original = await this.#original({ task_id: taskId, pipeline_id: "short-drama",
        context: owner.checkpoint.context, document }, signal, true);
      const stages = new NativeProductionStageStore({ artifacts: this.options.artifacts, admission: parent,
        originalAdmission: async () => (await authority.resolveProducerOwner(parent.operation_id, signal)).parent });
      if (!same(original.owner, owner) || !same(original.run, run) ||
          !same(await stages.read("composition", signal), context.composition)) throw Error("drama_local_original_publication");
      const { publication } = await this.#readVerifiedPublication(owner, terminal, signal);
      const originalPublication = await this.#readOriginalJson(context.composition, taskId, signal, 1_000_000);
      if (!same(originalPublication, await this.#publication(owner, publication, signal))) throw Error("drama_local_original_publication");
      sourceCheckpoint = owner.checkpoint;
    }
    const { completedWorkflowRefs } = await this.options.dramaFinal.read(sourceCheckpoint, document, signal);
    if (Object.entries(checkpoint.external_task_refs).some(([key, ref]) => completedWorkflowRefs?.get(key) !== ref)) {
      throw Error("drama_local_original_workflow_refs");
    }
    if (!same(run, await this.options.tasks.loadRun(taskId)) || !same(state, await this.options.sessions?.get(parent.task_session_id)) ||
        !same(checkpoint, await this.options.checkpoints.load(taskId))) throw Error("drama_local_original_changed");
    signal.throwIfAborted();
    return { task_id: taskId, admission_digest: compositionDigest(parent), state_revision: state.revision,
      checkpoint_digest: compositionDigest(checkpoint), context_digest: compositionDigest(checkpoint.context),
      provider_calls_digest: compositionDigest(operation.provider_calls), work_digest: compositionDigest(state.document) };
  }
  async #repairParent(owner:PipelineRunCompositionRecord,signal:AbortSignal){
    const parent=await this.#executions.lookup(intentOf(owner));signal.throwIfAborted();if(!parent)throw Error("local_repair_parent_missing");return parent;
  }
  async #repairAdmission(owner:PipelineRunCompositionRecord,parent:CompositionExecutionJournal,signal:AbortSignal){
    this.options.localProductionFence?.assertActive(owner.run.task_id);if(!this.options.localProductionFence||!this.options.manualMetadata||owner.phase.kind!=="final"||owner.run.pipeline_id!=="standard"||owner.run.origin.kind!=="creation"||owner.run.provider_invocation_scope!=="direct"||owner.snapshots.creation?.source_kind!=="direct"||!owner.checkpoint.context.final_timing)throw Error("local_repair_manual_family_required");
    const origin=owner.run.origin;
    const run=await this.options.tasks.loadRun(owner.run.task_id),metadata=await this.options.manualMetadata.get(owner.run.origin.task_session_id),state=await this.options.sessions?.get(owner.run.origin.task_session_id),operation=state?.operations.find(value=>value.id===origin.operation_id),attempt=parent.attempts.composition;
    if(!run||!["failed","interrupted"].includes(run.status)||metadata?.kind!=="manual"||!operation||!["running","dispatched"].includes(operation.status)||operation.cancel_requested_at||!attempt||attempt.dispatch!=="dispatched"||attempt.capture_ref||attempt.terminal_ref||Date.now()<attempt.deadline_at||await this.#owners.getPublication(owner.id))throw Error("local_repair_original_attempt_not_eligible");
    await this.verifyCompletedProduction(owner.run.task_id,signal);
    const request={task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,document:owner.document,context:owner.checkpoint.context},fresh=await this.#original(request,signal,true,false,true);
    if(!same(fresh.owner,owner)||!same(await this.#repairParent(owner,signal),parent))throw Error("local_repair_original_evidence_changed");
    const authorized=await this.#authorized(request,signal,parent.binding,true),job=assertLocalRepairOriginalBinding(owner,parent.binding,authorized);await this.#originalJson(parent.binding.job_ref,job,owner.run.task_id,signal);
  }
  /** Only the explicit fenced local-resume owner may create this finite authority. Compose never creates it. */
  async admitLocalRepair(taskId:string,signal:AbortSignal):Promise<void>{
    signal.throwIfAborted();const run=await this.options.tasks.loadRun(taskId);if(!run?.origin||run.origin.kind!=="creation")throw Error("local_repair_original_run_missing");
    const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),owner=await this.#owners.get(`pipeline_${compositionDigest(identity)}`);
    if(!owner||owner.phase.kind!=="final"||await this.#owners.getPublication(owner.id))return;
    const parent=await this.#executions.lookup(intentOf(owner)),attempt=parent?.attempts.composition;
    if(!parent||!attempt||attempt.dispatch==="prepared"||attempt.capture_ref||attempt.terminal_ref)return;
    await this.#repairAdmission(owner,parent,signal);const record=deriveLocalCompositionRepair({owner,binding:parent.binding,attempt},compositionDigest);
    const verify=()=>this.#repairAdmission(owner,parent,signal);
    await this.#repairs.claim(record,{before:verify,commit:async()=>{
      signal.throwIfAborted();this.options.localProductionFence!.assertActive(taskId);
      const admission=this.options.nativeAdmission?.();if(!admission)throw Error("local_repair_native_ownership_required");
      await checkCreationCommitAdmission(admission);signal.throwIfAborted();
    },after:verify});
  }
  async #repairRecord(owner:PipelineRunCompositionRecord,signal:AbortSignal){const record=await this.#repairs.get(owner.id);if(!record)return undefined;const parent=await this.#repairParent(owner,signal);assertLocalRepairParent(record,owner,parent);return {record,parent};}
  async #publicationExecution(owner:PipelineRunCompositionRecord,terminal:PipelineRunCompositionPublication,signal:AbortSignal):Promise<(CompositionExecutionJournal&{readonly originalPolicy?:HistoricalCompositionParent})|undefined>{
    if(terminal.owner_digest!==compositionDigest(owner))throw Error("pipeline_composition_original_terminal_mismatch");
    if(!terminal.local_repair){
      const original=await this.#executions.lookup(intentOf(owner));
      if(original&&original.binding.owner_digest!==compositionDigest(owner))throw Error("pipeline_composition_original_binding_mismatch");
      return original;
    }
    if(owner.phase.kind!=="final")throw Error("local_repair_final_owner_required");
    const owned=await this.#repairRecord(owner,signal);if(!owned)throw Error("local_repair_publication_authority_missing");
    const child=await this.#executions.lookup(owned.record.child_intent);if(!child)throw Error("local_repair_child_missing");
    if(!child.attempts.composition?.terminal_ref||!child.attempts.thumbnail?.terminal_ref||!same(terminal.local_repair,localRepairLink(owned.record,child.binding)))throw Error("local_repair_publication_link_changed");
    // Exact allowed child differences are verified by the committed reader with
    // its parent's original scene policy, never by a fresh execution compiler.
    return{...child,originalPolicy:{record:owned.record,binding:owned.parent.binding}};
  }
  async #repairAuthority(owner:PipelineRunCompositionRecord,owned:{record:LocalCompositionRepairV1;parent:CompositionExecutionJournal},request:FullPipelineCompositionRequest,signal:AbortSignal){
    this.options.localProductionFence?.assertActive(owner.run.task_id);if(!this.options.localProductionFence)throw Error("local_only_fence_missing");
    const current=await this.#repairRecord(owner,signal);if(!current||!same(current,owned))throw Error("local_repair_original_evidence_changed");
    const fresh=await this.#original(request,signal,true,false,true);if(!same(fresh.owner,owner)||fresh.run.status!=="running")throw Error("local_repair_original_not_live");
    const authorized=await this.#authorized(request,signal,owned.parent.binding),job=assertLocalRepairOriginalBinding(owner,owned.parent.binding,authorized);await this.#originalJson(owned.parent.binding.job_ref,job,owner.run.task_id,signal);
    return localRepairAuthorized(owned.record,authorized);
  }
  async prepare(taskId: string, signal: AbortSignal) {
    if (!this.options.stylePreparation) throw Error("pipeline_style_preparation_required");
    const checkpoint = await this.options.checkpoints.load(taskId);
    if (!checkpoint?.original_request || compositionDigest(checkpoint.original_request) !== checkpoint.request_sha256) throw Error("pipeline_original_recipe_request_missing");
    const request = pipelineRequestSchema.parse(checkpoint.original_request);
    if(request.pipeline_id==="short-drama"){
      if(checkpoint.task_id!==taskId||checkpoint.pipeline_id!=="short-drama")throw Error("pipeline_original_recipe_request_invalid");
      const input=shortDramaPipelineInputSchema.parse(request.input);if(!this.options.recipes)throw Error("pipeline_recipe_service_required");
      const recipes=await this.options.recipes.prepare({recipe:{bundle:input.template,parameters:{}}},signal),style=await this.options.stylePreparation.prepare(taskId,signal);return{...style,recipes};
    }
    const input = ownerSourceInput(request.input, request.pipeline_id);
    if (!input) throw Error("pipeline_original_recipe_request_invalid");
    if (!this.options.recipes && (input.authoring?.recipe || input.authoring?.shots?.some(shot => shot.recipe))) throw Error("pipeline_recipe_service_required");
    const recipes = await this.options.recipes?.prepare(input.authoring, signal);
    await new DesktopPipelineSourceOwner(this.options).preflight(taskId, request, signal);
    const style = await this.options.stylePreparation.prepare(taskId, signal);
    return { ...style, ...(recipes ? { recipes } : {}) };
  }
  materialize(request: FullPipelineMaterializeRequest, signal: AbortSignal) { return new DesktopPipelineSourceOwner(this.options).materialize(request, signal); }
  resolveStylePlan(request: Parameters<NonNullable<FullPipelineCompositionPort["resolveStylePlan"]>>[0], signal: AbortSignal) {
    if (!this.options.stylePreparation?.resolvePlan) throw Error("pipeline_style_plan_resolver_required");
    return this.options.stylePreparation.resolvePlan(request, signal);
  }
  recordStyleExecution(request: Parameters<NonNullable<FullPipelineCompositionPort["recordStyleExecution"]>>[0], signal: AbortSignal) {
    return recordPipelineStyleExecution(this.options, request, signal);
  }
  async #workspace(taskId: string) {
    const path = join(await realpath(this.options.tasksRoot), taskId);
    const [pathRead, statRead, workspaceRead] = await Promise.allSettled([realpath(path), lstat(path), this.options.workspaces.load(taskId)]);
    if (pathRead.status === "rejected") throw pathRead.reason;
    if (statRead.status === "rejected") throw statRead.reason;
    if (workspaceRead.status === "rejected") throw workspaceRead.reason;
    const resolved = pathRead.value, stat = statRead.value, workspace = workspaceRead.value;
    if (!workspace || !stat.isDirectory() || stat.isSymbolicLink() || resolved !== path) throw Error("pipeline_composition_workspace_missing");
    return { workspace, root_digest: compositionDigest({ path: resolved, dev: stat.dev, ino: stat.ino }) };
  }
  async #original(request: FullPipelineCompositionRequest, signal: AbortSignal, mustExist = false, historical = false, freshDerivative = false, retainedRead = false) {
    signal.throwIfAborted();
    const requestContext=z.record(z.string(),z.json()).parse(request.context);
    const run = await this.options.tasks.loadRun(request.task_id);
    if (!run || run.task_id !== request.task_id || run.pipeline_id !== request.pipeline_id || run.pipeline_version !== "1.0.0" || !run.origin) throw Error("pipeline_composition_original_run_mismatch");
    let feedback:Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["feedbackAuthority"]>["verify"]>>|undefined;
    if(request.feedback_derivation){
      if(request.phase!=="storyboard"||!this.options.feedbackAuthority)throw Error("pipeline_composition_feedback_authority_required");
      feedback=await this.options.feedbackAuthority.verify(request.feedback_derivation,mustExist&&!freshDerivative?"read":"fresh_effect",signal);
      if(feedback.parent.task_id!==run.task_id||!same(request.document,feedback.document)||!same(request.context,feedback.checkpoint.context))throw Error("pipeline_composition_feedback_binding_mismatch");
    }
    const identity = pipelineRunCompositionIdentitySchema.parse({ task_id: run.task_id, created_at: run.created_at, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, provider_invocation_scope: run.provider_invocation_scope, origin: run.origin });
    const origin = run.origin;
    const id = request.feedback_derivation?feedbackStoryboardOwnerId(request.feedback_derivation):`pipeline_${compositionDigest(identity)}${request.phase === "storyboard" ? "_storyboard" : ""}`;
    // Independent reads belong to this invocation; drain every read before any effect or refusal.
    const [ownerRead, workspaceRead, creationRead] = await Promise.allSettled([
      this.#owners.get(id),
      this.#workspace(run.task_id),
      Promise.resolve().then(() => origin.kind === "creation"
        ? retainedRead?this.options.creationAuthority?.resolveRetainedStoryboardOwner?.(origin.operation_id,signal):this.options.creationAuthority?.resolveProducerOwner(origin.operation_id, signal, historical)
        : undefined),
    ]);
    signal.throwIfAborted();
    if (ownerRead.status === "rejected") throw ownerRead.reason;
    if (workspaceRead.status === "rejected") throw workspaceRead.reason;
    if (creationRead.status === "rejected") throw creationRead.reason;
    const existing = ownerRead.value, workspace = workspaceRead.value, originalCreation = creationRead.value;
    if (run.origin.kind === "creation" && (!originalCreation || originalCreation.parent.task_session_id !== run.origin.task_session_id ||
        retainedRead && !same(originalCreation.run,run))) throw Error("pipeline_composition_original_creation_mismatch");
    const creation = originalCreation ? { operation_id: originalCreation.parent.operation_id, task_session_id: originalCreation.parent.task_session_id,
      admission_digest: compositionDigest(originalCreation.parent), identity_digest: originalCreation.parent.identity_digest,
      input_digest: originalCreation.parent.input_digest, source_kind: originalCreation.parent.source.kind } : undefined;
    if (existing) {
      if(existing.phase.kind==="final"&&existing.checkpoint.context.final_timing){const timing=await verifyFinalProductionTiming(this.options,finalProductionTimingSchema.parse(existing.checkpoint.context.final_timing),requestContext,signal,historical);if(!same(timing.document,request.document)||!same(timing.checkpoint,existing.checkpoint))throw Error("pipeline_final_timing_owner_mismatch");}
      if(!same(existing.phase.kind==="storyboard"?existing.phase.feedback_derivation:undefined,request.feedback_derivation))throw Error("pipeline_composition_feedback_binding_mismatch");
      if (!same(existing.snapshots.creation ?? null, creation ?? null)) throw Error("pipeline_composition_original_creation_mismatch");
      // Closed publication reads authenticate immutable owners and bytes below;
      // an OS mount number is not persistent media provenance after a reboot.
      const closedPublicationRead=historical&&!freshDerivative&&(run.status==="completed"&&existing.phase.kind==="final"||
        retainedRead&&run.status==="failed"&&existing.phase.kind==="storyboard");
      if (!same(existing.run, identity) || !same(existing.document, request.document) || !same(existing.checkpoint.context, request.context) || !same(existing.workspace, workspace.workspace) || !closedPublicationRead&&existing.workspace_root_digest !== workspace.root_digest) throw Error("pipeline_composition_original_binding_conflict");
      if(freshDerivative&&existing.phase.kind==="final"&&existing.checkpoint.context.production_plan){
        const sealed=await readSealedProductionPlan(this.options,run.task_id,signal);
        if(!same(sealed.plan,existing.checkpoint.context.production_plan)||sealed.creation&&(!same(sealed.creation.state.document,sealed.plan.document)||sealed.creation.state.session.pending_review))throw Error("pipeline_composition_sealed_plan_mismatch");
        if(sealed.creation){
          if(!originalCreation||!this.options.creationAuthority?.verifyProducerPhaseIntent)throw Error("pipeline_composition_current_intent_authority_required");
          await this.options.creationAuthority.verifyProducerPhaseIntent(originalCreation.parent,sealed.creation.state,signal);
        }
      }
      if(feedback&&!freshDerivative)await verifyFeedbackStoryboardSources(this.options,feedback.owner,existing,request.feedback_derivation!,signal);
      return { owner: existing, run };
    }
    if (request.phase === "storyboard" || mustExist || run.status !== "running") throw Error("pipeline_composition_original_owner_missing");
    let checkpoint = await this.options.checkpoints.load(run.task_id);
    if(requestContext.final_timing){const verified=await verifyFinalProductionTiming(this.options,finalProductionTimingSchema.parse(requestContext.final_timing),requestContext,signal);if(!checkpoint||!same(checkpoint.context,finalProductionTimingContext(requestContext))||!same(verified.document,request.document))throw Error("pipeline_final_timing_overlay_mismatch");checkpoint=verified.checkpoint;}
    if (!checkpoint || !same(checkpoint.context, request.context)) throw Error("pipeline_composition_committed_checkpoint_missing");
    const originalRequest = pipelineRequestSchema.parse(checkpoint.original_request ?? { schema_version: 1, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, input: checkpoint.context.input });
    if (checkpoint.request_sha256 !== compositionDigest(originalRequest)) throw Error("pipeline_composition_original_request_mismatch");
    if (originalCreation && !same(originalCreation.parent.request, originalRequest)) throw Error("pipeline_composition_original_creation_mismatch");
    const trace = checkpoint.context.provider_snapshot;
    if (!trace || typeof trace !== "object" || Array.isArray(trace)) throw Error("pipeline_composition_provider_snapshot_missing");
    const document = videoCreationDocumentSchema.parse(request.document), selected = selectedCompositionArtifacts(document);
    let authoredAudio:import("../short-drama/final-sources.js").NativeDramaFinalInputs["authoredAudio"];
    if(run.pipeline_id==="short-drama"){
      if(!this.options.dramaFinal)throw Error("pipeline_composition_drama_source_authority_required");
      authoredAudio=(await this.options.dramaFinal.read(checkpoint,document,signal)).authoredAudio;
    }
    const inventorySchema = run.pipeline_id === "standard" ? standardArtifactInventoryItemSchema : run.pipeline_id==="short-drama"?shortDramaSourceInventoryItemSchema:assetBasedArtifactInventoryItemSchema;
    if (!Array.isArray(checkpoint.context.inventory)) throw Error("pipeline_composition_inventory_missing");
    const inventory = checkpoint.context.inventory.map(item => inventorySchema.parse(item));
    assertInventoryArtifactIdentity(inventory, run.task_id, "pipeline_composition_inventory_identity_mismatch");
    const sealed=checkpoint.context.production_plan?await readSealedProductionPlan(this.options,run.task_id,signal):undefined;
    if(sealed&&!same(sealed.plan,checkpoint.context.production_plan))throw Error("pipeline_composition_sealed_plan_mismatch");
    const materializations=await verifyPipelineSourceInventory(inventory, ownerSourceInput(originalRequest.input, run.pipeline_id), { run: identity, request: originalRequest, workspace: workspace.workspace, workspace_root_digest: workspace.root_digest }, ref => new DesktopPipelineSourceOwner(this.options).verifyReceipt(ref, signal),sealed?.plan);
    const records = await this.options.artifacts.list(run.task_id), sources: PipelineRunCompositionRecord["sources"] = [];
    for (const source of selected) {
      const copied=inventory.filter(item=>{
        const proof="source_receipt"in item&&item.source_receipt&&materializations.get(canonicalCreationValue(item.source_receipt));
        return proof&&proof.selection.kind==="creation-artifact"&&same(proof.selection.original,{id:source.id,revision:source.revision})&&same(proof.selection.artifact,source.content)&&same(proof.intended.artifact,item.artifact);
      });
      const nativeAudio=authoredAudio?.find(item=>same(item.original,{id:source.id,revision:source.revision,digest:source.digest}));
      const item=nativeAudio?inventory.find(item=>same(item,nativeAudio.inventory)):
        inventory.find(item=>item.operation!=="authored_audio"&&same(item.artifact,source.content))??copied[0];
      const retained=sealed&&!item&&retainedAudioTargets(sealed.plan.document,{id:source.id,revision:source.revision}).length?retainedAudioSource(document,source,sealed.owner):undefined;
      if(retained&&sealed){
        if(retained.original.digest!==source.digest||item&&item.artifact.digest!==retained.artifact.digest)throw Error("pipeline_composition_retained_audio_conflict");
        const proofs:import("@onepix/application").PipelineSourceMaterialization[]=[];
        for(const receipt of retained.materializations??[])proofs.push(await new DesktopPipelineSourceOwner(this.options).verifyReceipt(receipt,signal));
        assertRetainedAudioSourceProofs(document,source,sealed.owner,retained,proofs);
        await verifiedCompositionBytes(this.options.artifacts,retained.artifact,retained.record,signal);
        if(!item){sources.push(retained);continue;}
      }
      const matches = item && records.filter(record => record.path === item.path && record.task_id === run.task_id && record.kind === source.kind && record.sha256 === source.digest && record.size === item.size_bytes);
      if (!item || !matches || matches.length !== 1) throw Error("pipeline_composition_selected_source_unavailable");
      const record = matches[0]!;
      const executor = new FfmpegMediaExecutor({ artifactStore: this.options.artifacts, runtime: this.options.runtime, utilityRoot: this.options.utilityRoot, inputBytes: { resolve: async ref => same(ref, item.artifact) ? verifiedCompositionBytes(this.options.artifacts, item.artifact, record, signal) : undefined } });
      const probed = await executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: item.artifact }, { taskId: run.task_id, correlationId: `correlation_${compositionDigest([id, source.id, source.revision, "probe"]).slice(0, 26)}`, signal });
      if (probed.kind !== "composition-source") throw Error("pipeline_composition_source_probe_mismatch");
      sources.push({ original: { id: source.id, revision: source.revision, digest: source.digest }, artifact: item.artifact, record,...(copied.length?{materializations:copied.flatMap(item=>"source_receipt"in item&&item.source_receipt?[item.source_receipt]:[])}:{}), evidence: historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(probed.evidence)) });
    }
    const models: import("@onepix/application").CapabilitySelection[] = [];
    const addModel = (value: unknown) => {
      const candidate = value && typeof value === "object" && !Array.isArray(value) && "selection" in value ? value.selection : value;
      const parsed = capabilitySelectionSchema.safeParse(candidate);
      if (parsed.success && !models.some(model => same(model, parsed.data))) models.push(parsed.data);
    };
    for (const field of ["text_selection", "visual", "speech", "analysis_selection", "animation"]) addModel(originalRequest.input[field]);
    const authoring = originalRequest.input.authoring;
    if (authoring && typeof authoring === "object" && !Array.isArray(authoring) && Array.isArray(authoring.shots)) {
      for (const shot of authoring.shots) if (shot && typeof shot === "object" && !Array.isArray(shot)) { addModel(shot.selection); if (shot.animation && typeof shot.animation === "object" && !Array.isArray(shot.animation)) addModel(shot.animation); }
    }
    const scope = taskOwnershipScope(workspace.workspace);
    const resources = [...(originalCreation?.parent.resources.map(proof => proof.ref) ?? []), ...document.resource_bindings.map(binding => binding.ref)]
      .filter((ref, index, all) => all.findIndex(candidate => same(candidate, ref)) === index);
    const parentDigest = compositionDigest({ identity, request: originalRequest, checkpoint, document, workspace, creation: creation ?? null });
    const shortDrama = run.pipeline_id === "short-drama";
    const owner = pipelineRunCompositionRecordSchema.parse({ phase: { kind: "final" }, schema_version: 1, id, execution_id: `pipeline_execution_${compositionDigest(id)}`, run: identity, request: originalRequest, request_digest: checkpoint.request_sha256,
      workspace: workspace.workspace, scope, workspace_root_digest: workspace.root_digest,
      snapshots: { provider: { id: trace.provider_snapshot_id, digest: trace.provider_snapshot_sha256 }, resources, models, ...(creation ? { creation } : {}) },
      checkpoint, checkpoint_digest: compositionDigest(checkpoint), sources, document, document_digest: compositionDigest(document),
      variant: { id: "final", revision: 0, purpose: "export", policy_version: "composition-v1" }, styles: document.resource_bindings.filter(binding => binding.ref.kind === "style").map(binding => binding.ref),
      // Export thumbnails include a full decode-count of the final video and
      // verification of its original publication, in addition to extraction.
      budget: {
        schema_version: 1, id: `pipeline_media_${compositionDigest(id)}`, parent: { id, digest: parentDigest },
        policy_version: shortDrama ? shortDramaFinalCompositionBudgetPolicy : "pipeline-composition-v1",
        composition: { max_attempts: 1, max_input_bytes: shortDrama ? shortDramaFinalCompositionInputBytes : defaultCompositionInputBytes, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 600_000 },
        thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 600_000 },
      },
    });
    await this.#owners.admit(owner);
    return { owner, run };
  }
  async #readOriginalJson(ref: ResourceRef, taskId: string, signal: AbortSignal, maxBytes=Infinity): Promise<unknown> {
    if (ref.task_id !== taskId) throw Error("pipeline_composition_original_json_task_mismatch");
    const resolved = await this.options.resources.resolve(ref, signal); signal.throwIfAborted();
    if (!same(resolved.reference, ref) || resolved.mediaType !== "application/json" || resolved.size !== resolved.bytes.length || resolved.size > maxBytes || createHash("sha256").update(resolved.bytes).digest("hex") !== ref.digest) throw Error("pipeline_composition_original_json_mismatch");
    return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(resolved.bytes));
  }
  async #originalJson(ref: ResourceRef, value: unknown, taskId: string, signal: AbortSignal): Promise<ResourceRef> {
    if (!same(await this.#readOriginalJson(ref,taskId,signal),value)) throw Error("pipeline_composition_original_json_mismatch");
    return ref;
  }
  async #authorized(request: FullPipelineCompositionRequest, signal: AbortSignal, original?: import("@onepix/application").CompositionExecutionBinding,allowStopped=false): Promise<AuthorizedCompositionExecution> {
    const { owner, run } = await this.#original(request, signal);
    if (allowStopped&&!original)throw Error("local_repair_original_binding_required");
    if (!(allowStopped&&["failed","interrupted"].includes(run.status))&&run.status !== "running" && !(run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation)) throw Error("pipeline_composition_execution_not_running");
    const styled = owner.styles.length > 0 || owner.document.shots.some(shot => creationVisibleTitle(shot) || shot.caption);
    if (styled && !this.options.styleScenes) throw Error("pipeline_composition_original_style_service_required");
    if (original && (!same(original.intent, intentOf(owner)) || original.owner_digest !== compositionDigest(owner) || original.source_receipts.length !== owner.sources.length || original.scene_receipts.length !== owner.document.shots.length)) throw Error("pipeline_composition_original_validation_binding_mismatch");
    const preparedScenes = styled ? await this.options.styleScenes!.prepare(owner, async active => {
      const current = await this.#original(request, active);
      if (!(allowStopped&&["failed","interrupted"].includes(current.run.status))&&current.run.status !== "running" && !(current.run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation) || !same(current.owner, owner)) throw Error("pipeline_style_original_owner_mismatch");
    }, signal, original && { scenes: original.scenes.map(scene => compositionSceneSchema.parse(scene)), receipts: original.scene_receipts }) : undefined;
    const scenes: CompositionScene[] = preparedScenes?.scenes ?? owner.document.shots.map(shot => ({ shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width: owner.document.brief.output.width, height: owner.document.brief.output.height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }));
    const source_receipts: ResourceRef[] = [];
    for (const [index, source] of owner.sources.entries()) {
      await verifiedCompositionBytes(this.options.artifacts, source.artifact, source.record, signal);
      const body = { schema_version: 1, owner_id: owner.id, owner_digest: compositionDigest(owner), source };
      source_receipts.push(original ? await this.#originalJson(original.source_receipts[index]!, body, run.task_id, signal) : await this.options.resources.putJson(run.task_id, body, signal));
    }
    const output = { schema_version: 1 as const, id: `art_${compositionDigest([owner.id, "final"]).slice(0, 26)}`, task_id: run.task_id, kind: "video" as const };
    const sources = owner.sources.map(source => ({ original: source.original, artifact: source.artifact, evidence: compositionSourceEvidenceSchema.parse(source.evidence) }));
    planComposition({ document: owner.document, sources, scenes, output });
    const scale = Math.min(1, 640 / Math.max(owner.document.brief.output.width, owner.document.brief.output.height));
    let scene_receipts = preparedScenes?.receipts;
    if (!scene_receipts) {
      const reads = await Promise.allSettled(scenes.map((scene, index) => {
        const body = { schema_version: 1, owner_id: owner.id, scene };
        return original ? this.#originalJson(original.scene_receipts[index]!, body, run.task_id, signal) : this.options.resources.putJson(run.task_id, body, signal);
      }));
      signal.throwIfAborted();
      for (const read of reads) if (read.status === "rejected") throw read.reason;
      scene_receipts = reads.map(read => { if (read.status !== "fulfilled") throw Error("pipeline_composition_scene_settlement_missing"); return read.value; });
    }
    return { owner: { kind: "pipeline-run", id: owner.id, digest: compositionDigest(owner) }, task_id: run.task_id, scope: owner.scope, document: owner.document, document_digest: owner.document_digest,
      work_ref: original ? await this.#originalJson(original.work_ref, owner.document, run.task_id, signal) : await this.options.resources.putJson(run.task_id, owner.document, signal), variant: owner.variant, sources, source_receipts, scenes,
      scene_receipts, styles: owner.styles, output, budget: owner.budget,
      thumbnail: { output: { ...output, id: `art_${compositionDigest([owner.id, "thumbnail"]).slice(0, 26)}`, kind: "image" }, frame: 0, width: Math.max(2, Math.floor(owner.document.brief.output.width * scale / 2) * 2), height: Math.max(2, Math.floor(owner.document.brief.output.height * scale / 2) * 2), fit: "contain" },
      resolveBytes: async (ref, active) => { const source = owner.sources.find(source => same(source.artifact, ref)); return source ? verifiedCompositionBytes(this.options.artifacts, source.artifact, source.record, active) : preparedScenes?.resolveBytes(ref, active); },
    };
  }
  async #publication(owner: PipelineRunCompositionRecord, result: VerifiedCompositionPublication,signal:AbortSignal): Promise<CompleteCompositionPublication> {
    const plan=owner.phase.kind==="final"&&owner.checkpoint.context.resolved_style_plan?resolvedStylePlanSchema.parse(owner.checkpoint.context.resolved_style_plan):undefined;
    const report=plan?localStyleExecutionReport(plan,owner.document,result):undefined;
    if(report&&plan){
      const inventory=z.array(z.object({artifact:artifactRefSchema,frame_index:z.number().int().nullable(),style_receipt:resourceRefSchema.optional()}).passthrough()).parse(owner.checkpoint.context.inventory??[]);
      for(const shot of report.shots){
        const selected=owner.document.shots.find(value=>value.id===shot.shot_id)?.selected_visual;
        const content=selected&&owner.document.artifacts.find(value=>value.id===selected.id&&value.revision===selected.revision)?.content;
        const artifact=artifactRefSchema.safeParse(content);if(!artifact.success)continue;
        const receipt=inventory.find(value=>value.style_receipt&&same(value.artifact,artifact.data))?.style_receipt;
        if(!receipt||!plan.shots.find(value=>value.shot_id===shot.shot_id)?.guidance)continue;
        const generation=await readPipelineStyleExecution(this.options,receipt,plan,shot.shot_id,artifact.data,signal);
        shot.effects=shot.effects.map(effect=>generation.effects.find(actual=>actual.path===effect.path&&actual.mechanism==="prompt-guidance")??effect);
      }
    }
    return {...(report?{style_effects:report}:{}), thumbnail:{artifact:result.thumbnail.artifact,path:result.thumbnail.record.path,size:result.thumbnail.record.size,receipt_ref:result.thumbnail.receipt_ref}, owner_id: owner.id, artifact: result.video.artifact, path: result.video.record.path, size: result.video.record.size, probe: result.video.probe, receipt_ref: result.receipt_ref, work_ref: result.binding.work_ref };
  }
  /** Restore only the authenticated immutable authored work of a completed producer. */
  async readCompletedWork(taskId: string, signal: AbortSignal) {
    return videoCreationDocumentSchema.parse((await this.#completedOwner(taskId,signal)).document);
  }
  async #completedOwner(taskId:string,signal:AbortSignal){
    const run=await this.options.tasks.loadRun(taskId);
    if(!run||run.status!=="completed"||run.origin?.kind!=="creation")throw Error("pipeline_completed_work_unavailable");
    const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
    const owner=await this.#owners.get(`pipeline_${compositionDigest(identity)}`);
    if(!owner)throw Error("pipeline_completed_work_missing");
    const original=await this.#original({task_id:taskId,pipeline_id:owner.run.pipeline_id,document:owner.document,context:owner.checkpoint.context},signal,true,true);
    const terminal=await this.#owners.getPublication(owner.id),execution=terminal&&await this.#publicationExecution(owner,terminal,signal);
    if(!terminal||!execution||!same(original.owner,owner)||terminal.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document)||execution.binding.document_digest!==compositionDigest(owner.document))throw Error("pipeline_completed_work_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async()=>{throw Error("completed_work_is_readonly");}}});
    await common.verifyPublished(execution.binding,terminal.receipt_ref,signal,execution.originalPolicy);
    return owner;
  }
  /** Recover the exact old audio reference through the verified final owner, never an inferred copy. */
  async readCompletedRetainedAudio(input:import("../media/creation-composition-authority.js").CompletedRetainedAudioRequest,signal:AbortSignal){
    const owner=await this.#completedOwner(input.producer.task_id,signal),source=completedRetainedAudioSource(input,owner);
    const sealed=await readSealedProductionPlan(this.options,input.producer.task_id,signal);
    if(!same(owner.checkpoint.context.production_plan,sealed.plan))throw Error("composition_retained_audio_binding_mismatch");
    const proofs=[];
    for(const receipt of source.materializations??[])proofs.push(await new DesktopPipelineSourceOwner(this.options).verifyCompletedReceipt(receipt,owner.run,signal));
    assertRetainedAudioSourceProofs(owner.document,input.artifact,sealed.owner,source,proofs);
    await verifiedCompositionBytes(this.options.artifacts,source.artifact,source.record,signal);
    if(!same(await this.#owners.get(owner.id),owner))throw Error("composition_retained_audio_owner_changed");
    signal.throwIfAborted();return source.record;
  }
  /** Read a retained storyboard through its immutable original owner, including completed history. */
  async readStoryboardPublication(ownerId:string,signal:AbortSignal,mode:"current"|"accepted-recovery"|"retained-read"="current"){
    const owner=await this.#owners.get(ownerId),terminal=owner&&await this.#owners.getPublication(ownerId);
    if(!owner||owner.phase.kind!=="storyboard"||!terminal)throw Error("pipeline_storyboard_publication_missing");
    const original=await this.#original({phase:"storyboard",...(owner.phase.feedback_derivation?{feedback_derivation:owner.phase.feedback_derivation}:{}),task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,context:owner.checkpoint.context,document:owner.document},signal,true,true,false,mode==="retained-read");
    const stoppedRecovery=(mode==="accepted-recovery"||mode==="retained-read")&&original.run.origin?.kind==="creation"&&["failed","interrupted"].includes(original.run.status);
    if((!stoppedRecovery&&!["running","awaiting_review","completed"].includes(original.run.status))||terminal.owner_digest!==compositionDigest(owner))throw Error("pipeline_storyboard_original_not_live");
    const execution=await this.#executions.lookup(intentOf(owner));
    if(!execution||execution.binding.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document))throw Error("pipeline_storyboard_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async()=>{throw Error("storyboard_publication_is_readonly");}}});
    return this.#publication(owner,await common.verifyPublished(execution.binding,terminal.receipt_ref,signal),signal);
  }
  /** Authenticate an immutable retained storyboard input; this never grants producer effects. */
  async verifyRetainedStoryboardArtifact(sessionId: TaskSessionId, ref: ArtifactRef, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const sessions = this.options.sessions;
    if (!sessions || !this.options.creationAuthority) throw Error("pipeline_retained_storyboard_authority_missing");
    const state = await sessions.get(sessionId);
    if (!state || state.session.task_session_id !== sessionId) throw Error("pipeline_retained_storyboard_session_missing");
    const matches = state.document.artifacts.filter(item => item.kind === "image" && item.placeholder && same(item.content, ref));
    if (!matches.length) return false;
    const [artifact] = matches;
    if (matches.length !== 1 || !artifact || artifact.kind !== "image" || !artifact.placeholder ||
        state.document.artifacts.filter(item => item.id === artifact.id && item.revision === artifact.revision).length !== 1) throw Error("pipeline_retained_storyboard_membership_mismatch");
    const run = await this.options.tasks.loadRun(ref.task_id);
    if (!run || run.task_id !== ref.task_id || run.origin?.kind !== "creation" || run.origin.task_session_id !== sessionId ||
        !["running", "awaiting_review", "completed", "failed"].includes(run.status)) throw Error("pipeline_retained_storyboard_run_mismatch");
    const origin = run.origin;
    const operations = state.operations.filter(operation => operation.id === origin.operation_id);
    const [operation] = operations;
    const failedRead = !!retainedStoryboardFailure(run,operation);
    if (operations.length !== 1 || !operation || operation.cancel_requested_at ||
        (run.status === "failed" ? !failedRead : !["dispatched", "running", "succeeded"].includes(operation.status) || run.status === "completed" && operation.status !== "succeeded")) throw Error("pipeline_retained_storyboard_operation_mismatch");
    const identity = pipelineRunCompositionIdentitySchema.parse({task_id: run.task_id, created_at: run.created_at, pipeline_id: run.pipeline_id,
      pipeline_version: run.pipeline_version, provider_invocation_scope: run.provider_invocation_scope, origin: run.origin});
    const ownerId = `pipeline_${compositionDigest(identity)}_storyboard`, owner = await this.#owners.get(ownerId);
    if (!owner || owner.phase.kind !== "storyboard" || owner.phase.feedback_derivation || !same(owner.run, identity) ||
        owner.phase.phase_id !== artifact.placeholder.phase_id || owner.document.id !== state.document.id ||
        !same(owner.scope, state.session.scope === "global" ? {kind: "global"} : {kind: "project", project_id: state.session.project_id}) ||
        !same(owner.checkpoint.original_request, owner.request)) throw Error("pipeline_retained_storyboard_owner_mismatch");
    const producing = await sessions.getDocument(sessionId, owner.document.revision);
    if (!producing || !same(producing, owner.document) || compositionDigest(producing) !== owner.document_digest ||
        producing.artifacts.filter(item => same(item, artifact)).length !== 1) throw Error("pipeline_retained_storyboard_document_mismatch");
    const logical = {id: artifact.id, revision: artifact.revision};
    const maps = owner.phase.source_map.filter(row => same(row.source, logical));
    const sources = owner.sources.filter(source => same(source.artifact, ref));
    const [source] = sources;
    if (!maps.length || new Set(maps.map(map => map.shot_id)).size !== maps.length ||
        maps.some(map => map.treatment !== "labelled-placeholder" || owner.document.shots.filter(shot => shot.id === map.shot_id && same(shot.selected_visual, logical)).length !== 1) ||
        owner.document.shots.filter(shot => same(shot.selected_visual, logical)).length !== maps.length ||
        sources.length !== 1 || !source || !same(source.original, {...logical, digest: artifact.digest}) ||
        artifact.digest !== ref.digest) throw Error("pipeline_retained_storyboard_source_mismatch");
    const records = (await this.options.artifacts.list(ref.task_id)).filter(record => record.path === source.record.path);
    if (records.length !== 1 || !same(records[0], source.record)) throw Error("pipeline_retained_storyboard_record_mismatch");
    const request = {phase: "storyboard" as const, task_id: run.task_id, pipeline_id: owner.run.pipeline_id, context: owner.checkpoint.context, document: owner.document};
    // The existing historical resolver preserves completed media after future-progression cancellation,
    // but still rejects a cancelled/unknown original operation or foreign scope. A definite
    // failed producer's read-only receipt authenticates bytes after a disk remount as well.
    const original = await this.#original(request, signal, true, true, false, failedRead);
    if (!same(original.owner, owner) || !same(original.run, run)) throw Error("pipeline_retained_storyboard_original_mismatch");
    const terminal = await this.#owners.getPublication(ownerId);
    // A definite failed producer may retain its already published labelled preview.
    // The original owner, receipt and bytes still prove this read; no producer effect is granted.
    const publication = await this.readStoryboardPublication(ownerId, signal, failedRead ? "retained-read" : "current");
    if (!terminal || terminal.owner_digest !== compositionDigest(owner) || publication.owner_id !== ownerId ||
        !same(publication.receipt_ref, terminal.receipt_ref)) throw Error("pipeline_retained_storyboard_publication_mismatch");
    await verifiedCompositionBytes(this.options.artifacts, ref, source.record, signal);
    const checked = await this.#original(request, signal, true, true, false, failedRead);
    const [current, historical, currentTerminal] = await Promise.all([
      sessions.get(sessionId), sessions.getDocument(sessionId, owner.document.revision), this.#owners.getPublication(ownerId),
    ]);
    signal.throwIfAborted();
    if (!same(current, state) || !same(historical, producing) || !same(checked.owner, owner) || !same(checked.run, run) ||
        !same(currentTerminal, terminal)) throw Error("pipeline_retained_storyboard_changed_during_verification");
    return true;
  }
  /** Read-only report facts from the same exact owner and verified native publication. */
  async readQualityPublication(ownerId:string,signal:AbortSignal){
    const owner=await this.#owners.get(ownerId),terminal=owner&&await this.#owners.getPublication(ownerId);
    if(!owner||!terminal||owner.run.origin.kind!=="creation")throw Error("quality_original_publication_missing");
    const original=await this.#original({...(owner.phase.kind==="storyboard"?{phase:"storyboard" as const,...(owner.phase.feedback_derivation?{feedback_derivation:owner.phase.feedback_derivation}:{})}:{}),task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,context:owner.checkpoint.context,document:owner.document},signal,true,true);
    if(!same(original.owner,owner)||(owner.phase.kind==="storyboard"?!["running","awaiting_review","completed"].includes(original.run.status):original.run.status!=="completed"))throw Error("quality_original_publication_unavailable");
    return this.#readVerifiedPublication(owner,terminal,signal);
  }
  /** Already sealed output proof for the project publication owner, with no renderer or kernel authority. */
  async readProjectReconciliationPublication(admission: CreationAdmissionV2, run: TaskRunV1, ownerId: string, signal: AbortSignal) {
    if ("kind" in admission.request || admission.request.pipeline_id !== "short-drama" ||
        run.task_id !== admission.task_id || run.pipeline_id !== admission.request.pipeline_id ||
        run.pipeline_version !== admission.request.pipeline_version || run.origin?.kind !== "creation" ||
        run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id ||
        (run.status !== "completed" && (run.status !== "failed" || run.error?.code !== "WORKFLOW_FAILED" || run.error.retryable))) {
      throw Error("drama_project_reconciliation_original_run");
    }
    const identity = pipelineRunCompositionIdentitySchema.parse({ task_id: run.task_id, created_at: run.created_at,
      pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, provider_invocation_scope: run.provider_invocation_scope, origin: run.origin });
    if (ownerId !== `pipeline_${compositionDigest(identity)}`) throw Error("drama_project_reconciliation_original_owner");
    const owner = await this.#owners.get(ownerId), terminal = owner && await this.#owners.getPublication(ownerId);
    if (!owner || !terminal || owner.phase.kind !== "final" || !same(owner.run, identity) ||
        owner.snapshots.creation?.admission_digest !== compositionDigest(admission) || !same(owner.request, admission.request) ||
        owner.request_digest !== admission.input_digest) throw Error("drama_project_reconciliation_original_owner");
    const original = await this.#original({ task_id: run.task_id, pipeline_id: "short-drama", context: owner.checkpoint.context,
      document: owner.document }, signal, true, true);
    if (!same(original.owner, owner) || !same(original.run, run)) throw Error("drama_project_reconciliation_original_owner");
    return this.#readVerifiedPublication(owner, terminal, signal);
  }
  async #readVerifiedPublication(owner:PipelineRunCompositionRecord,terminal:PipelineRunCompositionPublication,signal:AbortSignal){
    const execution=await this.#publicationExecution(owner,terminal,signal);
    if(!execution||terminal.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document)||execution.binding.document_digest!==compositionDigest(owner.document))throw Error("quality_original_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async()=>{throw Error("quality_publication_is_readonly");}}});
    return {owner,publication:await common.verifyPublished(execution.binding,terminal.receipt_ref,signal,execution.originalPolicy)};
  }
  /** Read a published movie for the current interactive checkpoint, including confirmation before kernel resume. */
  async verifyDramaCompositionReview(raw:PipelineCheckpointV1,signal:AbortSignal):Promise<ArtifactRef>{
    const checkpoint=pipelineCheckpointSchema.parse(raw),taskId=checkpoint.task_id;
    const stage=checkpoint.completed_stage==="post_production"&&checkpoint.next_stage==="finalize"?"rough_cut":
      checkpoint.completed_stage==="finalize"&&checkpoint.next_stage===null?"final":undefined;
    if(!stage||checkpoint.pipeline_id!=="short-drama"||!same(await this.options.checkpoints.load(taskId),checkpoint))throw Error("drama_review_original_checkpoint");
    const context=shortDramaContextSchema.parse(checkpoint.context),run=await this.options.tasks.loadRun(taskId);
    if(!run||run.origin?.kind!=="creation"||!["running","awaiting_review"].includes(run.status))throw Error("drama_review_original_run");
    const {operation_id,task_session_id}=run.origin,authority=this.options.creationAuthority;
    if(!authority||!this.options.sessions)throw Error("drama_review_original_authority");
    const resolve=()=>authority.resolveProducerOwner(operation_id,signal);
    const {parent,run:originalRun}=await resolve(),state=await this.options.sessions.get(task_session_id);
    const operation=state?.operations.find(row=>row.id===operation_id),plan=context.production_plan;
    if(!same(originalRun,run)||!state||state.session.task_session_id!==task_session_id||!operation?.dispatched_at||operation.cancel_requested_at||
        !["running","dispatched"].includes(operation.status)||state.session.execution_policy.mode!=="interactive"||
        canAdvanceCreationStage(state.session.execution_policy,stage,state.document.revision)||!plan||!same(plan.document,state.document)||
        parent.task_id!==taskId||parent.task_session_id!==task_session_id||parent.operation_id!==operation_id||parent.document.id!==state.document.id||
        "kind" in parent.request||parent.request.pipeline_id!=="short-drama"||!same(checkpoint.original_request,parent.request)||
        checkpoint.request_sha256!==parent.input_digest||!same(context.input,parent.request.input))throw Error("drama_review_original_work");
    const phaseId=`producer_${compositionDigest([parent.identity_digest,checkpoint,stage]).slice(0,48)}`;
    if(state.session.pending_review&&state.session.pending_review.id!==phaseId)throw Error("drama_review_original_work");
    const stages=new NativeProductionStageStore({artifacts:this.options.artifacts,admission:parent,originalAdmission:async()=> (await resolve()).parent});
    if(!context.production_work||!context.composition||!same(await stages.read("composition",signal),context.composition))throw Error("drama_review_original_composition");
    const publication=z.object({owner_id:z.string()}).passthrough().parse(await this.#readOriginalJson(context.composition,taskId,signal,1_000_000));
    const owner=await this.#owners.get(publication.owner_id),terminal=owner&&await this.#owners.getPublication(owner.id);
    if(!owner||!terminal||owner.phase.kind!=="final"||!same(owner.run.origin,run.origin)||owner.checkpoint.completed_stage!=="produce_assets"||
        owner.checkpoint.next_stage!=="post_production")throw Error("drama_review_original_composition");
    const request={task_id:taskId,pipeline_id:"short-drama" as const,context:owner.checkpoint.context,document:owner.document};
    const original=await this.#original(request,signal,true);
    if(!same(original.owner,owner)||!same(original.run,run))throw Error("drama_review_original_run");
    await this.#originalJson(context.production_work,owner.document,taskId,signal);
    // The runner adds the composition reference after post-production, then the native output and
    // inventory after finalize. Every other field must still match the original producing checkpoint.
    const expectedContext={...owner.checkpoint.context,composition:context.composition};
    if(stage==="final"){
      const final=dramaFinalRecordSchema.parse(await stages.read("final",signal)),output=final.output;
      if(!same(final.composition,context.composition)||!same(output,context.output)||!same(output.snapshot,context.snapshot))throw Error("drama_review_original_final");
      Object.assign(expectedContext,{output,inventory:output.inventory,verified:true});
      await this.#readOriginalJson(output.assessment,taskId,signal,1_000_000);
    }
    if(!same(checkpoint,{...owner.checkpoint,completed_stage:checkpoint.completed_stage,next_stage:checkpoint.next_stage,
        updated_at:checkpoint.updated_at,context:expectedContext}))throw Error("drama_review_original_checkpoint");
    const {publication:native}=await this.#readVerifiedPublication(owner,terminal,signal);
    if(!same(await this.#publication(owner,native,signal),publication))throw Error("drama_review_original_publication");
    if(context.output)assertDramaDeliveryPublication(context.output,native);
    if(run.status==="awaiting_review"){
      const proof=state.pipeline_stage_review,work={id:state.document.id,revision:state.document.revision};
      const review={schema_version:1,phase_id:phaseId,stage,work,request_digest:parent.input_digest,
        checkpoint_digest:compositionDigest(checkpoint),artifacts:[native.video.artifact]};
      if(!same(run.review,review)||!proof||proof.phase_id!==phaseId||proof.stage!==stage||proof.pipeline_id!==checkpoint.pipeline_id||
          proof.task_id!==taskId||proof.operation_id!==operation_id||proof.request_digest!==review.request_digest||
          proof.checkpoint_digest!==review.checkpoint_digest||!same(proof.artifacts,review.artifacts)||
          !same(proof.work,{...work,digest:compositionDigest(state.document)}))throw Error("drama_review_original_confirmation");
    }
    const fresh=await this.#original(request,signal,true);
    if(!same(fresh,original)||!same(await this.options.sessions.get(task_session_id),state)||!same(await this.options.checkpoints.load(taskId),checkpoint))throw Error("drama_review_original_changed");
    signal.throwIfAborted();return native.video.artifact;
  }
  async verifyPublication(request: Omit<FullPipelineCompositionRequest, "context"> & { readonly publication: FullPipelineCompositionPublication }, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const owner = await this.#owners.get(request.publication.owner_id);
    const terminal = owner && await this.#owners.getPublication(owner.id);
    if (!owner || !terminal || owner.run.task_id !== request.task_id || owner.run.pipeline_id !== request.pipeline_id || !same(owner.document, request.document)) throw Error("pipeline_composition_original_terminal_missing");
    const original = await this.#original({ ...request, context: owner.checkpoint.context }, signal, true);
    if (!same(original.owner, owner) || original.run.status !== "running" && !(original.run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation)) throw Error("pipeline_composition_original_binding_conflict");
    const execution = await this.#publicationExecution(owner,terminal,signal);
    if (!execution || terminal.owner_digest !== compositionDigest(owner)) throw Error("pipeline_composition_original_terminal_missing");
    const common = new CompositionExecutionService({ ...this.options, styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root), store: this.#executions, authority: { resolve: async () => { throw Error("pipeline_publication_verification_is_readonly"); } } });
    const verified = await this.#publication(owner, await common.verifyPublished(execution.binding, terminal.receipt_ref, signal,execution.originalPolicy),signal);
    if (!same(verified, request.publication)) throw Error("pipeline_composition_publication_mismatch");
  }
  async compose(request: FullPipelineCompositionRequest, signal: AbortSignal): Promise<FullPipelineCompositionPublication> {
    const { owner } = await this.#original(request, signal), intent = intentOf(owner);
    const common = new CompositionExecutionService({ ...this.options, styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root), store: this.#executions, authority: { resolve: async (requested, active, original) => {
      if (!same(requested, intent)) throw Error("pipeline_composition_execution_identity_mismatch");
      return this.#authorized(request, active, original);
    }, verifyDerivative: async (binding, active) => {
      // A derivative requires an existing original and fresh authority, including an applying feedback slot.
      const current = await this.#original(request, active, true, false, true);
      const live = current.run.status === "running" || current.run.status === "awaiting_review" && current.owner.phase.kind === "storyboard" && Boolean(current.owner.phase.feedback_derivation);
      if (!live || !same(current.owner, owner) || !same(binding.intent, intent) || binding.owner_digest !== compositionDigest(owner) || binding.task_id !== owner.run.task_id || !same(binding.scope, owner.scope) || !same(binding.document, owner.document) || binding.document_digest !== owner.document_digest || !same(binding.variant, owner.variant) || !same(binding.budget, owner.budget) || !same(binding.styles, owner.styles) || !same(binding.sources, owner.sources.map(source => ({ original: source.original, artifact: source.artifact, evidence: compositionSourceEvidenceSchema.parse(source.evidence) })))) throw Error("pipeline_composition_derivative_authority_mismatch");
    } } });
    const terminal = await this.#owners.getPublication(owner.id);
    if (terminal) {
      const original = await this.#publicationExecution(owner,terminal,signal);
      if (!original || terminal.owner_digest !== compositionDigest(owner)) throw Error("pipeline_composition_original_terminal_missing");
      return this.#publication(owner, await common.verifyPublished(original.binding, terminal.receipt_ref, signal,original.originalPolicy),signal);
    }
    const repair=await this.#repairRecord(owner,signal);
    const executor=repair?new CompositionExecutionService({...this.options,styleRenderAttempts:new FileStyleRenderAttemptStore(this.options.root),store:this.#executions,authority:{resolve:async(requested,active,original)=>{if(!same(requested,repair.record.child_intent))throw Error("local_repair_child_intent_changed");const authorized=await this.#repairAuthority(owner,repair,request,active);if(original)assertLocalRepairBinding(repair.record,repair.parent.binding,original);return authorized;},verifyDerivative:async(binding,active)=>{await this.#repairAuthority(owner,repair,request,active);assertLocalRepairBinding(repair.record,repair.parent.binding,binding);}}}):common;
    const result = await executor.reconcile(repair?.record.child_intent??intent, signal);
    if (result.status !== "ready") throw Error(`pipeline_composition_pending_${result.stage}_${result.reason}`);
    await this.#owners.complete({ schema_version: 1, id: owner.id, owner_digest: compositionDigest(owner), receipt_ref: result.receipt_ref,...(repair?{local_repair:localRepairLink(repair.record,result.binding)}:{}) });
    return this.#publication(owner, result,signal);
  }
}

function ownerSourceInput(input: unknown, pipeline: string) {
  const parsed = pipeline === "standard" ? standardInputSchema.safeParse(input) : assetBasedInputSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
