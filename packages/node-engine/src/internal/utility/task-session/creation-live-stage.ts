import {defaultStyleLayout, styleComponentTypes, taskOwnershipScope, videoCreationDocumentSchema} from "@onepix/domain";
import {resolveSeriesAuthoringOwner,seriesAuthoringIterationAudio,seriesAuthoringRetainedReader} from "../series/authoring-owner.js";
import {resolveRecoveredCloudSource} from "../provider/cloud-source.js";
import {resolveCreationFileArtifact} from "./creation-file-references.js";
import {TaskResourceStore} from "@onepix/persistence";
import {resolveCreationAdoptedImage} from "../assets/adopted-image-sources.js";
import {inheritFailedContinueMotion} from "./creation-failed-continue-motion.js";
import {creationStageTaskId} from "./cancelled-pipeline-recovery.js";
import {failedContinueExecutionRoot} from "./creation-failed-continue.js";
import {prepareCreationExecutionRequest} from "./creation-execution-policy.js";
import {assertCreationContinuityCapabilities} from "./creation-continuity-capabilities.js";
import { requireVideoCreationDocument, type CreationArtifactRevisionRef, type VideoCreationDocumentV2 } from "@onepix/domain";
import {resolveCreationDocumentSource} from "./creation-document-source.js";
import {assertContinuityNativeProductionForPlanning,assertContinuityAuthoring,creationContinuityReadiness,NativeContinuityShotError,creationAssetAnalysisCommandSchema,creationAssetAnalysisInputSchema,creationAssetAnalysisOutputSchema} from "@onepix/application";
import {providerConfigSnapshotSchema} from "@onepix/model-ports";
import {compositionLimits,mediaLimits} from "@onepix/media";
import { resolveCreationWorkspaceArtifact } from "./creation-source-adoption.js";
import { resolveCreationResearchArtifact } from "./creation-research-artifacts.js";
import { currentCreationIntent } from "./creation-intent.js";
import { retainedFinalAudioBase } from "./creation-retained-final-audio.js";
import { z } from "zod";
import { compositionDocumentForVariant, compositionVariantSchema, selectedCompositionArtifacts } from "@onepix/application";
import { FileProducerCheckpointStore } from "@onepix/persistence";
import type { AgentCommandDefinition } from "@onepix/agent-execution";
import { projectProductionContinuation } from "@onepix/agent-execution";
import { createHash } from "node:crypto";
import { canonicalCreationValue, inheritPipelineVisualIntent, CreationOperationService, type CreationStateV2, type PrepareCreationOperationInput, type CreationOperationLookup } from "@onepix/application";
import { CreationExecutionInputFailure,agentExecutionRequestSchema,normalizeCreationNativeStyleAuthoring,type CreationExecutionSemanticReason } from "@onepix/agent-planning";
import { creationAdmissionSchema, creationAdmissionIdentity, creationAdmissionAuthorization, creationAppliedResourceProof, type CreationAdmissionV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { pipelineRequestSchema } from "@onepix/domain";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import type { CreationRunnerDependencies } from "@onepix/agent-execution";
import type { CreationModelIdentityV1 } from "../agent/runtime-factory.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
type StagePurpose = "production" | "analysis" | "compose";

function assertLiveContinuityReady(document: VideoCreationDocumentV2): void {
  const issue = creationContinuityReadiness(document)[0];
  if (!issue) return;
  const requirements = ["document", "continuity", "requirements"];
  const requirement = document.continuity?.requirements?.findIndex(row => row.id === issue.requirement_id) ?? -1;
  const shot = document.shots.findIndex(row => row.id === issue.shot_id);
  const pin = document.continuity?.visual_pins.findIndex(row => row.id === issue.pin_id) ?? -1;
  const path = issue.code === "visual_association_missing" && shot >= 0 ? ["document", "shots", shot, "continuity", "visuals"]
    : issue.code === "visual_artifact_missing" ? ["document", "artifacts"]
    : issue.code === "visual_pin_unlocked" && pin >= 0 ? ["document", "continuity", "visual_pins", pin, "locked"]
    : issue.code === "visual_pin_missing" ? ["document", "continuity", "visual_pins"]
    : issue.code === "visual_input_required" && requirement >= 0 ? [...requirements, requirement, "visual_inputs"]
    : issue.code === "shot_missing" && requirement >= 0 ? [...requirements, requirement, "shot_ids"] : requirements;
  throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"custom",path,
    constraint:issue.code==="declaration_required"?"continuity_declaration_required":"continuity_not_ready"}]}, `creation_continuity_not_ready:${issue.code}`);
}

const continuityPaths = {
  "creation_authoring_font_pin_unaccepted": ["input", "authoring", "style_selection"],
  "creation_continuity_authoring:native_preparation_required": ["kind"],
  "creation_continuity_authoring:shot_missing": ["input", "authoring", "shots"],
  "creation_continuity_authoring:source_strategy_conflict": ["input", "authoring", "shots"],
  "creation_continuity_authoring:style_selection_changed": ["input", "authoring", "style_selection"],
  "creation_continuity_native:recipe_invalid": ["input"],
  "creation_continuity_native:work_mismatch": ["input", "work"],
  "creation_continuity_native:shot_identity_mismatch": ["input", "shots"],
  "creation_continuity_native:subject_missing": ["input", "instances"],
  "creation_continuity_native:invariants_missing": ["input", "asset_preparation", "plan", "assets"],
  "creation_continuity_native:reference_missing": ["input", "asset_preparation", "plan", "assets"],
  "creation_continuity_native:reference_role_unsupported": ["kind"],
  "creation_continuity_native:voice_mismatch": ["input", "characters"],
} as const satisfies Partial<Record<CreationExecutionSemanticReason, readonly string[]>>;

function reportLiveContinuityFailure(error: unknown): never {
  if (!(error instanceof Error)) throw error;
  const reason = error.message;
  if (error instanceof NativeContinuityShotError && error.shotNumber > 0 && error.shotNumber <= 128 && (
      reason === "creation_continuity_native:subject_not_in_shot" || reason === "creation_continuity_native:reference_missing" ||
      reason === "creation_continuity_native:voice_mismatch" || reason === "creation_continuity_native:voice_pin_ambiguous")) {
    const path = ["input", "shots", error.shotNumber - 1];
    if (reason === "creation_continuity_native:voice_pin_ambiguous") path.push("dialogue_cues");
    throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"invalid_value",path}]}, reason);
  }
  if (Object.hasOwn(continuityPaths, reason)) {
    const known = reason as keyof typeof continuityPaths;
    throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"invalid_value",path:[...continuityPaths[known]]}]}, known);
  }
  throw error;
}

function retainedMedia(document: VideoCreationDocumentV2) {
  return {
    output: document.brief.output,
    timeline: document.timeline,
    audio: document.audio_tracks,
    visuals: document.shots.map(({ id, duration_frames, selected_visual, visual_motion }) => ({ id, duration_frames, selected_visual, visual_motion })),
    sources: selectedCompositionArtifacts(document),
  };
}

const retainedExportVariant = { id: "authored", revision: 0, kind: "authored", purpose: "export", policy_version: "composition-v1", title_policy: "first_visual_shot" } as const;
const hasMaterializedSources = (sources: ReturnType<typeof selectedCompositionArtifacts>) =>
  sources.length > 0 && !sources.some(source => "placeholder" in source && source.placeholder);

function matchesRetainedMedia(before: VideoCreationDocumentV2, current: VideoCreationDocumentV2) {
  try {
    compositionDocumentForVariant(current, retainedExportVariant);
    const media = retainedMedia(current);
    return hasMaterializedSources(media.sources) && same(retainedMedia(before), media);
  } catch {
    return false;
  }
}

/** Classify edits to music or effects without extending the retained film's authority.
 * The composition path separately resolves each selected source's file and custody. */
