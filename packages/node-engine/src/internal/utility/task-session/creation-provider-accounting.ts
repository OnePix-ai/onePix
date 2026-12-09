import {taskOwnershipScope} from "@onepix/domain";
import {ProviderOperationError,workflowSubmitRequestSchema,workflowSubmissionSchema,providerFailureSchema,providerProfileIdSchema,type ProviderFailure} from "@onepix/model-ports";
import {readArkImageSubmitRejection,readArkVideoRateLimitRejection,readDashScopeImageLocalRejection,readDashScopeVideoSubmitRejection,readOpenAiImageLocalRejection,readWaveSpeedVideoSubmitRejection} from "@onepix/provider-adapters";
import {speechSynthesisResultSchema,videoGenerationResultSchema,imageGenerationResultSchema} from "@onepix/model-ports";
import {artifactRecordSchema,artifactRefSchema,historyJsonValueSchema} from "@onepix/domain";
import {assertCreationBatchChildRequest} from "./creation-batch-proof.js";
import {createHash} from "node:crypto";
import {z} from "zod";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {canonicalCreationValue,checkCreationCommitAdmission,CreationOperationService,CreationSessionError,standardInputSchema,capabilitySelectionSchema} from "@onepix/application";
import {taskIdSchema,type TaskId} from "@onepix/domain";
import {FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import type {TaskProviderAccounting} from "../task-resource-usage.js";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {assertCreationAdmissionNotCancelled} from "./creation-cancellation.js";
import {currentCreationIntent} from "./creation-intent.js";
import type {CreationProviderRecovery} from "./creation-provider-recovery.js";
import type {AcceptedVideoRecovery} from "../provider/host.js";
import type {ArtifactStore} from "@onepix/application";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import {speechArtifactRecordCandidates} from "../speech/artifact-record.js";
import {arkVideoRateLimitReceiptSchema,nativeProviderPreflightFailureReceiptSchema,verifyCreationProviderRetryableRejection} from "./creation-provider-local-unsent.js";
export interface CreationProductionRequestAuthority {verifyRequest(admission:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,input:Parameters<TaskProviderAccounting["run"]>[0],signal:AbortSignal):Promise<void>;}
type ImageFailureBoundary = "authorization" | "provider_call" | "result_persistence" | "ledger_settlement";
export type CreationImageFailureDiagnostic = {
  task_id: TaskId;
  call_id: string;
  request_digest: string;
  boundary: ImageFailureBoundary;
} & ({code: ProviderFailure["code"];provider_phase: ProviderFailure["phase"]} | {code:"HOST_FAILURE"});
export interface CreationProviderAccountingOptions {outputHandoff?:{run<T>(owner:import("@onepix/provider-adapters").DirectMediaTaskOutputOwner,dispatch:()=>Promise<T>):Promise<T>};revisions?:{resolve:import("../short-drama/voice-revision.js").NativeVoiceRevisions["accounting"]};series?:Pick<import("./creation-series-proof.js").NativeSeriesChildAuthority,"resolve">;entry:()=>DesktopCreationEntry;resources:TaskResourceStore;production?:CreationProductionRequestAuthority;recovery?:Pick<CreationProviderRecovery,"prepareCall"|"acknowledgeResult">;localProductionFence?:{assertProviderAllowed(taskId:string):void};originalArtifacts?:{store:Pick<ArtifactStore,"list"|"get"|"getVerified">;manifest:Pick<StandardArtifactManifestRegistry,"restoreProviderResult"|"transferRestoredProviderResult">};observeImageFailure?(diagnostic:CreationImageFailureDiagnostic):Promise<void>;}
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const requestOwner=z.object({task_id:taskIdSchema,correlation_id:z.string().min(1).max(256),selection:z.object({profile_id:z.string(),provider_id:z.string(),model_id:z.string(),workflow_id:z.string().optional()}).strict()});
const resultSchema=z.object({schema_version:z.literal(1),kind:z.literal("creation-provider-result"),call_id:z.string(),request_digest:z.string(),provider_task_id:taskIdSchema,provider_snapshot_digest:z.string(),output:z.json()}).strict();
const submitRejectionSchema=providerFailureSchema.omit({detail:true,retry_after_ms:true}).extend({
 schema_version:z.literal(1),kind:z.literal("dashscope-video-submit-rejection"),
 http_status:z.union([z.literal(400),z.literal(401),z.literal(402),z.literal(403),z.literal(404),z.literal(405),z.literal(413),z.literal(415),z.literal(422),z.literal(429)]),
 failure_class:z.enum(["invalid_request","permission","quota","content_policy","upstream","unknown"]),
 request_digest:z.string().regex(/^[a-f0-9]{64}$/u),task_id:taskIdSchema,profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),phase:z.literal("submit"),
}).strict();
const arkImageRejectionSchema=submitRejectionSchema.extend({kind:z.literal("ark-image-submit-rejection")}).strict();
const waveSpeedRejectionSchema=providerFailureSchema.omit({detail:true,retry_after_ms:true}).extend({
 schema_version:z.literal(1),kind:z.literal("wavespeed-video-submit-rejection"),provider_id:z.literal("wavespeed"),
 failure_class:z.enum(["invalid_request","permission","quota","upstream","unknown"]),
 request_digest:z.string().regex(/^[a-f0-9]{64}$/u),task_id:taskIdSchema,profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),
}).strict();
const waveSpeedLocalRejectionSchema=waveSpeedRejectionSchema.extend({disposition:z.literal("local-unsent")}).strict();
const waveSpeedSubmitRejectionSchema=waveSpeedRejectionSchema.extend({
 disposition:z.literal("generate-not-accepted"),phase:z.literal("submit"),retryable:z.literal(false),
 fallback_reason:z.literal("model-endpoint-post-not-allowed").optional(),
 http_status:z.union([z.literal(200),z.literal(400),z.literal(401),z.literal(402),z.literal(403),z.literal(404),z.literal(405),z.literal(413),z.literal(415),z.literal(422),z.literal(429)]),
}).strict();
const waveSpeedFallbackRejectionSchema=waveSpeedSubmitRejectionSchema.refine(row=>row.fallback_reason===undefined||row.http_status===405&&row.failure_class==="invalid_request"&&row.code==="UPSTREAM_REJECTED"&&row.adapter.id==="wavespeed-avatar"&&row.adapter.version==="1.0.0");
const submitFailureReceiptSchema=resultSchema.omit({output:true,kind:true}).extend({kind:z.literal("creation-provider-submit-failure"),rejection:z.discriminatedUnion("kind",[submitRejectionSchema,arkImageRejectionSchema,arkVideoRateLimitReceiptSchema.shape.rejection,waveSpeedFallbackRejectionSchema])}).strict();
const localImageRejectionSchema=providerFailureSchema.omit({detail:true,retry_after_ms:true}).extend({
 schema_version:z.literal(1),kind:z.literal("dashscope-image-local-rejection"),
 code:z.literal("CONFIG_INVALID"),phase:z.literal("configure"),retryable:z.literal(false),
 request_digest:z.string().regex(/^[a-f0-9]{64}$/u),task_id:taskIdSchema,profile_id:providerProfileIdSchema,model_id:z.string().min(1).max(128),
}).strict();
const localFailureReceiptSchema=resultSchema.omit({output:true,kind:true}).extend({kind:z.literal("creation-provider-local-failure"),rejection:z.discriminatedUnion("kind",[localImageRejectionSchema,waveSpeedLocalRejectionSchema])}).strict();
type ObservedCall=NonNullable<import("@onepix/application").CreationStateV2["operations"][number]["provider_calls"]>[number];
type ResolveObservedResult=import("./creation-provider-local-unsent.js").CreationLocalUnsentResolver;
async function observeCreationResult(call:ObservedCall,resolve:ResolveObservedResult,signal:AbortSignal){
 if(call.status!=="succeeded"||call.result_ref?.task_id!==call.provider_task_id)return;
 const saved=await resolve(call.result_ref,signal);
 const proof=resultSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(saved.bytes)));
 if(proof.call_id===call.id&&proof.request_digest===call.request_digest&&proof.provider_task_id===call.provider_task_id&&proof.provider_snapshot_digest===call.provider_snapshot_digest)return proof.output;
}

