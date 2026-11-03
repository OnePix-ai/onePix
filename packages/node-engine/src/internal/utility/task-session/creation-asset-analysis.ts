import {taskOwnershipScope} from "@onepix/domain";
import {resolveCreationFileArtifact} from "./creation-file-references.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import {analyzeCreationImage,verifyCreationImageEvidence} from "./creation-image-analysis.js";
import {assertCreationAdmissionNotCancelled} from "./creation-cancellation.js";
import {currentCreationIntent} from "./creation-intent.js";
import {creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {analyzeCreationVideo,verifyCreationVideoEvidence} from "./creation-video-analysis.js";
import {analyzeCreationDocument,verifyCreationDocumentEvidence} from "./creation-document-analysis.js";
import {resolveCreationDocumentSource} from "./creation-document-source.js";
import {createHash} from "node:crypto";
import {assertAssetMediaRoute,assetMediaKindForMime,canonicalCreationValue,creationAssetAnalysisInputSchema,creationAssetAnalysisOutputSchema,creationAssetAnalysisEvidenceSchema,creationMaterializationProofSchema,type CreationAssetAnalysisInput,type CreationAssetAnalysisPort,type CreationMaterializationProof} from "@onepix/application";
import {createAssetAnalysisDefinition} from "@onepix/pipelines";
import {audioTranscriptionRequestSchema,audioTranscriptionResultSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import {FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {resolveCreationWorkspaceArtifact} from "./creation-source-adoption.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
interface Options {entry:()=>DesktopCreationEntry;resources:TaskResourceStore;documents?:import("@onepix/application").DocumentExtractionPort;media?:Pick<import("../standard/media-service.js").StandardMediaService,"sampleFrames"|"detectSceneCuts"|"imagePreview">;}

async function original(options:Options,taskId:string,input:CreationAssetAnalysisInput){
 const entry=options.entry(),admission=await entry.originalAdmission(taskId),scope=admission?.analysis_scope;
 if(!admission||"kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||!same(admission.request.input,input)||!scope||hash(scope)!==input.authorization_digest||!scope.modes.includes(input.mode)||!same(scope.limits,input.limits)||scope.task_session_id!==admission.task_session_id||scope.work_id!==admission.document.id)throw Error("analysis_original_scope_mismatch");
 if(!same(input.selection,scope.selections[input.mode==="transcription"?"transcription":"vision"]))throw Error("analysis_selection_changed");
 return admission;
}
async function current(options:Options,admission:CreationAdmissionV2,signal:AbortSignal,live=false){
 signal.throwIfAborted();const entry=options.entry(),state=await entry.sessions.get(admission.task_session_id),owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(admission.task_session_id);
 if(!state||!owner||owner.revoked||owner.original_sha256!==admission.workspace_output_owner?.original_sha256||state.document.id!==admission.document.id||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||owner.scope.kind!==admission.scope||owner.scope.kind==="project"&&owner.scope.project_id!==admission.project_id)throw Error("analysis_work_access_denied");
 if(live){
  if(Date.parse(creationAssetAnalysisInputSchema.parse(admission.request.input).deadline)<=entry.dependencies.clock.now().getTime())throw Error("analysis_deadline_expired");
  const run=await entry.dependencies.tasks.loadRun(admission.task_id);if(run?.status!=="running"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)throw Error("analysis_run_not_live");
  const operation=state.operations.find(value=>value.id===admission.operation_id);
  if(!operation||!operation.dispatched_at||!same(state.document,admission.document)||operation.cancel_requested_at||!["dispatched","running"].includes(operation.status)||operation.input_digest!==admission.input_digest||!same(operation.authorization,creationAdmissionAuthorization(admission))||admission.source.kind==="stage"&&operation.admission_digest!==admission.identity_digest)throw Error("analysis_operation_not_live");
  await assertCreationAdmissionNotCancelled(admission,entry.journal);
  if(admission.source.kind==="stage"){const intent=await currentCreationIntent(entry,admission.task_session_id);if(intent&&(admission.source.authorization.kind!=="intent"||intent.grant.identity_digest!==admission.source.authorization.identity_digest))throw Error("analysis_intent_changed");}
 }
 signal.throwIfAborted();
}
async function source(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,signal:AbortSignal,mode:"current"|"historical"="historical"){
 const entry=options.entry();await current(options,admission,signal,mode==="current");
 const read=async(raw:CreationAssetAnalysisInput["source"]):Promise<{bytes:Uint8Array;mediaType:string;resource?:import("@onepix/domain").ResourceRef}>=>{
  if(raw.kind==="generated-publication"||raw.kind==="asset-version-adoption"){
   const verified=await entry.dependencies.analysis?.verifySource?.(admission,raw,signal,mode);
   if(!verified||!same(raw,verified.source)||verified.source.proof.task_session_id!==admission.task_session_id)throw Error("analysis_source_proof_mismatch");
   return {bytes:verified.bytes,mediaType:verified.mediaType};
  }
  if(raw.kind==="composition-publication"){
   if(input.mode!=="video")throw Error("analysis_media_mode_mismatch");
   const verified=await entry.dependencies.quality?.verifyAnalysisSource?.(raw,requireVideoCreationDocument(admission.document),signal);
   if(!verified||verified.source.proof.task_session_id!==admission.task_session_id)throw Error("analysis_source_proof_mismatch");
   return {bytes:verified.bytes,mediaType:verified.mediaType};
  }
  if(raw.kind==="workspace-document"){
   const proof=await resolveCreationDocumentSource(entry,admission.task_session_id,raw.proof.import_operation_id,raw.proof.resource,signal);
   if(!same(proof,raw.proof)||input.mode!=="document")throw Error("analysis_source_proof_mismatch");
   const stored=await options.resources.resolve(proof.resource,signal);return{bytes:stored.bytes,mediaType:stored.mediaType,resource:proof.resource};
  }
  if(raw.kind==="file-reference"){const file=await resolveCreationFileArtifact({root:entry.dependencies.root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},admission.task_session_id,raw.artifact,signal);if(!file||file.id!==raw.origin.id||hash(file)!==raw.origin.receipt_digest||file.work_id!==admission.document.id)throw Error("analysis_source_proof_mismatch");const stored=await options.resources.resolve(file.resource,signal);return {bytes:stored.bytes,mediaType:stored.mediaType,resource:file.resource};}
  const receipt=await resolveCreationWorkspaceArtifact({root:entry.dependencies.root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},admission.task_session_id,raw.artifact);
  if(!receipt||receipt.id!==raw.origin.id||hash(receipt)!==raw.origin.receipt_digest||receipt.source.work_id!==admission.document.id)throw Error("analysis_source_proof_mismatch");
  const stored=await options.resources.resolve(receipt.source.resource,signal);return{bytes:stored.bytes,mediaType:stored.mediaType,resource:receipt.source.resource};
 };
 const sources=[input.source,...input.comparisons.map(row=>row.source)],result=[];let total=0;
 for(const [index,raw] of sources.entries()){
  const value=await read(raw),kind=assetMediaKindForMime(value.mediaType);total+=value.bytes.byteLength;
  if(total>input.limits.max_source_bytes||index>0&&kind!=="image")throw Error("analysis_comparison_source_limit");
  assertAssetMediaRoute({kind,media_type:value.mediaType,byte_count:value.bytes.byteLength,purpose:"analysis",consumers:[{id:"creation-analysis-materialization",max_bytes:Math.min(input.limits.max_source_bytes,kind==="document"?20*1024*1024:16*1024*1024),media_types:[value.mediaType],streaming:false}]});
  result.push(value);
 }
 return result;
}
async function verifyMaterialization(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,raw:CreationMaterializationProof,signal:AbortSignal){
 const proof=creationMaterializationProofSchema.parse(raw),items=[proof,...proof.comparisons.map(row=>row.proof)],expected=[input.source,...input.comparisons.map(row=>row.source)];
 if(proof.comparisons.length!==input.comparisons.length||proof.comparisons.some((row,i)=>row.role!==input.comparisons[i]!.role||row.purpose!==input.comparisons[i]!.purpose))throw Error("analysis_comparison_proof_mismatch");
 let total=0;for(const [index,item] of items.entries()){
  if(!same(item.source,expected[index])||item.target.task_id!==admission.task_id||item.task_session_id!==admission.task_session_id||item.work_id!==admission.document.id||item.role!=="analysis-input")throw Error("analysis_materialization_mismatch");
  const value=await options.resources.resolve(item.target,signal);total+=value.size;
  if(value.size!==item.byte_count||value.mediaType!==item.media_type||total>input.limits.max_source_bytes)throw Error("analysis_materialization_mismatch");
 }
 return proof;
}
function request(taskId:string,input:CreationAssetAnalysisInput,proof:CreationMaterializationProof){
 if(!input.selection)throw Error("analysis_provider_unavailable");
 const correlation_id=`correlation_${hash({taskId,input}).slice(0,26)}`;
 if(input.mode==="transcription")return {capability:"transcription" as const,value:audioTranscriptionRequestSchema.parse({task_id:taskId,correlation_id,selection:input.selection,audio:proof.target,language_hints:[],prompt:input.question})};
 throw Error("analysis_adapter_unavailable");
}
function transcriptionEvidence(taskId:string,input:CreationAssetAnalysisInput,proof:CreationMaterializationProof,resultRef:import("@onepix/domain").ResourceRef,result:import("@onepix/model-ports").AudioTranscriptionResult){
 return creationAssetAnalysisEvidenceSchema.parse({schema_version:2,task_id:taskId,input_digest:hash(input),source:proof,mode:"transcription",provider_result_refs:[resultRef],text:result.transcript,description:result.transcript.slice(0,16384),basis:"transcription",confidence:"unknown",coverage:{kind:"untimed-audio",complete:true},diagnostics:result.diagnostics.map(value=>JSON.stringify(value)).slice(0,32),adapter:result.adapter});
}
export async function verifyCreationAnalysis(options:Options,admission:CreationAdmissionV2,raw:unknown,signal:AbortSignal=new AbortController().signal){
 const input=creationAssetAnalysisInputSchema.parse(admission.request.input),output=creationAssetAnalysisOutputSchema.parse(raw);
 if(output.task_id!==admission.task_id||output.input_digest!==hash(input))throw Error("analysis_output_mismatch");
 await original(options,admission.task_id,input);await source(options,admission,input,signal);
 const saved=await options.resources.resolve(output.result_ref,signal),evidence=creationAssetAnalysisEvidenceSchema.parse(JSON.parse(new TextDecoder().decode(saved.bytes)));
 if(evidence.task_id!==admission.task_id||evidence.input_digest!==output.input_digest||evidence.mode!==input.mode||!same(evidence.source.source,input.source)||evidence.source.task_session_id!==admission.task_session_id||evidence.source.work_id!==admission.document.id)throw Error("analysis_evidence_mismatch");
 await verifyMaterialization(options,admission,input,evidence.source,signal);
 if(input.mode==="vision"){await verifyCreationImageEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 if(input.mode==="video"){await verifyCreationVideoEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 if(input.mode==="document"){await verifyCreationDocumentEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 const expected=request(admission.task_id,input,evidence.source),state=await options.entry().sessions.get(admission.task_session_id),op=state?.operations.find(value=>value.id===admission.operation_id);
 const call=op?.provider_calls?.find(value=>value.request_digest===hash(expected.value)&&value.provider_task_id===admission.task_id&&value.capability===expected.capability);
 if(!call||call.status!=="succeeded"||!call.result_ref||!same(evidence.provider_result_refs,[call.result_ref]))throw Error("analysis_provider_result_unproven");
 const result=JSON.parse(new TextDecoder().decode((await options.resources.resolve(call.result_ref,signal)).bytes));
 if(result.call_id!==call.id||result.request_digest!==call.request_digest||result.provider_task_id!==admission.task_id)throw Error("analysis_provider_result_mismatch");
 const response=audioTranscriptionResultSchema.parse(result.output);
 if(!same(evidence,transcriptionEvidence(admission.task_id,input,evidence.source,call.result_ref,response)))throw Error("analysis_observation_changed");
 await current(options,admission,signal);return evidence;
}
export function createUtilityAssetAnalysisTaskServiceFactory(options:Options){
 return {create(lease:ProviderRegistryLease){
 const analysis:CreationAssetAnalysisPort={
  async materialize(taskId,raw,signal){
   const input=creationAssetAnalysisInputSchema.parse(raw);const remaining=Math.min(input.limits.max_duration_ms,Date.parse(input.deadline)-options.entry().dependencies.clock.now().getTime());if(remaining<=0)throw Error("analysis_deadline_expired");signal=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);const admission=await original(options,taskId,input),sources=await source(options,admission,input,signal,"current");
   const entry=options.entry(),run=await entry.dependencies.tasks.loadRun(taskId),metadata=await entry.dependencies.tasks.loadMetadata(taskId),workspace=await entry.dependencies.workspaces.load(taskId),destination=await entry.dependencies.metadata.get(admission.task_session_id);
   if(run?.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||!metadata||!same(metadata.input,input)||metadata.created_at!==run.created_at||!workspace||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||!destination||destination.output_policy!==workspace.output_policy||destination.project_id!==workspace.project_id)throw Error("analysis_target_task_unowned");
   const admit=()=>current(options,admission,signal,true),proofs:import("@onepix/application").CreationMaterializationProof["comparisons"][number]["proof"][]=[];
   for(const [index,value] of sources.entries()){
    await admit();const target=value.resource?await options.resources.copyInto(taskId,value.resource,admit,signal):await options.resources.putDerivedMedia(taskId,{bytes:value.bytes,mediaType:value.mediaType,displayName:index===0?"Original review input":`Comparison ${index}`},admit,signal),bytes=await options.resources.resolve(target,signal);
    proofs.push({schema_version:2 as const,source:index===0?input.source:input.comparisons[index-1]!.source,target,task_session_id:admission.task_session_id,work_id:admission.document.id,role:"analysis-input" as const,byte_count:bytes.size,media_type:bytes.mediaType});
   }
   return creationMaterializationProofSchema.parse({...proofs[0],comparisons:input.comparisons.map((item,i)=>({role:item.role,purpose:item.purpose,proof:proofs[i+1]}))});
  },
  async analyze(taskId,input,proof,signal){
   const admission=await original(options,taskId,input);await source(options,admission,input,signal,"current");await verifyMaterialization(options,admission,input,proof,signal);await current(options,admission,signal,true);
   const remaining=Math.min(input.limits.max_duration_ms,Date.parse(input.deadline)-options.entry().dependencies.clock.now().getTime());if(remaining<=0)throw Error("analysis_deadline_expired");
   if(input.mode==="document"||input.mode==="video"||input.mode==="vision"){
    const bounded=AbortSignal.any([signal,AbortSignal.timeout(remaining)]),admit=()=>current(options,admission,bounded,true);
    const evidence=await (input.mode==="document"?analyzeCreationDocument:input.mode==="vision"?analyzeCreationImage:analyzeCreationVideo)(options,lease,admission,input,proof,admit,bounded);
    const result_ref=await options.resources.putJson(taskId,evidence,bounded,admit);return creationAssetAnalysisOutputSchema.parse({schema_version:2,task_id:taskId,input_digest:hash(input),result_ref});
   }
   if(input.mode==="transcription"&&!proof.media_type.startsWith("audio/"))throw Error("analysis_media_mode_mismatch");
   const expected=request(taskId,input,proof),bounded=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
   const result=audioTranscriptionResultSchema.parse(await lease.resolveTranscription(input.selection!).transcribe(expected.value,bounded));
   if(Buffer.byteLength(result.transcript,"utf8")>input.limits.max_text_bytes)throw Error("analysis_text_limit");
   const state=await options.entry().sessions.get(admission.task_session_id),call=state?.operations.find(op=>op.id===admission.operation_id)?.provider_calls?.find(call=>call.request_digest===hash(expected.value)&&call.provider_task_id===taskId);
   if(call?.status!=="succeeded"||!call.result_ref)throw Error("analysis_provider_result_unproven");
   const evidence=transcriptionEvidence(taskId,input,proof,call.result_ref,result),admit=()=>current(options,admission,bounded,true);
   await admit();const result_ref=await options.resources.putJson(taskId,evidence,bounded,admit);await admit();
   return creationAssetAnalysisOutputSchema.parse({schema_version:2,task_id:taskId,input_digest:hash(input),result_ref});
  },
  async verify(taskId,input,output,signal){return verifyCreationAnalysis(options,await original(options,taskId,input),output,signal);},
 };
 return {definition:createAssetAnalysisDefinition(),services:{analysis},lease,snapshot:lease.snapshot};
 }};
}
export type UtilityAssetAnalysisTaskServiceFactory=ReturnType<typeof createUtilityAssetAnalysisTaskServiceFactory>;