export function matchesRetainedAudioDelta(before: VideoCreationDocumentV2, current: VideoCreationDocumentV2): boolean {
  const { revision: beforeRevision, audio_tracks: beforeTracks, artifacts: beforeArtifacts, ...beforeFilm } = before;
  const { revision: currentRevision, audio_tracks: currentTracks, artifacts: currentArtifacts, ...currentFilm } = current;
  if (currentRevision <= beforeRevision || same(beforeTracks, currentTracks) || !same(beforeFilm, currentFilm)) return false;

  const originalLocks = new Set(beforeTracks.filter(track => track.locked).map(track => track.id));
  const protectedTrack = (track: VideoCreationDocumentV2["audio_tracks"][number]) =>
    originalLocks.has(track.id) || (track.role !== "music" && track.role !== "effect");
  if (!same(beforeTracks.filter(protectedTrack), currentTracks.filter(protectedTrack))) return false;

  const artifactKey = ({ id, revision }: CreationArtifactRevisionRef) => JSON.stringify([id, revision]);
  const additions = new Map(currentArtifacts.map(artifact => [artifactKey(artifact), artifact]));
  for (const artifact of beforeArtifacts) {
    const key = artifactKey(artifact);
    if (!same(artifact, additions.get(key))) return false;
    additions.delete(key);
  }
  const soundtrackSources = new Set(currentTracks.filter(track => !protectedTrack(track)).flatMap(track => track.clips.map(clip => artifactKey(clip.artifact))));
  if ([...additions].some(([key, artifact]) => artifact.kind !== "audio" || !soundtrackSources.has(key))) return false;
  if (!videoCreationDocumentSchema.safeParse(current).success) return false;

  try {
    compositionDocumentForVariant(current, retainedExportVariant);
    return hasMaterializedSources(selectedCompositionArtifacts(current));
  } catch {
    return false;
  }
}