/** Observe the original call's returned media without re-opening the provider or reading the media bytes. */
export async function observeCreationMediaResult(call:ObservedCall,resolve:ResolveObservedResult,signal:AbortSignal):Promise<boolean>{
 const proof=await observeCreationResult(call,resolve,signal);
 const schema=call.capability==="video"?videoGenerationResultSchema:call.capability==="image"?imageGenerationResultSchema:call.capability==="speech"?speechSynthesisResultSchema:undefined;
 const output=schema?.safeParse(proof);
 return output?.success===true && output.data.artifact.task_id===call.provider_task_id && output.data.diagnostics.length===0;
}

/** Observe the original submit receipt. The Workflow collector independently proves terminal media. */
export async function observeCreationWorkflowSubmitResult(call:ObservedCall,resolve:ResolveObservedResult,signal:AbortSignal):Promise<boolean>{
 return call.capability==="workflow"&&workflowSubmissionSchema.safeParse(await observeCreationResult(call,resolve,signal)).success;
}
async function verifiedOriginalArtifacts(
 store: NonNullable<CreationProviderAccountingOptions["originalArtifacts"]>["store"],
 capability: string,
 raw: unknown,
 taskId: string,
 before?: readonly import("@onepix/domain").ArtifactRecord[],
) {
 const speech = capability === "speech" ? speechSynthesisResultSchema.parse(raw) : undefined;
 const output = speech ?? (capability === "image" ? imageGenerationResultSchema.parse(raw) : videoGenerationResultSchema.parse(raw));
 const primary = artifactRefSchema.parse(output.artifact);
 if (primary.task_id !== taskId || primary.kind !== (speech ? "audio" : capability) || output.diagnostics.length) {
  throw Error("creation_provider_artifact_mismatch");
 }
 const extensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
 };
 const expected = [{ artifact: primary, extension: "mime_type" in output ? extensions[output.mime_type] : undefined }];
 if ("last_frame" in output && output.last_frame) expected.push({ artifact: artifactRefSchema.parse(output.last_frame), extension: "jpg" });
 const records = (await store.list(primary.task_id)).map(record => artifactRecordSchema.parse(record));
 const verified = [];
 for (const { artifact, extension } of expected) {
  if (!speech && !extension) throw Error("creation_provider_artifact_mismatch");
  const matches = speech ? speechArtifactRecordCandidates(records, artifact, speech.format) : records.filter(record =>
   record.path === `media/${artifact.id}.${extension}` && record.task_id === artifact.task_id && record.kind === artifact.kind && record.sha256 === artifact.digest);
  const candidates = before ? matches.filter(record => !before.some(previous => previous.path === record.path || same(previous, record))) : matches;
  if (candidates.length !== 1) throw Error(before ? "creation_provider_artifact_not_fresh" : "creation_provider_artifact_ambiguous");
  const record = candidates[0]!;
  const bytes = store.getVerified ? await store.getVerified(record) : await store.get(record.task_id, record.path);
  if (!bytes || bytes.byteLength !== record.size || createHash("sha256").update(bytes).digest("hex") !== artifact.digest) throw Error("creation_provider_artifact_unavailable");
  verified.push({ artifact, record });
 }
 return verified;
}
function selectedByInput(input:unknown,selection:unknown):boolean {
 if(input===null||typeof input!=="object")return false;
 if(same(input,selection))return true;
 return Object.values(input).some(value=>selectedByInput(value,selection));
}
/** The live retained kernel run owns internal calls, independently of its closed tool cursor. */
export function createCreationProviderAccounting(options:CreationProviderAccountingOptions):TaskProviderAccounting {
 return {transferResultProof:(from,to)=>options.originalArtifacts?.manifest.transferRestoredProviderResult(from,to),async run<T>(input:Parameters<TaskProviderAccounting["run"]>[0],signal:AbortSignal,dispatch:()=>Promise<T>):Promise<T>{
  signal.throwIfAborted();
  const request=requestOwner.parse(input.request);options.localProductionFence?.assertProviderAllowed(request.task_id);
  const entry=options.entry(),run=await entry.dependencies.tasks.loadRun(request.task_id);
  if(!run||run.task_id!==request.task_id||!run.origin)throw Error("creation_provider_run_missing");
  if(run.origin.kind==="standalone"){
   if(run.status!=="running"||!await entry.dependencies.tasks.loadMetadata(run.task_id)||!await entry.dependencies.workspaces.load(run.task_id))throw Error("creation_provider_standalone_invalid");
   return dispatch();
  }
  const admission=await entry.originalAdmission(run.task_id);
  if(!admission||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id||"kind" in admission.request||admission.identity_digest!==hash(creationAdmissionIdentity(admission))||admission.input_digest!==hash(admission.request)||run.pipeline_id!==admission.request.pipeline_id||run.pipeline_version!==admission.request.pipeline_version)throw Error("creation_provider_admission_invalid");
  if(admission.series_parent&&!options.series)throw Error("creation_provider_series_parent_authority_missing");
  const snapshotDigest=hash(input.snapshot);
  if(!admission.provider_snapshot||admission.provider_snapshot.id!==input.snapshot.snapshot_id||admission.provider_snapshot.digest!==snapshotDigest)throw Error("creation_provider_snapshot_changed");
  const profiles=input.snapshot.profiles.filter(profile=>profile.enabled&&profile.profile_id===request.selection.profile_id&&profile.provider_id===request.selection.provider_id);
  if(profiles.length!==1||!profiles[0]!.models.some(model=>model.model_id===request.selection.model_id&&model.verified&&model.capabilities.some(cap=>cap===input.capability)))throw Error("creation_provider_selection_invalid");
  if(["short-drama","asset-preparation"].includes(admission.request.pipeline_id)){
   const current=await entry.sessions.get(admission.task_session_id);if(!current||!options.production)throw Error("creation_production_request_authority_missing");
   await options.production.verifyRequest(admission,current,input,signal);signal.throwIfAborted();
  }
  const defaults=input.snapshot.defaults as Readonly<Record<string,unknown>>;
  const standard=admission.request.pipeline_id==="standard"?standardInputSchema.safeParse(admission.request.input):undefined;
  const visual=standard?.success?standard.data.visual:undefined;
  // Prompt bounds are Standard configuration, not part of the original provider identity.
  const visualIdentity=visual&&!("mode" in visual)?capabilitySelectionSchema.parse({profile_id:visual.profile_id,provider_id:visual.provider_id,model_id:visual.model_id,...(visual.workflow_id===undefined?{}:{workflow_id:visual.workflow_id})}):undefined;
  const inputSelected=same(defaults[input.capability]??null,request.selection)||selectedByInput(admission.request.input,request.selection)||["image","video","workflow"].includes(input.capability)&&visualIdentity!==undefined&&same(visualIdentity,request.selection);
  const speechCorrelation=/^correlation_([a-z0-9]{24})sp$/u.exec(request.correlation_id);
  const frame=speechCorrelation?Number.parseInt(admission.request.pipeline_id==="asset-based"?speechCorrelation[1]!.slice(0,12):speechCorrelation[1]!,36):-1;
  const voiceDocument=["standard","asset-based"].includes(admission.request.pipeline_id)&&admission.document.work_kind==="video"?admission.document:undefined;
  const shot=Number.isSafeInteger(frame)?voiceDocument?.shots[frame]:undefined,pin=voiceDocument?.continuity?.voice_pins.find(pin=>pin.id===shot?.continuity?.voice_pin_id);
  const originalVoice=(input.capability==="speech"||input.capability==="workflow")&&["standard","asset-based"].includes(admission.request.pipeline_id)&&pin!==undefined&&(pin.locked||same(pin.selection,request.selection));
  if(!inputSelected&&(!originalVoice||!entry.dependencies.productionPhase?.verifyVoice))throw Error("creation_provider_selection_not_admitted");
  let owner:CreationAdmissionV2=admission;
  if(admission.batch_parent){
   const proof=admission.batch_parent,parent=await entry.admissions.get(proof.operation_id);
   const expected=`task_${createHash("sha256").update(`${proof.bundle_digest}:child-${proof.child_index}`).digest("hex").slice(0,26)}`;
   if(!parent||parent.source.kind!=="approved_plan"||!("kind" in parent.request)||parent.task_id!==proof.task_id||parent.source.bundle.bundle_digest!==proof.bundle_digest||expected!==admission.task_id||parent.scope!==admission.scope||parent.project_id!==admission.project_id||!same(parent.provider_snapshot,admission.provider_snapshot)||parent.identity_digest!==hash(creationAdmissionIdentity(parent))||parent.input_digest!==hash(parent.request)||!same(parent.source.bundle.execution_request,parent.request))throw Error("creation_provider_batch_parent_invalid");
   assertCreationBatchChildRequest(parent.request,proof.child_index,admission.request);
   owner=parent;
  }
  if(admission.series_parent)owner=await options.series!.resolve(admission,signal);
  const revision=["image","speech","video"].includes(input.capability)?await options.revisions?.resolve(admission,{capability:input.capability as "image"|"speech"|"video",request:input.request},signal):undefined;if(revision)owner=revision.owner;
  // A new run in the episode session omits the derivation proof carried by its original run.
  if (admission.project_id && !admission.series_parent && ["image", "speech", "video", "workflow"].includes(input.capability)) {
   const destination = await entry.dependencies.metadata.get(admission.task_session_id);
   const firstRun = destination?.run_task_ids?.[0];
   const initial = firstRun && firstRun !== admission.task_id ? await entry.originalAdmission(firstRun) : undefined;
   const proof = initial?.series_parent;
   if (proof && initial.task_session_id === admission.task_session_id && initial.project_id === admission.project_id &&
       (!revision || revision.owner.task_id !== proof.task_id || revision.owner.operation_id !== proof.operation_id ||
        revision.owner.identity_digest !== proof.identity_digest)) {
    throw Error("creation_provider_episode_revision_required");
   }
  }
  const identity={provider_task_id:run.task_id,capability:input.capability,request_digest:hash(input.request),provider_snapshot_digest:snapshotDigest,estimated_cost:{kind:"unknown" as const}};
  const callId=`provider_${hash({task_id:run.task_id,capability:input.capability,correlation_id:request.correlation_id}).slice(0,48)}`;
  const validateCurrentAuthority=async(owner:CreationAdmissionV2,live:boolean)=>{
   if(admission.series_parent&&owner.task_id!==admission.task_id){
    const rootRun=await entry.dependencies.tasks.loadRun(owner.task_id),rootMetadata=await entry.dependencies.tasks.loadMetadata(owner.task_id),rootWorkspace=await entry.dependencies.workspaces.load(owner.task_id),rootDestination=await entry.dependencies.metadata.get(owner.task_session_id);
    if(!rootRun||!rootMetadata||!rootWorkspace||"kind"in owner.request||rootRun.task_id!==owner.task_id||rootRun.pipeline_id!=="series-production"||rootRun.pipeline_version!==owner.request.pipeline_version||rootRun.origin?.kind!=="creation"||rootRun.origin.operation_id!==owner.operation_id||rootRun.origin.task_session_id!==owner.task_session_id||rootMetadata.created_at!==rootRun.created_at||!same(rootMetadata.input,owner.request.input)||taskOwnershipScope(rootWorkspace).kind!==owner.scope||rootWorkspace.project_id!==owner.project_id||!rootDestination||rootDestination.output_policy!==rootWorkspace.output_policy||rootDestination.project_id!==rootWorkspace.project_id)throw Error("creation_provider_series_root_binding_changed");
    if(live&&rootRun.status!=="running")throw Error("creation_provider_series_root_not_live");
   }

   const state=await entry.sessions.get(owner.task_session_id),operation=state?.operations.find(value=>value.id===owner.operation_id),saved=await entry.sessions.store.getDocument(owner.task_session_id,owner.document.revision);
   if(!state||!operation||!saved||!same(saved,owner.document)||state.document.id!==owner.document.id||state.session.scope!==owner.scope||state.session.project_id!==owner.project_id||operation.provider_id!=="desktop_pipeline"||!operation.dispatched_at||operation.input_digest!==owner.input_digest||!same(operation.authorization,creationAdmissionAuthorization(owner))||owner.source.kind==="stage"&&operation.admission_digest!==owner.identity_digest)throw Error("creation_provider_operation_invalid");
   if(owner.source.kind==="stage"){
    const source=owner.source;let action:import("@onepix/agent-contracts").CreationJournalEventV2|undefined,decision:import("@onepix/agent-contracts").CreationJournalEventV2|undefined;
    await entry.journal.visit(owner.task_session_id,event=>{if(event.event_id===source.action_event_id)action=event;if(event.event_id===source.decision_event_id)decision=event;});
    if(!action||action.payload.type!=="action.intent"||!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||action.payload.operation_id!==owner.operation_id||action.payload.continuation_id!==source.continuation_id||action.payload.decision_event_id!==decision.event_id||hash(action)!==source.action_digest||hash(decision)!==source.decision_digest||hash(decision.payload.decision.input)!==source.command_input_digest)throw Error("creation_provider_original_action_invalid");
   }
   const currentOwner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(owner.task_session_id);
   if(currentOwner&&(currentOwner.revoked||currentOwner.scope.kind!==owner.scope||currentOwner.original_sha256!==owner.workspace_output_owner?.original_sha256&&owner.workspace_output_owner!==undefined))throw Error("creation_provider_work_access_denied");
   const metadata=await entry.dependencies.tasks.loadMetadata(run.task_id),workspace=await entry.dependencies.workspaces.load(run.task_id),destination=await entry.dependencies.metadata.get(admission.task_session_id);
   if(!metadata||metadata.created_at!==run.created_at||!same(metadata.input,admission.request.input)||!workspace||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||!destination||destination.output_policy!==workspace.output_policy||destination.project_id!==workspace.project_id)throw Error("creation_provider_task_binding_changed");
   if(live){
    if(originalVoice&&owner.operation_id===admission.operation_id){
     if(!entry.dependencies.productionPhase?.verifyVoice)throw Error("creation_provider_voice_authority_missing");
     await entry.dependencies.productionPhase.verifyVoice(admission,state,input,signal);
    }
    const current=await entry.dependencies.tasks.loadRun(run.task_id);
    if(!current||!same(current,run)||current.status!=="running"||!["dispatched","running"].includes(operation.status)||operation.cancel_requested_at)throw Error("creation_provider_run_not_live");
    if(!same(state.document,owner.document)){
     if(state.production_phase?.proof.pipeline_operation_id!==owner.operation_id||!entry.dependencies.productionPhase)throw Error("creation_provider_run_not_live");
     await entry.dependencies.productionPhase.verify(owner,state,"live",signal);
    }
    await assertCreationAdmissionNotCancelled(owner,entry.journal);
    const cancelId=`control_${hash(`cancel_${hash(owner.task_id).slice(0,40)}`)}`;
    await entry.journal.visit(owner.task_session_id,event=>{if(event.event_id===cancelId&&event.payload.type==="control.notice")throw Error("creation_provider_cancelled");});
    if(owner.source.kind==="stage"){
     const intent=await currentCreationIntent(entry,owner.task_session_id);
     if(intent&&(owner.source.authorization.kind!=="intent"||intent.grant.identity_digest!==owner.source.authorization.identity_digest))throw Error("creation_provider_intent_changed");
    }
   }
  };
  const authority=async(live:boolean)=>{
   signal.throwIfAborted();
   for(const checked of owner===admission?[owner]:[admission,owner])await validateCurrentAuthority(checked,revision&&checked===owner?false:live);
   if(revision)await revision.verify();
   const state=await entry.sessions.get(owner.task_session_id),operation=state!.operations.find(value=>value.id===owner.operation_id)!;
   if(live&&owner!==admission&&!admission.series_parent){
    const childState=await entry.sessions.get(admission.task_session_id),childAllowance=childState?.parent_allowance;
    const calls=state!.operations.flatMap(value=>value.provider_calls??[]).filter(call=>call.provider_task_id===admission.task_id);
    const reserved=calls.some(call=>call.id===callId),count=calls.length+(reserved?0:1);
    if(admission.budget.max_calls!==null&&count>admission.budget.max_calls||childAllowance&&childAllowance.max_calls!==null&&count>childAllowance.max_calls)throw Error("creation_provider_child_budget_exceeded");
   }
   return {scope:owner.scope,...(owner.project_id?{project_id:owner.project_id}:{}),capabilities:[operation.capability],...creationAdmissionAuthorization(owner)};
  };
  const originalCall=(await entry.sessions.get(owner.task_session_id))?.operations.find(value=>value.id===owner.operation_id)?.provider_calls?.find(call=>call.id===callId);
  await authority(originalCall===undefined);
  const commitAdmission=entry.recoveryAdmission();
  const service=new CreationOperationService({admission:commitAdmission,verifyProviderPhase:async(state,operation)=>{if(operation.id!==owner.operation_id||!entry.dependencies.productionPhase)throw Error("creation_provider_phase_authority_missing");return entry.dependencies.productionPhase.verify(owner,state,"live",signal);},store:entry.sessions.store,clock:entry.dependencies.clock,authorization:{resolve:async()=>authority(true)},port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("creation_provider_outer_submit_forbidden");},lookup:async()=>({status:"unknown"})}});
  const callInput={task_session_id:owner.task_session_id,operation_id:owner.operation_id,call_id:callId,...identity,...(revision?{production_revision:revision.binding}:{})};
  let recovered:AcceptedVideoRecovery|undefined;
  if(input.capability==="video"&&originalCall?.status==="unknown"&&options.recovery){
   if(admission.batch_parent||admission.batch_budget_owner)throw Error("creation_accepted_video_recovery_denied");
   for(let attempt=0;attempt<8;attempt++)try{
    await service.authorizeProviderCallRecovery(callInput,async()=>{recovered=await options.recovery!.prepareCall({snapshot:input.snapshot,request:input.request,task_session_id:owner.task_session_id,operation_id:owner.operation_id},signal);});break;
   }catch(error){recovered?.close();recovered=undefined;if(!(error instanceof CreationSessionError)||error.code!=="REVISION_CONFLICT"||attempt===7)throw error;}
   if(!recovered)throw Error("creation_accepted_video_recovery_denied");
  }
  // An accepted job is already charged. Never reserve a model call or provider call for observation.
  if(!recovered){
  if(admission.batch_budget_owner){
   const proof=admission.batch_budget_owner,root=await entry.initializations.get(proof.task_session_id);
   if(!root||root.identity_digest!==proof.identity_digest||root.kind!=="manual"||root.manual_draft?.kind!=="batch"||root.scope!==admission.scope||root.project_id!==admission.project_id)throw Error("creation_batch_budget_owner_invalid");
   await entry.reserveModelCall({task_session_id:root.task_session_id,call_id:callId,kind:"batch_provider",request_digest:identity.request_digest,model_digest:snapshotDigest,estimated_cost:identity.estimated_cost},root,admission.budget);
  }
  let reservation:Awaited<ReturnType<typeof service.reserveProviderCall>>|undefined;
  for(let attempt=0;attempt<8;attempt++)try{reservation=revision?await service.reserveProductionRevisionCall(callInput,async()=>{await revision.verify();await authority(true);}):await service.reserveProviderCall(callInput,async(_state,_operation,prior)=>{
   await verifyCreationProviderRetryableRejection({call:prior,snapshot:input.snapshot,request:input.request,resolve:(ref,active)=>options.resources.resolve(ref,active)},signal,()=>entry.dependencies.clock.now().getTime());
   await authority(true);
  });break;}catch(error){if(!(error instanceof CreationSessionError)||error.code!=="REVISION_CONFLICT"||attempt===7)throw error;}
  if(!reservation)throw Error("creation_provider_reservation_conflict");
  if(!reservation.dispatch){
   const saved=await options.resources.resolve(reservation.call.result_ref!,signal),proof=resultSchema.parse(JSON.parse(new TextDecoder().decode(saved.bytes)));
   if(proof.call_id!==callId||proof.request_digest!==identity.request_digest||proof.provider_task_id!==run.task_id||proof.provider_snapshot_digest!==snapshotDigest)throw Error("creation_provider_result_mismatch");
   await authority(false);
   if(options.originalArtifacts&&["speech","image","video"].includes(input.capability)){
    const {store,manifest}=options.originalArtifacts, verified = await verifiedOriginalArtifacts(store,input.capability,proof.output,run.task_id);
    await authority(false);signal.throwIfAborted();
    for (const {artifact, record} of verified) manifest.restoreProviderResult(proof.output as object,artifact,record);
   }
   await options.recovery?.acknowledgeResult?.({snapshot:input.snapshot,request:input.request,output:proof.output}).catch(()=>undefined);
   return proof.output as T;
  }
  }
  const settlement={task_session_id:owner.task_session_id,operation_id:owner.operation_id,call_id:callId,request_digest:identity.request_digest};
  let boundary:ImageFailureBoundary="authorization";
  const observeImageFailure=async(boundary:ImageFailureBoundary,error:unknown)=>{
   if(input.capability!=="image"||!options.observeImageFailure||!commitAdmission)return;
   const failure=error instanceof ProviderOperationError?error.failure:undefined;
   const matches=failure?.provider_id===request.selection.provider_id&&failure.correlation_id===request.correlation_id&&
    (failure.model_id===undefined||failure.model_id===request.selection.model_id);
   try{
    const current=await entry.dependencies.tasks.loadRun(run.task_id);
    if(current?.status!=="running"||current.task_id!==run.task_id||!current.origin||!same(current.origin,run.origin))return;
    await checkCreationCommitAdmission(commitAdmission);
    await options.observeImageFailure({
     task_id:run.task_id,call_id:callId,request_digest:identity.request_digest,boundary,
     ...(matches?{code:failure.code,provider_phase:failure.phase}:{code:"HOST_FAILURE"}),
    });
   }catch{/* Diagnostics cannot replace the original failure or the settlement. */}
  };
  const execute=()=>{
   boundary="provider_call";
   return dispatch();
  };
  try{
   await authority(true);signal.throwIfAborted();
   const before=!recovered&&options.originalArtifacts&&["speech","image","video"].includes(input.capability)?(await options.originalArtifacts.store.list(run.task_id)).map(record=>artifactRecordSchema.parse(record)):undefined;
   const output=recovered?await recovered.execute(signal) as T:options.outputHandoff?await options.outputHandoff.run({task_id:run.task_id,call_id:callId,request_digest:identity.request_digest,provider_snapshot_digest:snapshotDigest},execute):await execute();
   boundary="result_persistence";
   if(options.originalArtifacts&&["speech","image","video"].includes(input.capability)){
    const verified = await verifiedOriginalArtifacts(options.originalArtifacts.store,input.capability,output,run.task_id,before);
    if (recovered) for (const {artifact, record} of verified) options.originalArtifacts.manifest.restoreProviderResult(output as object,artifact,record);
   }
   // Retain an observed original response even when the caller cancelled while it ran.
   const proof=resultSchema.parse({schema_version:1,kind:"creation-provider-result",call_id:callId,request_digest:identity.request_digest,provider_task_id:run.task_id,provider_snapshot_digest:snapshotDigest,output});
   const result_ref=await options.resources.putJson(run.task_id,proof);
   boundary="ledger_settlement";
   await service.settleProviderCall({...settlement,status:"succeeded",result_ref});
   // Cleanup cannot downgrade the already durable original call outcome.
   await options.recovery?.acknowledgeResult?.({snapshot:input.snapshot,request:input.request,output}).catch(()=>undefined);
   return output;
  }catch(error){
   await observeImageFailure(boundary,error);
   let failed=false;
   if(input.capability==="image")try{
    const original=hash(input.request)===identity.request_digest;
    const localOpenAi=original?readOpenAiImageLocalRejection(error,input.request):undefined;
    const rejection=original&&!localOpenAi?(readDashScopeImageLocalRejection(error,input.request)??readArkImageSubmitRejection(error,input.request)):undefined;
    if(localOpenAi?.request_digest===identity.request_digest){
     const receipt=nativeProviderPreflightFailureReceiptSchema.parse({schema_version:1,kind:"creation-provider-local-failure",call_id:callId,request_digest:identity.request_digest,provider_task_id:run.task_id,provider_snapshot_digest:snapshotDigest,rejection:localOpenAi});
     const result_ref=await options.resources.putJson(run.task_id,receipt);
     await service.settleProviderCall({...settlement,status:"failed",result_ref});failed=true;
    }else if(rejection){
     const local=rejection.kind==="dashscope-image-local-rejection";
     const receipt=(local?localFailureReceiptSchema:submitFailureReceiptSchema).parse({schema_version:1,kind:local?"creation-provider-local-failure":"creation-provider-submit-failure",call_id:callId,request_digest:identity.request_digest,provider_task_id:run.task_id,provider_snapshot_digest:snapshotDigest,rejection});
     const result_ref=await options.resources.putJson(run.task_id,receipt);
     await service.settleProviderCall({...settlement,status:"failed",result_ref});failed=true;
    }
   }catch{/* Missing durable original refusal evidence must retain uncertainty. */}
   if(input.capability==="video"&&!recovered)try{
    const rejection=hash(input.request)===identity.request_digest?(readDashScopeVideoSubmitRejection(error,input.request)??readWaveSpeedVideoSubmitRejection(error,input.request)??readArkVideoRateLimitRejection(error,input.request)):undefined;
    if(rejection){
     const local=rejection.kind==="wavespeed-video-submit-rejection"&&rejection.disposition==="local-unsent";
     const receipt=(local?localFailureReceiptSchema:submitFailureReceiptSchema).parse({schema_version:1,kind:local?"creation-provider-local-failure":"creation-provider-submit-failure",call_id:callId,request_digest:identity.request_digest,provider_task_id:run.task_id,provider_snapshot_digest:snapshotDigest,rejection});
     const result_ref=await options.resources.putJson(run.task_id,receipt);
     await service.settleProviderCall({...settlement,status:"failed",result_ref});failed=true;
    }
   }catch{/* Missing durable original refusal evidence must retain uncertainty. */}
   if(!failed)try{await service.settleProviderCall({...settlement,status:"unknown"});}
   catch(settlementError){await observeImageFailure("ledger_settlement",settlementError);}
   throw error;
  }finally{recovered?.close();}
 }};
}