/** Original JSON stage admission is also the immutable preparation record. No second effect ledger. */
export class DesktopCreationLiveStage {
 constructor(readonly entry: DesktopCreationEntry, readonly model: CreationModelIdentityV1|undefined, readonly continuationId?:string, readonly executionInputs?:()=>Promise<import("@onepix/agent-contracts").CreationExecutionInputsV1>) {}
 async authorization(state: CreationStateV2, purpose: StagePurpose = "production") {
  const intent=await currentCreationIntent(this.entry,state.session.task_session_id,this.continuationId);
  const initial = intent?.grant ?? await this.entry.initializations.get(state.session.task_session_id);
  if (!initial?.creation_authorization) throw Error("creation_stage_authorization_required");
  await this.entry.journal.visit(state.session.task_session_id,event=>{if(event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."&&event.sequence>(intent?.activation.sequence??-1))throw Error("creation_cancelled_requires_new_intent");});
  const {schema_version:_v,identity_digest,created_at:_at,...input}=initial;
  if (digest(input)!==identity_digest || state.session.scope!==initial.scope || state.session.project_id!==initial.project_id || state.document.id!==initial.document.id) throw Error("creation_stage_owner_changed");
  const owner=await new FileWorkspaceOwnerStore(this.entry.dependencies.root).get(state.session.task_session_id);
  if(!owner || owner.revoked || owner.original_sha256!==(intent?.grant.original_owner.identity_digest??identity_digest) || owner.scope.kind!==initial.scope || (owner.scope.kind==="project"?owner.scope.project_id:undefined)!==initial.project_id)throw Error("creation_stage_workspace_owner_unavailable");
  const policy=state.session.execution_policy;
  const before=intent?.grant.document;
  const unapproved=policy.mode==="plan_review"&&policy.approved_plan_revision===null;
  const preplanAnalysis=unapproved&&purpose==="analysis"&&Boolean(initial.analysis_scope);
  let preplanComposition = false;
  if (unapproved && purpose === "compose" && intent?.grant.retained_final_composition === true &&
      initial.creation_authorization.capabilities.includes("creation.compose") && state.session.phase === "working" &&
      state.session.current_stage === "final" && !state.session.pending_review &&
      before?.work_kind === "video" && state.document.work_kind === "video") {
    preplanComposition = !intent.grant.retained_final_audio_base &&
      state.document.revision > before.revision && matchesRetainedMedia(before, state.document);
    if (!preplanComposition) {
      const audioBase = await retainedFinalAudioBase(this.entry, intent.grant);
      preplanComposition = Boolean(audioBase && matchesRetainedAudioDelta(audioBase, state.document));
    }
  }
  let original: CreationAdmissionV2 | undefined;
  if(policy.mode==="plan_review") {
   if(unapproved&&!preplanAnalysis&&!preplanComposition)throw Error("creation_stage_plan_not_approved");
   if(policy.approved_plan_revision!==null)original=await this.approvedPlan(state,policy.approved_plan_revision,intent?.activation.sequence);
  }
  const root=await this.entry.initializations.get(state.session.task_session_id)??(intent?.grant.original_owner.source==="admission"?await this.entry.admissions.get(intent.grant.original_owner.operation_id):undefined);
  if(!root||root.identity_digest!==owner.original_sha256)throw Error("creation_allowance_original_missing");
  const parent_allowance=state.parent_allowance??{schema_version:1 as const,owner_id:root.identity_digest,version:0,...root.budget};
  const budget=original?.budget ?? initial.budget;
  const composition=preplanComposition?{preplan_composition:true as const}:{};
  const capabilities=preplanComposition?["creation.compose"]:preplanAnalysis?["asset.analysis"]:
    original && !("kind" in original.request) ? [original.request.pipeline_id,...(original.analysis_scope?["asset.analysis"]:[])] : initial.creation_authorization.capabilities;
  return { initial, owner, original, grant: {...(preplanAnalysis?{preplan_analysis:true as const}:{}),...composition,parent_allowance,allowance_owner_digest:parent_allowance.owner_id,...(intent?{grant_digest:intent.grant.identity_digest}:{}),scope:initial.scope,...(initial.project_id?{project_id:initial.project_id}:{}),capabilities,input_revision:policy.mode==="direct"?policy.submitted_input_revision:state.document.revision,approved_plan_revision:policy.mode==="plan_review"?policy.approved_plan_revision:null,...budget},
   source:{kind:intent?"intent" as const:original?"approved_plan" as const:"initialization" as const,operation_id:intent?.grant.operation_id??original?.operation_id??initial.operation_id,identity_digest:intent?.grant.identity_digest??original?.identity_digest??initial.identity_digest,approved_plan_revision:policy.mode==="plan_review"?policy.approved_plan_revision:null,...composition} };
 }
 private async approvedPlan(state:CreationStateV2,revision:number,intentSequence:number|undefined){
  const metadata=await this.entry.dependencies.metadata.get(state.session.task_session_id),agent=metadata?.current_agent_session_id;
  const binding=agent?await this.entry.planning.getBinding(agent):undefined;
  if(!metadata||metadata.task_session_id!==state.session.task_session_id||taskOwnershipScope(metadata).kind!==state.session.scope||metadata.project_id!==state.session.project_id||!agent||!binding||binding.agent_session_id!==agent||binding.attempt.task_session_id!==state.session.task_session_id||binding.attempt.scope!==state.session.scope||binding.attempt.project_id!==state.session.project_id||binding.attempt.document.id!==state.document.id||intentSequence!==undefined&&(binding.attempt.journal_revision??0)<=intentSequence)throw Error("creation_stage_plan_binding_mismatch");
  let original:CreationAdmissionV2|undefined,selectedApproval=-1,lastApproval=-1;
  for(const operation of state.operations){
   const admission=await this.entry.admissions.get(operation.id);
   if(admission?.source.kind!=="approved_plan"||admission.source.plan_revision!==revision)continue;
   const approvalOperation=`approve_${digest(admission.operation_id)}`,receipt=state.receipts.find(row=>row.operation_id===approvalOperation),approvalIdentity=digest({kind:"set_policy",task_session_id:state.session.task_session_id,operation_id:approvalOperation,execution_policy:state.session.execution_policy});
   const afterIntent=intentSequence===undefined||(admission.intent_journal_revision??0)>intentSequence;
   if(afterIntent&&receipt?.command_identity===approvalIdentity)lastApproval=Math.max(lastApproval,receipt.revision);
   if(admission.source.bundle.agent_session_id!==agent)continue;
   const bundle=admission.source.bundle;
   if(!afterIntent||admission.task_session_id!==state.session.task_session_id||admission.scope!==state.session.scope||admission.project_id!==state.session.project_id||admission.document.id!==state.document.id||admission.identity_digest!==digest(creationAdmissionIdentity(admission))||admission.input_digest!==digest(admission.request)||bundle.plan_id!==binding.plan_id||bundle.bundle_digest!==binding.bundle_digest||bundle.context_digest!==binding.context_digest||!same(admission.document,binding.attempt.document)||admission.input_revision!==binding.attempt.input_revision||"kind" in admission.request||bundle.execution_request.kind!==admission.request.pipeline_id||!same(bundle.execution_request.input,admission.request.input)||operation.input_digest!==admission.input_digest||operation.input_revision!==admission.input_revision||operation.document_revision!==admission.document.revision||operation.capability!==admission.request.pipeline_id||!same(operation.resource_versions,admission.document.resource_bindings)||!same(operation.authorization,creationAdmissionAuthorization(admission))||!receipt||receipt.command_identity!==approvalIdentity||receipt.document_revision!==admission.document.revision)throw Error("creation_stage_plan_binding_mismatch");
   if(original)throw Error("creation_stage_plan_ambiguous");original=admission;selectedApproval=receipt.revision;
  }
  if(!original)throw Error("creation_stage_plan_original_missing");
  if(selectedApproval!==lastApproval)throw Error("creation_stage_plan_binding_mismatch");
  return original;
 }
 async approvedExecutionRequest(state:CreationStateV2){
  if(state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision===null)return;
  const {original}=await this.authorization(state);
  if(!original||original.source.kind!=="approved_plan"||"kind" in original.request)throw Error("creation_stage_plan_original_missing");
  return {agent_session_id:original.source.bundle.agent_session_id,plan_id:original.source.bundle.plan_id,plan_revision:original.source.plan_revision,bundle_digest:original.source.bundle.bundle_digest,input_digest:original.input_digest,request:{kind:original.request.pipeline_id,input:original.request.input}};
 }
 async requireExecutionInputs(){if(!this.executionInputs)throw Error("creation_execution_inputs_unavailable");return this.executionInputs();}
 /** A missing semantic check is a recoverable next action, never a new review or spending grant. */
 reviewCheck:NonNullable<CreationRunnerDependencies["generation"]["reviewCheck"]>=async(state,stage,signal)=>{
  if(stage!=="final"||state.document.work_kind!=="video"||!state.document.continuity?.requirements?.length)return;
  const quality=this.entry.dependencies.quality;
  if(!quality?.analysisSource)return;
  const current=await quality.current(state.session.task_session_id,signal);
  if(!current||current.status!=="current"||current.report.subject!=="video"||current.report.analysis?.length)return;
  const auth=await this.authorization(state,"analysis"),scope=auth.initial.analysis_scope;
  if(!scope?.modes.includes("video")||!scope.selections.vision||!scope.snapshot||!auth.grant.capabilities.includes("asset.analysis"))return;
  if(auth.original&&(!auth.original.analysis_scope||!same(auth.original.analysis_scope,scope)))return;
  // Leave explicit not-covered findings when the original allowance cannot fund the check.
  const calls=(state.model_calls?.length??0)+state.operations.reduce((sum,op)=>sum+(op.provider_calls?.length??0),0);
  const budgets=[auth.grant,state.parent_allowance].filter(value=>value!==undefined);
  if(budgets.some(budget=>budget.max_calls!==null&&calls+3>budget.max_calls||budget.max_tool_calls!==undefined&&budget.max_tool_calls!==null&&(state.tool_calls?.length??0)>=budget.max_tool_calls))return;
  const artifact=current.publication.output;
  for(const operation of state.operations.filter(op=>op.capability==="asset.analysis"&&op.status==="failed"&&op.document_revision===state.document.revision)){
   const original=await this.entry.admissions.get(operation.id);
   if(original&&!("kind" in original.request)&&original.request.pipeline_id==="asset.analysis"){
    const input=creationAssetAnalysisInputSchema.parse(original.request.input);
    if(input.mode==="video"&&!input.transition_frames&&!input.video_frame_range&&input.source.kind==="composition-publication"&&same(input.source.artifact,artifact))return;
   }
  }
  const source=await quality.analysisSource(state.session.task_session_id,artifact,signal);
  if(source.proof.record.size>scope.limits.max_source_bytes)return;
  const comparisons:NonNullable<Awaited<ReturnType<NonNullable<CreationRunnerDependencies["generation"]["reviewCheck"]>>>>["comparisons"]=[];
  for(const requirement of state.document.continuity.requirements){
   if(requirement.kind==="style")continue;
   for(const input of requirement.visual_inputs){
    const pin=state.document.continuity.visual_pins.find(pin=>pin.id===input.pin_id),value=pin&&state.document.artifacts.find(item=>item.id===pin.artifact.id&&item.revision===pin.artifact.revision);
    if(value?.kind!=="image"||typeof value.content==="string"||comparisons.some(row=>same(row.artifact,value.content))||comparisons.length>=3)continue;
    comparisons.push({role:"reference",purpose:requirement.kind==="character"?"identity":requirement.kind,artifact:value.content});
   }
  }
  return {artifact,...(comparisons.length?{comparisons}:{})};
 };
 async recoverYieldedContinuityFailure(admission:CreationAdmissionV2,signal:AbortSignal,verifyOwner:()=>Promise<void>){
  return this.finishContinuityAnalysis(admission,signal,false,verifyOwner);
 }
 private async finishContinuityAnalysis(admission:CreationAdmissionV2,signal:AbortSignal,assessed:boolean,verifyYieldedOwner?:()=>Promise<void>){
  const state=await this.entry.sessions.get(admission.task_session_id),pending=state?.pending_continuity_analysis;
  if(!state||!pending||pending.document_revision!==state.document.revision)return false;
  const producer=state.operations.find(op=>op.id===pending.pipeline_operation_id);
  if(!producer||producer.status!=="succeeded"||producer.outcome?.status!=="succeeded"||producer.cancel_requested_at)return false;
  const originalProducer=await this.entry.admissions.get(producer.id),attempt=state.operations.find(op=>op.id===admission.operation_id);
  const outcome=attempt?.outcome;
  if(!originalProducer||originalProducer.task_session_id!==admission.task_session_id||!attempt||!outcome||!["succeeded","failed"].includes(attempt.status)||outcome.status!==attempt.status||attempt.cancel_requested_at)return false;
  const outputs=producer.outcome.artifacts;
  const authentic=async(owner:CreationAdmissionV2,operation:typeof producer)=>{
   if(operation.cancel_requested_at||operation.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")||owner.input_digest!==digest(owner.request)||owner.identity_digest!==digest(creationAdmissionIdentity(owner))||!same(await this.entry.originalAdmission(owner.task_id),owner)||!same(await this.entry.lookup(owner),operation.outcome))return false;
   if(owner.source.kind==="stage")await this.verify(owner,false);
   return true;
  };
  const current=async()=>{
   signal.throwIfAborted();
   try{
    await verifyYieldedOwner?.();
    const fresh=await this.entry.sessions.get(admission.task_session_id);
    if(!fresh||fresh.revision!==state.revision||!same(fresh.pending_continuity_analysis,pending)||!same(fresh.document,state.document)||!await authentic(originalProducer,producer)||!await authentic(admission,attempt))return false;
    const freshnessOwner=admission.operation_id!==producer.id?admission:originalProducer;
    let boundary=(freshnessOwner.intent_journal_revision??0)-1,decision:CreationJournalEventV2|undefined,action:CreationJournalEventV2|undefined,latestIntent=-1,previousIntent=-1;
    const recoveryTail:CreationJournalEventV2[]=[];
    await this.entry.journal.visit(admission.task_session_id,event=>{
     if(freshnessOwner.source.kind==="stage"){
      if(event.event_id===freshnessOwner.source.decision_event_id)decision=event;
      if(event.event_id===freshnessOwner.source.action_event_id)action=event;
     }
     if(event.payload.type==="user.message"||event.payload.type==="control.notice"){
      previousIntent=latestIntent;
      latestIntent=event.sequence;
     }
     if(verifyYieldedOwner){
      if(recoveryTail.length===4)recoveryTail.shift();
      recoveryTail.push(event);
     }
    });
    if(admission.operation_id===producer.id&&pending.adoption_journal_revision!==undefined)boundary=(pending.adoption_journal_revision??0)-1;
    else if(freshnessOwner.source.kind==="stage"){
     if(decision?.payload.type!=="model.decision"||action?.payload.type!=="action.intent"||decision.sequence>=action.sequence||action.payload.operation_id!==freshnessOwner.operation_id)return false;
     boundary=decision.sequence;
    }
    if(verifyYieldedOwner){
     const source=admission.source,head=await this.entry.journal.readHead(admission.task_session_id),cursor=head?.continuation,last=recoveryTail.at(-1);
     if(source.kind!=="stage"||outcome.status!=="failed"||decision?.payload.type!=="model.decision"||
        decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.asset.analyze"||
        decision.payload.decision.tool.version!=="1.0.0"||action?.stage!=="final"||action.document_revision!==fresh.document.revision||
        !last||head?.event_count!==last.sequence+1||cursor?.continuation_id!==source.continuation_id||cursor.status!=="yielded"||
        cursor.active_action||cursor.active_decision||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback)return false;
     const reason="recovery_not_allowed";
     const ownNotice=last.payload.type==="control.notice"&&last.event_id===`control_${digest(`${admission.operation_id}:blocked:${reason}`)}`&&
        last.payload.text===`Creation capability unavailable: ${reason}`&&!last.payload.restart_recovery;
     const [observed,response,yielded]=(ownNotice?recoveryTail.slice(0,-1):recoveryTail).slice(-3);
     if(observed?.payload.type!=="action.observation"||observed.payload.status!=="failed"||observed.payload.operation_id!==attempt.id||
        observed.payload.action_event_id!==source.action_event_id||observed.payload.continuation_id!==source.continuation_id||
        observed.payload.conversation_id||observed.sequence<=action.sequence||!same(observed.payload.output,outcome)||
        response?.payload.type!=="assistant.response"||response.payload.decision_event_id!==source.decision_event_id||
        response.payload.continuation_id!==source.continuation_id||response.payload.conversation_id||
        yielded?.payload.type!=="continuation.yield"||yielded.payload.continuation_id!==source.continuation_id||yielded.payload.reason!==reason||
        [observed,response,yielded,last].some(event=>event.stage!=="final"||event.document_revision!==fresh.document.revision))return false;
     if(ownNotice)latestIntent=previousIntent;
    }
    if(latestIntent>boundary)return false;
    const authorization=await this.authorization(fresh,"analysis");
    for(const owner of [originalProducer,admission])if(owner.source.kind==="stage"&&!same(owner.source.authorization,authorization.source))return false;
    if(originalProducer.source.kind==="approved_plan"&&!same(authorization.original,originalProducer))return false;
    if(outputs.some(ref=>!fresh.document.artifacts.some(item=>same(item.content,ref))))return false;
    if(admission.operation_id!==producer.id){
     if("kind"in admission.request||admission.request.pipeline_id!=="asset.analysis"||!same(admission.document,fresh.document))return false;
     const input=creationAssetAnalysisInputSchema.parse(admission.request.input);
     if(input.mode!=="video"||input.source.kind!=="composition-publication"||input.source.proof.publication.parent_operation_id!==producer.id||input.source.proof.work.digest!==digest(fresh.document)||!outputs.some(ref=>same(ref,input.source.kind==="composition-publication"?input.source.artifact:undefined)))return false;
     // A definite scoped failure can restore the final policy with unavailable findings.
     if(assessed?(outcome.status!=="succeeded"||input.transition_frames||input.video_frame_range):
        (outcome.status!=="failed"||outcome.error?.retryable!==false))return false;
     if(assessed){const quality=await this.entry.dependencies.quality?.current(admission.task_session_id,signal);if(!quality||quality.status!=="current"||!same(quality.publication.output,input.source.artifact)||!quality.report.analysis?.some(row=>row.operation_id===admission.operation_id))return false;}
    }
    return true;
   }catch(error){signal.throwIfAborted();return false;}
  };
  if(!await current())return false;
  const superseded=Error("creation_continuity_completion_superseded"),beforeCommit=async()=>{if(!await current())throw superseded;};
  try{
   await this.entry.sessions.submitReview({task_session_id:admission.task_session_id,operation_id:`continuity_review_${digest([admission.operation_id,pending]).slice(0,40)}`,expected_revision:state.revision,stage:"final",document_revision:state.document.revision,artifacts:state.document.artifacts.filter(item=>outputs.some(ref=>same(ref,item.content))).map(({id,revision})=>({id,revision})),summary:assessed?"Final output ready; sampled continuity assessment attached.":"Final output ready; continuity assessment unavailable. See the uncovered quality findings."},beforeCommit);
   return true;
  }catch(error){if(error!==superseded)throw error;return false;}
 }
 /** Normal completed generation stays in its original continuation until its authorized check settles. */
 settled:NonNullable<CreationRunnerDependencies["generation"]["settled"]>=async(operationId,signal)=>{
  const admission=await this.entry.admissions.get(operationId);if(!admission)return;
  const state=await this.entry.sessions.get(admission.task_session_id),pending=state?.pending_continuity_analysis;
  if(!state||!pending||pending.document_revision!==state.document.revision)return;
  const operation=state.operations.find(op=>op.id===operationId);if(!operation)return;
  if(pending.pipeline_operation_id===operationId&&operation.status==="succeeded"){
   const required=await this.reviewCheck(state,"final",signal);
   if(required)return {status:"required",required_action:{tool:{id:"creation.asset.analyze",version:"1.0.0"},input:{schema_version:2,...required,mode:"video",question:"Check declared continuity across shots: identity and apparent age, clothing, scene and art style."}}};
   return await this.finishContinuityAnalysis(admission,signal,false)?{status:"unavailable"}:undefined;
  }
  if(operation.capability!=="asset.analysis"||operation.status!=="failed"||"kind" in admission.request||admission.request.pipeline_id!=="asset.analysis")return;
  const input=creationAssetAnalysisInputSchema.parse(admission.request.input),current=await this.entry.dependencies.quality?.current(admission.task_session_id,signal);
  if(input.mode!=="video"||input.source.kind!=="composition-publication"||!current||current.status!=="current"||!same(input.source.artifact,current.publication.output)||!same(admission.document,state.document))return;
  if(await this.finishContinuityAnalysis(admission,signal,false))return {status:"unavailable"};
 };
 async verify(admission: CreationAdmissionV2, fresh: boolean) {
  if(admission.source.kind!=="stage" || admission.input_digest!==digest(admission.request) || admission.identity_digest!==digest(creationAdmissionIdentity(admission)))throw Error("creation_stage_identity_mismatch");
  const state=await this.entry.sessions.get(admission.task_session_id);
  const snapshot=await this.entry.sessions.store.getDocument(admission.task_session_id,admission.document.revision);
  if(!state || !same(snapshot,admission.document))throw Error("creation_stage_document_mismatch");
  const source=admission.source;
  let action:CreationJournalEventV2|undefined,decision:CreationJournalEventV2|undefined;
  let latestIntent=-1;
  await this.entry.journal.visit(admission.task_session_id,event=>{if(event.event_id===source.action_event_id)action=event;if(event.event_id===source.decision_event_id)decision=event;if(event.payload.type==="user.message"||event.payload.type==="control.notice")latestIntent=event.sequence;});
  if(!action||action.payload.type!=="action.intent"||!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||action.payload.operation_id!==admission.operation_id||action.payload.continuation_id!==source.continuation_id||action.payload.decision_event_id!==decision.event_id||digest(action)!==source.action_digest||digest(decision)!==source.decision_digest||digest(decision.payload.decision.input)!==source.command_input_digest)throw Error("creation_stage_original_action_mismatch");
  if(fresh) {
   const pipeline="kind" in admission.request?undefined:admission.request.pipeline_id;
   const auth=await this.authorization(state,pipeline==="asset.analysis"?"analysis":pipeline==="creation.compose"?"compose":"production"),head=await this.entry.journal.readHead(admission.task_session_id);
   if(!same(auth.source,source.authorization)||!same(auth.grant, {scope:admission.scope,...(admission.project_id?{project_id:admission.project_id}:{}),capabilities:auth.grant.capabilities,...creationAdmissionAuthorization(admission)})||!same(state.document,admission.document)||!same(state.session.execution_policy,source.execution_policy)||head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||latestIntent>decision.sequence)throw Error("creation_stage_authority_changed");
  }
  return admission;
 }
 prepare: CreationRunnerDependencies["generation"]["prepare"] = async(command,state,binding) => {
  const model=this.model;
  if(!model)throw Error("creation_stage_model_required");
  const analysis=command.tool.id==="creation.asset.analyze"&&command.tool.version==="1.0.0";
  const local=command.tool.id==="creation.compose"&&command.tool.version==="1.0.0";
  if(!local&&!analysis&&(command.tool.id!=="pipeline.execute"||command.tool.version!=="1.0.0"))throw Error("creation_media_command_unsupported");
  const task_id=creationStageTaskId(state.session.task_session_id,binding.operation_id);
  const auth=await this.authorization(state,analysis?"analysis":local?"compose":"production");
  const seriesCommand=command.input!==null&&typeof command.input==="object"&&!Array.isArray(command.input)&&command.input.kind==="series-production";
  const active=new AbortController().signal;
  const seriesRetained=seriesCommand?seriesAuthoringRetainedReader(this.entry,active):undefined;
  const seriesIteration=seriesCommand&&!auth.original?await seriesAuthoringIterationAudio(this.entry,state,active):undefined;
  const seriesOwner=!auth.original&&!analysis&&!local&&seriesCommand&&state.document.work_kind==="series"?await resolveSeriesAuthoringOwner({read:()=>this.entry.sessions.get(state.session.task_session_id),...(seriesRetained?{retained:seriesRetained}:{}),...(seriesIteration?{readIterationAudio:seriesIteration}:{}),authorize:async()=>{
   const current=await this.entry.sessions.get(state.session.task_session_id);if(!current)throw Error("series_authoring_owner_changed");
   const latest=await this.authorization(current);
   if(latest.initial.identity_digest!==auth.initial.identity_digest||latest.owner.original_sha256!==auth.owner.original_sha256)throw Error("series_authoring_owner_changed");
  }}):undefined;
  let typed=analysis?{kind:"asset.analysis" as const,input:await this.analysis(command.input,state,auth,binding.action.timestamp)}:local?{kind:"creation.compose" as const,input:await this.compose(command.input,state,task_id,binding.operation_id,this.entry.dependencies.resources?.signal??active)}:auth.original?agentExecutionRequestSchema.parse(command.input):await prepareCreationExecutionRequest(command.input,await this.requireExecutionInputs(),seriesOwner);
  if(typed.kind==="batch")throw Error("creation_stage_batch_unsupported");
  if(!auth.original&&(typed.kind==="standard"||typed.kind==="asset-based")&&state.document.work_kind==="video"){
   const authoring=inheritPipelineVisualIntent(typed.input.authoring,state.document.shots);
   if(authoring)typed=typed.kind==="standard"?{kind:"standard",input:{...typed.input,authoring}}:{kind:"asset-based",input:{...typed.input,authoring}};
  }
  if(!local&&!analysis&&state.document.work_kind==="video"){
   const previousId=state.production_phase?.proof.pipeline_operation_id;
   const previous=previousId?state.operations.find(operation=>operation.id===previousId):undefined;
   if(previousId&&previous?.authorization.grant_digest===auth.grant.grant_digest){
    const continued=await failedContinueExecutionRoot(this.entry,state.session.task_session_id,binding.continuation_id,previousId);
    if(continued&&typed.kind!=="asset.analysis"&&typed.kind!=="creation.compose"){
     typed=inheritFailedContinueMotion(typed,{document:requireVideoCreationDocument(continued.original.document),request:pipelineRequestSchema.parse(continued.original.request),production:continued.production},state.document);
    }
   }
  }
  if(typed.kind==="short-drama"||typed.kind==="asset-preparation"||typed.kind==="series-production"){
   const reference={id:state.document.id,revision:state.document.revision,digest:digest(state.document)};
   if(!same(typed.input.work,reference))throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"custom",path:["input","work"]}]});
   if (typed.kind === "short-drama" && !auth.original) {
    typed = { ...typed, input: normalizeCreationNativeStyleAuthoring(state.document, typed.input) };
   }
   const fail=(path:(string|number)[])=>{throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"custom",path}]});};
   const checkStyle=(value:import("@onepix/application").AssetPreparationPipelineInputV1["style"],path:(string|number)[],shotId?:string)=>{
    const bindings=state.document.resource_bindings.filter(row=>row.ref.kind==="style");
    if(!(shotId&&bindings.some(row=>row.target_shot_id===shotId))&&!bindings.some(row=>row.target_shot_id===undefined))return;
    const selection=state.document.style_selection,override=shotId?selection?.shots?.find(row=>row.shot_id===shotId):undefined;
    for (const slot of styleComponentTypes) {
     const selected = override?.components[slot] !== undefined ? override.components[slot] : selection?.components?.[slot];
     if (selected === null && value?.[slot] !== undefined &&
         (slot !== "layout" || !same(value.layout, defaultStyleLayout))) fail([...path, "style", slot]);
    }
   };
   if(typed.kind==="asset-preparation")checkStyle(typed.input.style,["input"]);
   else{
    const recipes=(await this.requireExecutionInputs()).authoring_recipes??[],episodes=typed.kind==="short-drama"?[{recipe:typed.input,path:["input"] as (string|number)[]}]:typed.input.episodes.map((episode,index)=>({recipe:episode.recipe,path:["input","episodes",index,"recipe"] as (string|number)[]}));
    if(typed.kind==="short-drama")checkStyle(typed.input.asset_preparation.style,["input","asset_preparation"]);
    for(const {recipe,path} of episodes){
     if(!recipes.some(row=>same(row.bundle,recipe.template)))fail([...path,"template"]);
     // Series children project their own styles; their owner checks those projections.
     if(typed.kind==="short-drama")for(const shot of recipe.shots)checkStyle(recipe.style,path,shot.shot_id);
    }
   }
  }
  if(!local&&!analysis&&state.document.work_kind==="video"){
   assertLiveContinuityReady(state.document);
   try{
    if(typed.kind==="short-drama")assertContinuityNativeProductionForPlanning(state.document,typed.input);
    if(typed.kind==="standard"||typed.kind==="asset-based")assertContinuityAuthoring(state.document,typed.input.authoring);
   }catch(error){reportLiveContinuityFailure(error);}
   if(typed.kind==="standard"&&state.document.continuity?.visual_pins.some(pin=>pin.locked&&state.document.work_kind==="video"&&state.document.shots.some(shot=>shot.continuity?.visuals.some(input=>input.pin_id===pin.id))))assertCreationContinuityCapabilities(state.document,typed,await this.requireExecutionInputs());
  }
  const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:typed.kind,pipeline_version:"1.0.0",input:typed.input});
  const existing=await this.entry.admissions.get(binding.operation_id);
  if(existing){await this.verify(existing,true);if(existing.source.kind!=="stage"||!same(existing.request,request)||existing.source.model_digest!==digest(model)||existing.source.command_input_digest!==digest(command.input))throw Error("creation_stage_preparation_conflict");await this.entry.admissions.save(existing);await this.bind(existing);return this.prepared(existing);}
  if(!auth.grant.capabilities.includes(typed.kind))throw Error("creation_stage_capability_denied");
  if(auth.original && !analysis && !same(request,auth.original.request))throw Error("creation_stage_approved_scope_mismatch");
  const metadata=await this.entry.dependencies.metadata.get(state.session.task_session_id);
  if(!metadata)throw Error("creation_session_missing");
  const resources=auth.original?[]:(await this.entry.dependencies.resources?.resolve(metadata,{original:state.session,stage:state.session.current_stage}))?.pages??[];
  const oldSnapshot=analysis&&auth.initial.analysis_scope?.snapshot?providerConfigSnapshotSchema.parse(auth.initial.analysis_scope.snapshot.value):local?undefined:(await this.entry.dependencies.savedSnapshots?.loadForTask(auth.original?.task_id??task_id))??(!auth.original?model.provider_snapshot:undefined);
  if(auth.original&&!local&&!analysis&&(!oldSnapshot||oldSnapshot.snapshot_id!==auth.original.provider_snapshot?.id||digest(oldSnapshot)!==auth.original.provider_snapshot.digest))throw Error("creation_stage_approved_snapshot_missing");
  const retained=local?undefined:await this.entry.dependencies.snapshots.retainForTasks([task_id],"agent-interactive",oldSnapshot?{recoverySnapshot:oldSnapshot}:undefined);
  try {
   if(!local&&!retained?.snapshot)throw Error("creation_stage_provider_snapshot_required");
   if(oldSnapshot&&digest(retained?.snapshot)!==digest(oldSnapshot))throw Error("creation_stage_provider_snapshot_mismatch");
   await retained?.activate();
   const source={kind:"stage" as const,continuation_id:binding.continuation_id,action_event_id:binding.action.event_id,action_digest:digest(binding.action),decision_event_id:binding.decision.event_id,decision_digest:digest(binding.decision),command_input_digest:digest(command.input),model_digest:digest(model),execution_policy:state.session.execution_policy,authorization:auth.source};
   const input={...(auth.initial.analysis_scope?{analysis_scope:auth.initial.analysis_scope}:{}),parent_allowance:auth.grant.parent_allowance,operation_id:binding.operation_id,task_id,task_session_id:state.session.task_session_id,scope:state.session.scope,...(state.session.project_id?{project_id:state.session.project_id}:{}),workspace_output_owner:{schema_version:1 as const,task_session_id:state.session.task_session_id,task_id:auth.owner.task_id,original_sha256:auth.owner.original_sha256},local_tool_policy:auth.initial.local_tool_policy,document:state.document,input_revision:auth.grant.input_revision,resource_catalog_revision:state.session.resource_catalog_revision,resources:auth.original?.resources??resources.map(creationAppliedResourceProof),models:auth.original?.models??Object.entries(retained?.snapshot?.defaults??{}).flatMap(([capability,selection])=>selection?[{capability,profile_id:selection.profile_id,model_id:selection.model_id,digest:digest({snapshot_id:retained!.snapshot!.snapshot_id,selection})}]:[]),...(retained?.snapshot?{provider_snapshot:{id:retained.snapshot.snapshot_id,digest:digest(retained.snapshot)}}:{}),budget:{max_calls:auth.grant.max_calls,...(auth.grant.max_tool_calls!==undefined?{max_tool_calls:auth.grant.max_tool_calls}:{}),...(auth.grant.max_no_progress_retries!==undefined?{max_no_progress_retries:auth.grant.max_no_progress_retries}:{}),max_cost_microunits:auth.grant.max_cost_microunits,...(auth.grant.cost_policy?{cost_policy:auth.grant.cost_policy}:{})},estimated_cost:local||analysis?{kind:"known" as const,microunits:0}:{kind:"unknown" as const},request};
   const admission=creationAdmissionSchema.parse({...input,schema_version:2,source,input_digest:digest(request),identity_digest:digest({...input,source}),admitted_at:this.entry.dependencies.clock.now().toISOString(),intent_journal_revision:(await this.entry.journal.readHead(state.session.task_session_id))?.revision??null});
   await this.verify(admission,true);
   if(!this.entry.dependencies.workspaces.create)throw Error("creation_stage_workspace_creation_unavailable");
   await this.entry.dependencies.workspaces.create({schema_version:1,task_id,display_title:metadata.display_title,output_policy:metadata.output_policy,...(metadata.project_id?{project_id:metadata.project_id}:{}),created_at:admission.admitted_at,updated_at:admission.admitted_at});
   await this.entry.admissions.save(admission);
   await this.bind(admission);
   return this.prepared(admission);
  } finally {await retained?.release({preserveSnapshots:true});}
 };
 private async analysis(raw:unknown,state:CreationStateV2,auth:Awaited<ReturnType<DesktopCreationLiveStage["authorization"]>>,at:string){
  const command=creationAssetAnalysisCommandSchema.parse(raw),scope=auth.initial.analysis_scope;
  if(!scope||!scope.modes.includes(command.mode)||scope.work_id!==state.document.id||scope.task_session_id!==state.session.task_session_id)throw Error("creation_analysis_scope_denied");
  if(auth.original&&(!auth.original.analysis_scope||!same(auth.original.analysis_scope,scope)))throw Error("creation_analysis_approved_scope_missing");
  const capability=command.mode==="transcription"?"transcription":"vision",selection=scope.selections[capability];
  if((command.mode!=="document"&&!selection)||!scope.snapshot)throw Error("creation_analysis_provider_unavailable");
  if(command.mode==="document"){const proof=await resolveCreationDocumentSource(this.entry,state.session.task_session_id,command.import_operation_id,command.document);if(proof.byte_count>scope.limits.max_source_bytes)throw Error("creation_analysis_source_denied");return creationAssetAnalysisInputSchema.parse({comparisons:[],schema_version:2,source:{kind:"workspace-document",proof},mode:command.mode,question:command.question,...(selection?{selection}:{}),authorization_digest:digest(scope),limits:scope.limits,deadline:new Date(Date.parse(at)+scope.limits.max_duration_ms).toISOString()});}
  const remaining=Math.min(scope.limits.max_duration_ms,Date.parse(at)+scope.limits.max_duration_ms-this.entry.dependencies.clock.now().getTime());if(remaining<=0)throw Error("creation_analysis_deadline_expired");
  const signal=AbortSignal.timeout(remaining);
  const due=new Date(Date.parse(at)+scope.limits.max_duration_ms).toISOString();
  const resolve=async(artifact:import("@onepix/domain").ArtifactRef)=>{
   // Production origins resolve before workspace adoption; an existing file never invents workspace authority.
   const generated=await this.entry.dependencies.analysis?.source?.(state.session.task_session_id,artifact,signal);
   if(generated){if(generated.proof.record.size>scope.limits.max_source_bytes||generated.proof.work.digest!==digest(state.document))throw Error("creation_analysis_source_denied");return generated;}
   const file=await resolveCreationFileArtifact({root:this.entry.dependencies.root,tasksRoot:this.entry.dependencies.sourceTasksRoot,sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,artifact,signal);
   if(file){if(file.byte_count>scope.limits.max_source_bytes)throw Error("creation_analysis_source_denied");return {kind:"file-reference" as const,origin:{id:file.id,receipt_digest:digest(file)},artifact:file.artifact!};}
   const receipt=await resolveCreationWorkspaceArtifact({root:this.entry.dependencies.root,tasksRoot:this.entry.dependencies.sourceTasksRoot,sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,artifact);
   if(receipt){if(receipt.source.byte_count>scope.limits.max_source_bytes)throw Error("creation_analysis_source_denied");return{kind:"workspace-adoption" as const,origin:{id:receipt.id,receipt_digest:digest(receipt)},artifact:receipt.artifact};}
   if(command.mode!=="video")throw Error("creation_analysis_media_mode_unavailable");
   const source=await this.entry.dependencies.quality?.analysisSource?.(state.session.task_session_id,artifact,signal);
   if(!source||source.proof.record.size>scope.limits.max_source_bytes||source.proof.work.digest!==digest(state.document))throw Error("creation_analysis_source_denied");return source;
  };
  const scopedVideo=command.transition_frames||command.video_frame_range;
  const resolveCurrentComposition=async()=>{
   const source=await this.entry.dependencies.quality?.analysisSource?.(state.session.task_session_id,command.artifact,signal);
   const byteLimit=scopedVideo?compositionLimits.maxSourceBytes:mediaLimits.downloadBytes;
   if(!source||source.proof.record.size>byteLimit||source.proof.work.digest!==digest(state.document))throw Error("creation_analysis_source_denied");
   return source;
  };
  const source=await (command.audio_range||scopedVideo?resolveCurrentComposition():resolve(command.artifact)),comparisons=[];
  for(const item of command.comparisons??[])comparisons.push({role:item.role,purpose:item.purpose,source:await resolve(item.artifact)});
  return creationAssetAnalysisInputSchema.parse({schema_version:2,source,comparisons,mode:command.mode,question:command.question,selection,...(command.audio_range?{audio_range:command.audio_range}:{}),...(command.transition_frames?{transition_frames:command.transition_frames}:{}),...(command.video_frame_range?{video_frame_range:command.video_frame_range}:{}),authorization_digest:digest(scope),limits:scope.limits,deadline:due});
 }
 project=async(operationId:string,signal=this.entry.dependencies.resources?.signal??new AbortController().signal)=>{
  const admission=await this.entry.admissions.get(operationId);if(!admission)throw Error("analysis_original_missing");
  const result=await this.entry.completedAnalysis(admission);if(!result)throw Error("analysis_completed_evidence_missing");
  const events=await this.entry.dependencies.events?.read(admission.task_id),terminal=events?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");
  if(terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed")throw Error("analysis_completed_evidence_missing");
  const output=creationAssetAnalysisOutputSchema.parse(terminal.event.output);
  let quality_report:unknown;
  if(result.mode==="video"&&!result.source.video_snapshot&&result.source.source.kind==="composition-publication"){
   const state=await this.entry.sessions.get(admission.task_session_id);
   if(state&&same(state.document,admission.document)){
    const quality=this.entry.dependencies.quality;if(!quality?.publishAnalysis)throw Error("quality_analysis_publication_unavailable");
    const report=await quality.publishAnalysis(admission.task_session_id,admission.operation_id,signal);
    quality_report={id:report.id,work:report.work};
    await this.finishContinuityAnalysis(admission,signal,true);
   }else quality_report={status:"not-published",reason:"The current work differs from the original analysis work"};
  }
  // The immutable resource retains complete proof; model observations have a separate small projection.
  const source=result.source.source.kind==="workspace-document"?{kind:"workspace-document" as const,proof:{resource:result.source.source.proof.resource,import_operation_id:result.source.source.proof.import_operation_id,relative_path:result.source.source.proof.relative_path}}:result.source.source.kind==="composition-publication"?{kind:"composition-publication" as const,artifact:result.source.source.artifact}:result.source.source;
  return {schema_version:2,...(quality_report?{quality_report}:{}),proof_location:"result_ref",omitted_fields:["host_authority_proof","full_materialization_proof"],task_id:result.task_id,result_ref:output.result_ref,input_digest:result.input_digest,mode:result.mode,source:{source,target:result.source.target,byte_count:result.source.byte_count},text:result.text.slice(0,4096),description:result.description.slice(0,1024),text_truncated:result.text.length>4096,full_text_utf16_length:result.text.length,basis:result.basis,confidence:result.confidence,coverage:result.coverage,...(result.audio_range?{audio_range:{...result.audio_range,authored_captions:result.audio_range.authored_captions.slice(0,16).map(cue=>({...cue,text:cue.text.slice(0,512)}))}}:{}),...(result.image?{image:result.image}:{}),...(result.ocr?{ocr:{...result.ocr,text:result.ocr.text.slice(0,4096),regions:result.ocr.regions.slice(0,16).map(region=>({...region,text:region.text.slice(0,256)})),regions_truncated:result.ocr.regions.length>16,region_text_limit:256}}:{}),...(result.video?{video:{...result.video,scenes:result.video.scenes.map(scene=>({...scene,description:scene.description.slice(0,512)})),scene_description_limit:512}}:{}),adapter:result.adapter,provider_result_refs:result.provider_result_refs,diagnostics:result.diagnostics.slice(0,8).map(value=>value.slice(0,256)),...(result.document?{document:{...result.document,paragraphs:result.document.paragraphs.slice(0,32),paragraph_count:result.document.paragraphs.length,paragraphs_truncated:result.document.paragraphs.length>32,paragraph_range_unit:"utf16-extracted-text",paragraph_end:"exclusive"}}:{})};
 };
 private async bind(admission: CreationAdmissionV2) {
  const workspace=await this.entry.dependencies.workspaces.load(admission.task_id);
  if(!workspace)throw Error("creation_workspace_missing");
  await this.entry.bind(admission.task_id,workspace,admission.task_session_id);
 }
 private async compose(raw: unknown,state:CreationStateV2,task_id:string,operation_id:string,signal:AbortSignal) {
  const input=composeCommandInput.parse(raw),preparation=this.entry.dependencies.compositionPreparation;
  if(!preparation)throw Error("creation_composition_host_unavailable");
  const original=requireVideoCreationDocument(state.document), progress=projectProductionContinuation(state);
  if(input.purpose==="export"&&progress?.shots.some(shot=>["missing","placeholder","motion_required"].includes(shot.status)))throw Error("creation_composition_required_shots_pending");
  const prefix=input.purpose==="preview"&&input.coverage==="ready-prefix";
  if(prefix&&!progress?.preview_prefix)throw Error("creation_composition_ready_prefix_missing");
  const variant=compositionVariantSchema.parse({id:prefix?"ready_prefix":"authored",revision:0,kind:"authored",purpose:input.purpose,policy_version:"composition-v1",title_policy:"first_visual_shot",...(prefix?{preview_prefix_frames:progress?.preview_prefix?.duration_frames}:{})});
  const document=compositionDocumentForVariant(original,variant);
  const captures=new FileProducerCheckpointStore(this.entry.dependencies.root),origins=[];
  const selectedArtifacts=selectedCompositionArtifacts(document);
  if(!selectedArtifacts.length)throw Error("creation_composition_sources_missing");
  for(const selected of selectedArtifacts){
    if(typeof selected.content==="string")throw Error("creation_composition_media_required");
    const file=await resolveCreationFileArtifact({root:this.entry.dependencies.root,tasksRoot:this.entry.dependencies.sourceTasksRoot,sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,selected.content);
    if(file){origins.push({artifact:{id:selected.id,revision:selected.revision},file_reference:{id:file.id,receipt_digest:digest(file)}});continue;}
    const adopted=await resolveCreationWorkspaceArtifact({root:this.entry.dependencies.root,tasksRoot:this.entry.dependencies.sourceTasksRoot,sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,selected.content);
    if(adopted){origins.push({artifact:{id:selected.id,revision:selected.revision},workspace_adoption:{id:adopted.id,receipt_digest:digest(adopted)}});continue;}
    const imported=await resolveCreationResearchArtifact({root:this.entry.dependencies.root,sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,selected.content);
    if(imported){origins.push({artifact:{id:selected.id,revision:selected.revision},research_import:{id:imported.id,task_id:imported.task_id,receipt_digest:digest(imported)}});continue;}
    const asset=await resolveCreationAdoptedImage({root:this.entry.dependencies.root,resources:new TaskResourceStore(this.entry.dependencies.sourceTasksRoot??this.entry.dependencies.root),sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts},state.session.task_session_id,selected.content);
    if(asset){origins.push({artifact:{id:selected.id,revision:selected.revision},asset_adoption:{id:asset.adoption_id,entry_id:asset.entry_id,receipt_digest:asset.receipt_digest}});continue;}
    const recovered=await resolveRecoveredCloudSource({
      sessions:this.entry.sessions.store,artifacts:this.entry.dependencies.artifacts,
      resources:new TaskResourceStore(this.entry.dependencies.sourceTasksRoot??this.entry.dependencies.root),
    },state.session.task_session_id,selected.content,signal);
    if(recovered){origins.push({artifact:{id:selected.id,revision:selected.revision},recovered_media:recovered.origin});continue;}
    const producer=await this.entry.originalAdmission(selected.content.task_id),capture=await captures.getFinal(selected.content.task_id);
    if(!producer||!capture||capture.producer.operation_id!==producer.operation_id||capture.producer.identity_digest!==producer.identity_digest||capture.producer.input_digest!==producer.input_digest)throw Error("creation_composition_original_source_missing");
    origins.push({artifact:{id:selected.id,revision:selected.revision},producer_operation_id:producer.operation_id,checkpoint_digest:capture.checkpoint_digest});
  }
  const prepared=await preparation.prepare({schema_version:1,id:`compose_${digest(operation_id).slice(0,40)}`,task_id,task_session_id:state.session.task_session_id,operation_id,scope:state.session.scope==="global"?{kind:"global"}:{kind:"project",project_id:state.session.project_id},document:original,variant,styles:document.resource_bindings.filter(item=>item.ref.kind==="style").map(item=>({ref:item.ref,...(item.target_shot_id?{target_shot_id:item.target_shot_id}:{}),selection:{kind:"authored"}})),origins});
  return prepared.input;
 }
 /** A fresh explicit intent can replace a terminal producer pointer, not its
  * immutable owner or ledger. The operation service commits this proof atomically. */
 private async executionRoot(state:Readonly<CreationStateV2>,input:Readonly<PrepareCreationOperationInput>){
  if(!["standard","asset-based","short-drama"].includes(input.capability))return;
  const phase=state.production_phase?.proof,stage=state.pipeline_stage_review,previousId=phase?.pipeline_operation_id??stage?.operation_id;
  if(!previousId||previousId===input.operation_id)return;
  const admission=await this.entry.admissions.get(input.operation_id);
  if(!admission||admission.source.kind!=="stage"||admission.operation_id!==input.operation_id||admission.task_session_id!==state.session.task_session_id||"kind"in admission.request||admission.request.pipeline_id!==input.capability||admission.identity_digest!==input.admission_digest||admission.input_digest!==input.input_digest||admission.source.command_input_digest!==input.command_input_digest||!same(admission.document,state.document))throw Error("creation_stage_execution_root_mismatch");
  await this.verify(admission,true);
  const auth=await this.authorization(state),grant=auth.grant.grant_digest;
  const previous=state.operations.find(row=>row.id===previousId);
  if(auth.source.kind!=="intent"||admission.source.authorization.kind!=="intent"||!grant||grant!==admission.source.authorization.identity_digest||previous?.authorization.grant_digest===grant){
   const continued=await failedContinueExecutionRoot(this.entry,state.session.task_session_id,admission.source.continuation_id,previousId);
   if(!continued||!same(auth.source,admission.source.authorization))throw Error("creation_stage_execution_requires_new_intent");
   return{kind:"explicit_failed_continue" as const,previous_operation_id:continued.previous_operation_id,admission_digest:admission.identity_digest,...(grant?{grant_digest:grant}:{})};
  }
  const task=phase?.task_id??stage?.task_id;
  if(!previous||!["succeeded","failed"].includes(previous.status)||previous.cancel_requested_at||!task||(phase?.request_digest??stage?.request_digest)!==previous.input_digest||phase&&phase.original_document_revision!==previous.document_revision||previous.authorization.grant_digest===grant||state.operations.some(row=>["prepared","dispatched","running","unknown"].includes(row.status)||row.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")||["standard","asset-based","short-drama"].includes(row.capability)&&row.authorization.grant_digest===grant))throw Error("creation_stage_previous_execution_unsettled");
  const original=await this.entry.originalAdmission(task);
  if(!original||original.operation_id!==previousId||original.task_id!==task||original.task_session_id!==state.session.task_session_id||original.scope!==state.session.scope||original.project_id!==state.session.project_id||original.document.id!==state.document.id||original.document.revision!==previous.document_revision||original.input_digest!==previous.input_digest||previous.provider_id!=="desktop_pipeline"||previous.provider_receipt!==task)throw Error("creation_stage_previous_execution_mismatch");
  const result=await this.entry.lookup(original);
  if(!["succeeded","failed"].includes(result.status)||result.status!==previous.status||result.provider_receipt!==task||!same(result,previous.outcome))throw Error("creation_stage_previous_execution_unknown");
  return {previous_operation_id:previousId,admission_digest:admission.identity_digest,grant_digest:grant};
 }
 private prepared(admission:CreationAdmissionV2){if(admission.source.kind!=="stage")throw Error("creation_stage_required");return{capability:"kind" in admission.request?admission.request.kind:admission.request.pipeline_id,input_revision:admission.input_revision,input_digest:admission.input_digest,admission_digest:admission.identity_digest,command_input_digest:admission.source.command_input_digest,estimated_cost:admission.estimated_cost};}
 operations() {
  const resolve=async(key:CreationOperationLookup)=>{
   const admission="provider_receipt" in key?await this.entry.originalAdmission(key.provider_receipt):await this.entry.admissions.get(key.operation_id);
   if(!admission||!("provider_receipt" in key)&&admission.task_session_id!==key.task_session_id)throw Error("creation_stage_original_missing");
   return this.verify(admission,false);
  };
  return new CreationOperationService({store:this.entry.sessions.store,clock:this.entry.dependencies.clock,executionRoot:(state,input)=>this.executionRoot(state,input),authorization:{resolve:async (id,capability)=>{const state=await this.entry.sessions.get(id);return state?(await this.authorization(state,capability==="creation.compose"?"compose":capability===undefined||capability==="asset.analysis"?"analysis":"production")).grant:undefined;}},port:{id:"desktop_pipeline",supports_idempotency_lookup:true,
   submit:async({task_session_id,operation})=>{const admission=await resolve({task_session_id,operation_id:operation.id});await this.verify(admission,true);if(operation.admission_digest!==admission.identity_digest||operation.input_digest!==admission.input_digest||operation.command_input_digest!==(admission.source.kind==="stage"?admission.source.command_input_digest:undefined)||!same(operation.authorization,creationAdmissionAuthorization(admission)))throw Error("creation_stage_operation_mismatch");return this.entry.controller.dependencies.kernel.submit(admission);},
   lookup:async key=>this.entry.lookup(await resolve(key)),cancel:async key=>{const admission=await resolve(key);await this.entry.dependencies.kernel.cancel(admission.task_id);return this.entry.lookup(admission);}
  }});
 }
}

const composeCommandInput=z.discriminatedUnion("purpose",[
 z.object({purpose:z.literal("preview"),coverage:z.literal("ready-prefix").optional()}).strict(),
 z.object({purpose:z.literal("export")}).strict(),
]);
/** This registered media command is dispatched through the same stage operation owner. */
export function createCreationComposeCommand(): AgentCommandDefinition<z.infer<typeof composeCommandInput>,unknown> {
 return {id:"creation.compose",version:"1.0.0",description:"Compose the current selected shots and independent audio through the deterministic media kernel. For a partial work, purpose=preview with coverage=ready-prefix previews only consecutive ready shots from the beginning; it cannot deliver a final video. Preserves exact work and source revisions.",sideEffect:"external-cost",approval:"always",idempotency:"keyed",inputSchema:composeCommandInput,outputSchema:z.unknown(),execute:async()=>{throw Error("creation_operation_required");}};
}

export function createCreationAnalysisCommand():AgentCommandDefinition<unknown,unknown>{return {id:"creation.asset.analyze",version:"1.0.0",description:"Understand an exact adopted source or current authenticated composed video using the originally authorized vision, transcription or document capability. Returns bounded source-grounded observations; inference confidence is unknown. Use the exact artifact and a focused question. On current compositions, transcription accepts audio_range {start_ms,end_ms} for up to 30 seconds. Video accepts video_frame_range {start_frame,end_frame} or transition_frames at exact adjacent shot boundaries. Ranges are half-open.",sideEffect:"external-cost",approval:"always",idempotency:"keyed",inputSchema:creationAssetAnalysisCommandSchema,outputSchema:z.unknown(),execute:async()=>{throw Error("creation_operation_required");}};}