/** Optional owner is an independently verified original admission, never a rewritten child admission. */
function readAccountingOperation(parent:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,accountingOwner?:CreationAdmissionV2){
 const owner=accountingOwner??parent,operations=state.operations.filter(operation=>operation.id===owner.operation_id);
 if(accountingOwner){
  const operation=operations[0];
  if(owner.identity_digest!==hash(creationAdmissionIdentity(owner))||owner.input_digest!==hash(owner.request)||
   parent.identity_digest!==hash(creationAdmissionIdentity(parent))||parent.input_digest!==hash(parent.request)||
   owner.scope!==parent.scope||owner.project_id!==parent.project_id||!same(owner.provider_snapshot,parent.provider_snapshot)||
   state.session.task_session_id!==owner.task_session_id||state.session.scope!==owner.scope||state.session.project_id!==owner.project_id||state.document.id!==owner.document.id||
   operations.length!==1||!operation||operation.provider_id!=="desktop_pipeline"||!operation.dispatched_at||operation.status==="cancelled"||operation.cancel_requested_at||
   operation.input_digest!==owner.input_digest||operation.document_revision!==owner.document.revision||operation.input_revision!==owner.input_revision||
   "kind"in owner.request||operation.capability!==owner.request.pipeline_id||!same(operation.resource_versions,owner.document.resource_bindings)||
   !same(operation.authorization,creationAdmissionAuthorization(owner))||owner.source.kind==="stage"&&operation.admission_digest!==owner.identity_digest)throw Error("creation_produced_accounting_owner_mismatch");
 }
 return operations[0];
}

/** Read-only input provenance after the original source owner has verified current phase/shot authority. */
export async function readCreationProducedProviderResult(input:{
 parent:CreationAdmissionV2;state:import("@onepix/application").CreationStateV2;accounting_owner?:CreationAdmissionV2;
 request:unknown;capability:"speech"|"video"|"image";artifact:import("@onepix/domain").ArtifactRef;
 resources:Pick<TaskResourceStore,"resolve">;
},signal:AbortSignal):Promise<Extract<import("@onepix/application").PipelineProducedInputEvidence["proof"],{kind:"provider-result"}>>{
 signal.throwIfAborted();const request=requestOwner.parse(input.request),parent=input.parent;
 // Current-produced sources are narrowly asset-based; batch creation has only Standard children.
 if(parent.batch_parent||parent.task_id!==request.task_id||input.artifact.task_id!==request.task_id||!parent.provider_snapshot)throw Error("creation_produced_provider_original_mismatch");
 const callId=`provider_${hash({task_id:request.task_id,capability:input.capability,correlation_id:request.correlation_id}).slice(0,48)}`,requestDigest=hash(input.request);
 const calls=readAccountingOperation(parent,input.state,input.accounting_owner)?.provider_calls?.filter(call=>call.id===callId)??[];
 const call=calls[0];
 if(calls.length!==1||!call||call.status!=="succeeded"||!call.result_ref||call.capability!==input.capability||call.provider_task_id!==request.task_id||call.request_digest!==requestDigest||call.provider_snapshot_digest!==parent.provider_snapshot.digest||call.result_ref.task_id!==request.task_id)throw Error("creation_produced_provider_result_unavailable");
 const resolved=await input.resources.resolve(call.result_ref,signal),proof=resultSchema.parse(JSON.parse(new TextDecoder().decode(resolved.bytes)));
 if(proof.call_id!==callId||proof.request_digest!==requestDigest||proof.provider_task_id!==request.task_id||proof.provider_snapshot_digest!==parent.provider_snapshot.digest)throw Error("creation_produced_provider_result_mismatch");
 const output=input.capability==="speech"?speechSynthesisResultSchema.parse(proof.output):input.capability==="image"?imageGenerationResultSchema.parse(proof.output):videoGenerationResultSchema.parse(proof.output);
 if(!same(output.artifact,input.artifact)||output.diagnostics.length!==0)throw Error("creation_produced_provider_artifact_mismatch");
 signal.throwIfAborted();return {kind:"provider-result",call_id:callId,result_ref:call.result_ref,request:historyJsonValueSchema.parse(input.request),request_digest:requestDigest,provider_snapshot_digest:proof.provider_snapshot_digest};
}

/** Original successful submit proof. It proves an external task, never completed media. */
export async function readCreationWorkflowSubmission(input:{
 parent:CreationAdmissionV2;state:import("@onepix/application").CreationStateV2;accounting_owner?:CreationAdmissionV2;request:unknown;external_task_ref:string;adapter:{id:string;version:string};resources:Pick<TaskResourceStore,"resolve">;
},signal:AbortSignal):Promise<import("@onepix/application").PipelineWorkflowCollection["submit"]>{
 signal.throwIfAborted();const request=workflowSubmitRequestSchema.parse(input.request),parent=input.parent;
 if(parent.batch_parent||parent.task_id!==request.task_id||!parent.provider_snapshot||!request.selection.workflow_id)throw Error("creation_workflow_submit_original_mismatch");
 const call_id=`provider_${hash({task_id:request.task_id,capability:"workflow",correlation_id:request.correlation_id}).slice(0,48)}`,request_digest=hash(request),calls=readAccountingOperation(parent,input.state,input.accounting_owner)?.provider_calls?.filter(call=>call.id===call_id)??[],call=calls[0];
 if(calls.length!==1||!call||call.status!=="succeeded"||!call.result_ref||call.capability!=="workflow"||call.provider_task_id!==request.task_id||call.request_digest!==request_digest||call.provider_snapshot_digest!==parent.provider_snapshot.digest||call.result_ref.task_id!==request.task_id)throw Error("creation_workflow_submit_unavailable");
 const resolved=await input.resources.resolve(call.result_ref,signal),proof=resultSchema.parse(JSON.parse(new TextDecoder().decode(resolved.bytes)));
 if(proof.call_id!==call_id||proof.request_digest!==request_digest||proof.provider_task_id!==request.task_id||proof.provider_snapshot_digest!==parent.provider_snapshot.digest)throw Error("creation_workflow_submit_result_mismatch");
 const output=workflowSubmissionSchema.parse(proof.output);
 if(output.external_task_ref!==input.external_task_ref||!same(output.adapter,input.adapter))throw Error("creation_workflow_submit_external_mismatch");
 signal.throwIfAborted();return {call_id,result_ref:call.result_ref,request_digest,provider_snapshot_digest:proof.provider_snapshot_digest,external_task_ref:output.external_task_ref,adapter:output.adapter};
}

/** Reads original settled submission facts only. An unknown call must recover its own identity. */
export async function readCreationWaveSpeedPrimaryOutcome(input:{parent:CreationAdmissionV2;state:import("@onepix/application").CreationStateV2;accounting_owner?:CreationAdmissionV2;request:unknown;resources:Pick<TaskResourceStore,"resolve">},signal:AbortSignal):Promise<import("@onepix/application").DramaVideoPrimaryOutcome>{
 signal.throwIfAborted();const request=requestOwner.parse(input.request),parent=input.parent;
 if(parent.batch_parent||parent.task_id!==request.task_id||!parent.provider_snapshot||request.selection.provider_id!=="wavespeed"||request.selection.model_id!=="wavespeed-ai/longcat-avatar-1.5/multi"||request.selection.workflow_id)throw Error("creation_primary_original_mismatch");
 const call_id=`provider_${hash({task_id:request.task_id,capability:"video",correlation_id:request.correlation_id}).slice(0,48)}`,request_digest=hash(input.request),calls=readAccountingOperation(parent,input.state,input.accounting_owner)?.provider_calls?.filter(row=>row.id===call_id)??[];
 if(input.state.operations.flatMap(row=>row.provider_calls??[]).filter(row=>row.id===call_id).length!==calls.length)throw Error("creation_primary_original_call_mismatch");
 if(!calls.length)return{kind:"absent"};const call=calls[0]!;
 if(calls.length!==1||call.capability!=="video"||call.provider_task_id!==request.task_id||call.request_digest!==request_digest||call.provider_snapshot_digest!==parent.provider_snapshot.digest)throw Error("creation_primary_original_call_mismatch");
 if(call.status!=="failed")return{kind:"recover-original"};
 if(!call.result_ref)return{kind:"failed-unavailable"};if(call.result_ref.task_id!==request.task_id)throw Error("creation_primary_original_receipt_mismatch");
 const resource=await input.resources.resolve(call.result_ref,signal),parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resource.bytes)),candidate=submitFailureReceiptSchema.safeParse(parsed);
 if(!candidate.success)return{kind:"failed-unavailable"};const proof=candidate.data,rejection=proof.rejection;
 if(proof.call_id!==call_id||proof.request_digest!==request_digest||proof.provider_task_id!==request.task_id||proof.provider_snapshot_digest!==parent.provider_snapshot.digest||rejection.request_digest!==request_digest||rejection.task_id!==request.task_id||rejection.correlation_id!==request.correlation_id||rejection.profile_id!==request.selection.profile_id||rejection.provider_id!==request.selection.provider_id||rejection.model_id!==request.selection.model_id)throw Error("creation_primary_original_receipt_mismatch");
 signal.throwIfAborted();if(rejection.kind!=="wavespeed-video-submit-rejection"||rejection.fallback_reason!=="model-endpoint-post-not-allowed")return{kind:"failed-unavailable"};
 return{kind:"eligible-refusal",primary:{call_id,request_digest,result_ref:call.result_ref}};
}
