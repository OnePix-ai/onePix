import { measureReviewAudio } from "./creation-media-inspect.js";
import {authoredSceneText,framesToSamplesCeil,resourceRefSchema,taskOwnershipScope,type ResourceRef} from "@onepix/domain";
import {resolveCreationFileArtifact} from "./creation-file-references.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import {analyzeCreationImage,verifyCreationImageEvidence} from "./creation-image-analysis.js";
import {assertCreationAdmissionNotCancelled} from "./creation-cancellation.js";
import {resolveActivatedCreationIntentFromEvents} from "../../creation-intent-authority.js";
import {creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {analyzeCreationVideo,verifyCreationVideoEvidence} from "./creation-video-analysis.js";
import {analyzeCreationDocument,verifyCreationDocumentEvidence} from "./creation-document-analysis.js";
import {resolveCreationDocumentSource} from "./creation-document-source.js";
import {createHash} from "node:crypto";
import {assertAssetMediaRoute,assetMediaKindForMime,canonicalCreationValue,creationAssetAnalysisInputSchema,creationAssetAnalysisOutputSchema,creationAssetAnalysisEvidenceSchema,creationMaterializationProofSchema,type CreationAssetAnalysisInput,type CreationAssetAnalysisPort,type CreationMaterializationProof} from "@onepix/application";
import {createAssetAnalysisDefinition} from "@onepix/pipelines";
import {compositionLimits,mediaLimits} from "@onepix/media";
import {inspectDialogueWav} from "@onepix/media/node";
import {audioTranscriptionRequestSchema,audioTranscriptionResultSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import {FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import type {CreationAdmissionV2,CreationJournalEventV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {resolveCreationWorkspaceArtifact} from "./creation-source-adoption.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
interface Options {entry:()=>DesktopCreationEntry;resources:TaskResourceStore;documents?:import("@onepix/application").DocumentExtractionPort;media?:Pick<import("../standard/media-service.js").StandardMediaService,"sampleFrames"|"detectSceneCuts"|"imagePreview">&Partial<Pick<import("../standard/media-service.js").StandardMediaService,"executeAnalysisSource">>;}

function videoSnapshot(input:CreationAssetAnalysisInput) {
 if(input.source.kind!=="composition-publication"||(!input.transition_frames&&!input.video_frame_range))return;
 return {artifact:input.source.artifact,...(input.transition_frames?{transition_frames:input.transition_frames}:{}),...(input.video_frame_range?{video_frame_range:input.video_frame_range}:{})};
}
function requestedAudioSamples(input:CreationAssetAnalysisInput) {
 const range=input.audio_range;
 if(!range)return;
 return {sample_rate:48000 as const,start_sample:range.start_ms*48,end_sample:range.end_ms*48};
}

async function original(options:Options,taskId:string,input:CreationAssetAnalysisInput){
 const entry=options.entry(),admission=await entry.originalAdmission(taskId),scope=admission?.analysis_scope;
 if(!admission||"kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||!same(admission.request.input,input)||!scope||hash(scope)!==input.authorization_digest||!scope.modes.includes(input.mode)||!same(scope.limits,input.limits)||scope.task_session_id!==admission.task_session_id||scope.work_id!==admission.document.id)throw Error("analysis_original_scope_mismatch");
 if(!same(input.selection,scope.selections[input.mode==="transcription"?"transcription":"vision"]))throw Error("analysis_selection_changed");
 return admission;
}
async function current(options:Options,admission:CreationAdmissionV2,signal:AbortSignal,verifyJournal?:()=>Promise<void>){
 signal.throwIfAborted();
 const entry=options.entry(),[state,owner,run]=await Promise.all([
  entry.sessions.get(admission.task_session_id),new FileWorkspaceOwnerStore(entry.dependencies.root).get(admission.task_session_id),
  verifyJournal ? entry.dependencies.tasks.loadRun(admission.task_id) : undefined,
 ]);
 if(!state||!owner||owner.revoked||owner.original_sha256!==admission.workspace_output_owner?.original_sha256||state.document.id!==admission.document.id||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||owner.scope.kind!==admission.scope||owner.scope.kind==="project"&&owner.scope.project_id!==admission.project_id)throw Error("analysis_work_access_denied");
 if(verifyJournal){
  if(Date.parse(creationAssetAnalysisInputSchema.parse(admission.request.input).deadline)<=entry.dependencies.clock.now().getTime())throw Error("analysis_deadline_expired");
  if(run?.status!=="running"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)throw Error("analysis_run_not_live");
  const operation=state.operations.find(value=>value.id===admission.operation_id);
  if(!operation||!operation.dispatched_at||!same(state.document,admission.document)||operation.cancel_requested_at||!["dispatched","running"].includes(operation.status)||operation.input_digest!==admission.input_digest||!same(operation.authorization,creationAdmissionAuthorization(admission))||admission.source.kind==="stage"&&operation.admission_digest!==admission.identity_digest)throw Error("analysis_operation_not_live");
  await verifyJournal();
 }
 signal.throwIfAborted();
}

function analysisChecks(options:Options,admission:CreationAdmissionV2,signal:AbortSignal){
 const entry=options.entry(),id=admission.task_session_id,journal=entry.journal;
 const intentEvidence={root:entry.dependencies.root,journal,initializations:entry.initializations,admissions:entry.admissions};
 let verifiedCount: number|undefined;
 const verify=async(fresh:boolean)=>{
  if(!fresh&&verifiedCount!==undefined&&await journal.readCommittedEventCount(id)===verifiedCount)return;
  for(;;){
   signal.throwIfAborted();
   const events:CreationJournalEventV2[]=[];
   await journal.visit(id,event=>{events.push(event);});
   await assertCreationAdmissionNotCancelled(admission,{visit:async(_id,visitor)=>events.forEach(visitor)});
   if(admission.source.kind==="stage"){
    const intent=await resolveActivatedCreationIntentFromEvents(intentEvidence,id,events);
    if(intent&&(admission.source.authorization.kind!=="intent"||intent.grant.identity_digest!==admission.source.authorization.identity_digest))throw Error("analysis_intent_changed");
   }
   // An event may have been committed while resolving the immutable grant.
   if(await journal.readCommittedEventCount(id)===events.length){
    verifiedCount=events.length;
    return;
   }
  }
 };
 // Intermediate private artifacts can reuse a replay while its head is current.
 // Paid dispatch and final evidence authenticate the original history again.
 return {
  intermediate:()=>current(options,admission,signal,()=>verify(false)),
  verified:()=>current(options,admission,signal,()=>verify(true)),
 };
}

async function withinAnalysisDeadline<T>(options:Options,input:CreationAssetAnalysisInput,signal:AbortSignal,run:(bounded:AbortSignal)=>Promise<T>){
 const deadline=Date.parse(input.deadline),clock=options.entry().dependencies.clock;
 const timeout={code:"WORKFLOW_FAILED",message:"Asset analysis exceeded its time limit",retryable:false} as const;
 signal.throwIfAborted();
 const remaining=Math.min(input.limits.max_duration_ms,deadline-clock.now().getTime());
 if(remaining<=0)throw timeout;
 const timer=AbortSignal.timeout(remaining),bounded=AbortSignal.any([signal,timer]);
 try{
  const result=await run(bounded);
  bounded.throwIfAborted();
  if(clock.now().getTime()>=deadline)throw timeout;
  return result;
 }
 catch(error){if(!signal.aborted&&(timer.aborted||clock.now().getTime()>=deadline))throw timeout;throw error;}
}

async function source(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,signal:AbortSignal,mode:"current"|"historical"="historical"){
 const entry=options.entry();
 const read=async(raw:CreationAssetAnalysisInput["source"]):Promise<{bytes:Uint8Array;mediaType:string;resource?:import("@onepix/domain").ResourceRef}>=>{
  if(raw.kind==="generated-publication"||raw.kind==="asset-version-adoption"){
   const verified=await entry.dependencies.analysis?.verifySource?.(admission,raw,signal,mode);
   if(!verified||!same(raw,verified.source)||verified.source.proof.task_session_id!==admission.task_session_id)throw Error("analysis_source_proof_mismatch");
   return {bytes:verified.bytes,mediaType:verified.mediaType};
  }
  if(raw.kind==="composition-publication"){
   if(input.mode!=="video"&&!input.audio_range)throw Error("analysis_media_mode_mismatch");
   const verified=await entry.dependencies.quality?.verifyAnalysisSource?.(raw,requireVideoCreationDocument(admission.document),signal);
   if(!verified||!same(raw,verified.source)||verified.source.proof.task_session_id!==admission.task_session_id)throw Error("analysis_source_proof_mismatch");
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
  const value=await read(raw),kind=assetMediaKindForMime(value.mediaType);
  if(index===0&&(input.audio_range||videoSnapshot(input))){
   const limit=input.audio_range?mediaLimits.downloadBytes:compositionLimits.maxSourceBytes;
   if(kind!=="video"||!value.bytes.byteLength||value.bytes.byteLength>limit)throw Error("analysis_composition_source_limit");
   result.push(value);continue;
  }
  total+=value.bytes.byteLength;
  const videoCandidate = input.mode==="video" && kind==="video" && input.comparisons[index-1]?.role==="candidate";
  if(total>input.limits.max_source_bytes||index>0&&kind!=="image"&&!videoCandidate)throw Error("analysis_comparison_source_limit");
  assertAssetMediaRoute({kind,media_type:value.mediaType,byte_count:value.bytes.byteLength,purpose:"analysis",consumers:[{id:"creation-analysis-materialization",max_bytes:Math.min(input.limits.max_source_bytes,kind==="document"?20*1024*1024:16*1024*1024),media_types:[value.mediaType],streaming:false}]});
  result.push(value);
 }
 return result;
}
async function verifyMaterialization(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,raw:CreationMaterializationProof,signal:AbortSignal){
 const proof=creationMaterializationProofSchema.parse(raw),items=[proof,...proof.comparisons.map(row=>row.proof)],expected=[input.source,...input.comparisons.map(row=>row.source)];
 const expectedAudio=requestedAudioSamples(input),expectedVideo=videoSnapshot(input);
 if(proof.comparisons.length!==input.comparisons.length||proof.comparisons.some((row,i)=>row.role!==input.comparisons[i]!.role||row.purpose!==input.comparisons[i]!.purpose))throw Error("analysis_comparison_proof_mismatch");
 let total=0;for(const [index,item] of items.entries()){
  if(!same(item.source,expected[index])||item.target.task_id!==admission.task_id||item.task_session_id!==admission.task_session_id||item.work_id!==admission.document.id||item.role!=="analysis-input")throw Error("analysis_materialization_mismatch");
  if(!same(item.source_audio_range,index===0?expectedAudio:undefined)||Boolean(item.video_snapshot)!==(index===0&&expectedVideo!==undefined))throw Error("analysis_materialization_range_mismatch");
  const value=await options.resources.resolve(item.target,signal);total+=value.size;
  if(value.size!==item.byte_count||value.mediaType!==item.media_type||total>input.limits.max_source_bytes)throw Error("analysis_materialization_mismatch");
  if(item.video_snapshot&&!same(JSON.parse(new TextDecoder().decode(value.bytes)),expectedVideo))throw Error("analysis_materialization_snapshot_mismatch");
 }
 return proof;
}

async function materializeAudioRange(options:Options,taskId:string,input:CreationAssetAnalysisInput,bytes:Uint8Array,admit:()=>Promise<void>,signal:AbortSignal):Promise<ResourceRef> {
 const range=requestedAudioSamples(input),interval=input.audio_range,media=options.media,source=input.source;
 if(!range||!interval||source.kind!=="composition-publication"||!media?.executeAnalysisSource)throw Error("analysis_audio_range_unavailable");
 const video=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${hash(source.artifact).slice(0,26)}`,digest:source.artifact.digest});
 const {start_sample,end_sample}=range;
 const result=await media.executeAnalysisSource({kind:"extractAudioRange",operation:"extract_published_audio_range",video,start_sample,end_sample},bytes,signal,admit);
 if(result.kind!=="extracted-audio-range"||result.source_digest!==video.digest||result.start_sample!==start_sample||result.end_sample!==end_sample||result.sample_rate!==range.sample_rate||result.bytes.byteLength>input.limits.max_source_bytes)throw Error("analysis_audio_extraction_invalid");
 return options.resources.putDerivedMedia(taskId,{bytes:result.bytes,mediaType:"audio/wav",displayName:`Audio review ${interval.start_ms}-${interval.end_ms} ms`},admit,signal);
}

async function audioRangeEvidence(options:Options,admission:CreationAdmissionV2,proof:CreationMaterializationProof,signal:AbortSignal){
 const range=proof.source_audio_range;
 if(!range||proof.source.kind!=="composition-publication")return;
 const audio=inspectDialogueWav((await options.resources.resolve(proof.target,signal)).bytes);
 if(audio.sample_rate!==range.sample_rate||audio.samples!==range.end_sample-range.start_sample)throw Error("analysis_materialization_audio_mismatch");
 const levels=measureReviewAudio(audio.pcm);
 const document=requireVideoCreationDocument(admission.document),fps=document.brief.output.fps;
 // Authenticated compositions are gap-free and keep each shot's core clips together.
 // The first core starts the shot clock. Splitting a visual clip cannot move or duplicate its cues.
 const shotStarts=new Map<string,number>();
 for(const clip of document.timeline.clips)if(!shotStarts.has(clip.shot_id))shotStarts.set(clip.shot_id,clip.start_frame);
 const captions=document.shots.flatMap(shot=>{
  const shotStart=shotStarts.get(shot.id);
  if(shotStart===undefined)return [];
  return authoredSceneText(shot).flatMap(cue=>{
   if(cue.role!=="caption")return [];
   const start_frame=shotStart+cue.start_frame,end_frame=start_frame+cue.duration_frames;
   if(framesToSamplesCeil(start_frame,range.sample_rate,fps)>=range.end_sample||framesToSamplesCeil(end_frame,range.sample_rate,fps)<=range.start_sample)return [];
   return [{shot_id:shot.id,start_frame,end_frame,text:cue.content.slice(0,4096)}];
  });
 });
 const authored_captions=captions.slice(0,32).map(cue=>{
  const first=framesToSamplesCeil(cue.start_frame,range.sample_rate,fps);
  const end=framesToSamplesCeil(cue.end_frame,range.sample_rate,fps);
  const start_sample=Math.max(first,range.start_sample),end_sample=Math.min(end,range.end_sample);
  const measured=measureReviewAudio(audio.pcm.subarray(start_sample-range.start_sample,end_sample-range.start_sample));
  return {...cue,signal:{start_sample,end_sample,fully_covered:start_sample===first&&end_sample===end,
   digital_silence:measured.sample_peak_dbfs===null,peak_dbfs:measured.sample_peak_dbfs,rms_dbfs:measured.rms_dbfs}};
 });
 return {source_digest:proof.source.artifact.digest,work_revision:proof.source.proof.work.revision,range,peak_dbfs:levels.sample_peak_dbfs,rms_dbfs:levels.rms_dbfs,authored_captions,authored_caption_count:captions.length};
}
function captionTextComparison(range:NonNullable<Awaited<ReturnType<typeof audioRangeEvidence>>>,text:string) {
 const normalize=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu,"");
 const cue=range.authored_captions[0];
 if(range.authored_caption_count!==1||!cue?.signal.fully_covered||cue.text.length>=4096||!normalize(text)||!normalize(cue.text))return "not-assessed";
 return normalize(cue.text)===normalize(text)?"normalized-match":"different";
}
function request(taskId:string,input:CreationAssetAnalysisInput,proof:CreationMaterializationProof){
 if(!input.selection)throw Error("analysis_provider_unavailable");
 const correlation_id=`correlation_${hash({taskId,input}).slice(0,26)}`;
 if(input.mode==="transcription")return {capability:"transcription" as const,value:audioTranscriptionRequestSchema.parse({task_id:taskId,correlation_id,selection:input.selection,audio:proof.target,language_hints:[],prompt:input.question})};
 throw Error("analysis_adapter_unavailable");
}
function transcriptionEvidence(taskId:string,input:CreationAssetAnalysisInput,proof:CreationMaterializationProof,range:Awaited<ReturnType<typeof audioRangeEvidence>>,provider?:{ref:ResourceRef;result:import("@onepix/model-ports").AudioTranscriptionResult}){
 const text=provider?.result.transcript??"";
 return creationAssetAnalysisEvidenceSchema.parse({schema_version:2,task_id:taskId,input_digest:hash(input),source:proof,mode:"transcription",provider_result_refs:provider?[provider.ref]:[],text,description:provider?text.slice(0,16384):"The extracted review audio contains only digital silence after mono conversion.",basis:provider?"transcription":"deterministic-extraction",confidence:"unknown",coverage:{kind:range?"audio-interval":"untimed-audio",complete:!range},
  ...(range?{audio_range:{...range,caption_text_comparison:captionTextComparison(range,text),transcript_timing:provider?"untimed":"not-assessed"}}:{}),
  diagnostics:[...(range?["Levels are measured on mono review audio; captions are authored timeline cues, not visual OCR. Caption text comparison uses the whole untimed interval. Signal includes the full mix. Neither proves word timing or lip sync."]:[]),...(provider?.result.diagnostics.map(value=>JSON.stringify(value).slice(0,1024))??[])].slice(0,32),adapter:provider?.result.adapter??{id:"ffmpeg-published-audio-range",version:"1.0.0"}});
}
export async function verifyCreationAnalysis(options:Options,admission:CreationAdmissionV2,raw:unknown,signal:AbortSignal=new AbortController().signal){
 const input=creationAssetAnalysisInputSchema.parse(admission.request.input),output=creationAssetAnalysisOutputSchema.parse(raw);
 if(output.task_id!==admission.task_id||output.input_digest!==hash(input))throw Error("analysis_output_mismatch");
 await original(options,admission.task_id,input);await current(options,admission,signal);await source(options,admission,input,signal);
 const saved=await options.resources.resolve(output.result_ref,signal),evidence=creationAssetAnalysisEvidenceSchema.parse(JSON.parse(new TextDecoder().decode(saved.bytes)));
 if(evidence.task_id!==admission.task_id||evidence.input_digest!==output.input_digest||evidence.mode!==input.mode||!same(evidence.source.source,input.source)||evidence.source.task_session_id!==admission.task_session_id||evidence.source.work_id!==admission.document.id)throw Error("analysis_evidence_mismatch");
 await verifyMaterialization(options,admission,input,evidence.source,signal);
 if(input.mode==="vision"){await verifyCreationImageEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 if(input.mode==="video"){await verifyCreationVideoEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 if(input.mode==="document"){await verifyCreationDocumentEvidence(options,admission,input,evidence,signal);await current(options,admission,signal);return evidence;}
 const range=await audioRangeEvidence(options,admission,evidence.source,signal);
 if(range&&range.peak_dbfs===null){
  if(!same(evidence,transcriptionEvidence(admission.task_id,input,evidence.source,range)))throw Error("analysis_observation_changed");
  await current(options,admission,signal);return evidence;
 }
 const expected=request(admission.task_id,input,evidence.source),state=await options.entry().sessions.get(admission.task_session_id),op=state?.operations.find(value=>value.id===admission.operation_id);
 const call=op?.provider_calls?.find(value=>value.request_digest===hash(expected.value)&&value.provider_task_id===admission.task_id&&value.capability===expected.capability);
 if(!call||call.status!=="succeeded"||!call.result_ref||!same(evidence.provider_result_refs,[call.result_ref]))throw Error("analysis_provider_result_unproven");
 const result=JSON.parse(new TextDecoder().decode((await options.resources.resolve(call.result_ref,signal)).bytes));
 if(result.call_id!==call.id||result.request_digest!==call.request_digest||result.provider_task_id!==admission.task_id)throw Error("analysis_provider_result_mismatch");
 const response=audioTranscriptionResultSchema.parse(result.output);
 if(!same(evidence,transcriptionEvidence(admission.task_id,input,evidence.source,range,{ref:call.result_ref,result:response})))throw Error("analysis_observation_changed");
 await current(options,admission,signal);return evidence;
}
export function createUtilityAssetAnalysisTaskServiceFactory(options:Options){
 return {create(lease:ProviderRegistryLease){
 const analysis:CreationAssetAnalysisPort={
  async materialize(taskId,raw,signal){
   const input=creationAssetAnalysisInputSchema.parse(raw);
   return withinAnalysisDeadline(options,input,signal,async bounded=>{
    const admission=await original(options,taskId,input),admit=analysisChecks(options,admission,bounded).intermediate;
    await admit();
    const sources=await source(options,admission,input,bounded,"current"),entry=options.entry();
    const [run,metadata,workspace,destination]=await Promise.all([entry.dependencies.tasks.loadRun(taskId),entry.dependencies.tasks.loadMetadata(taskId),entry.dependencies.workspaces.load(taskId),entry.dependencies.metadata.get(admission.task_session_id)]);
    if(run?.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||!metadata||!same(metadata.input,input)||metadata.created_at!==run.created_at||!workspace||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||!destination||destination.output_policy!==workspace.output_policy||destination.project_id!==workspace.project_id)throw Error("analysis_target_task_unowned");
    const proofs: CreationMaterializationProof["comparisons"][number]["proof"][]=[];
    for(const [index,value] of sources.entries()){
     await admit();
     const range=index===0?requestedAudioSamples(input):undefined,snapshot=index===0?videoSnapshot(input):undefined;
     const target=range?await materializeAudioRange(options,taskId,input,value.bytes,admit,bounded):snapshot?await options.resources.putJson(taskId,snapshot,bounded,admit):value.resource?await options.resources.copyInto(taskId,value.resource,admit,bounded):await options.resources.putDerivedMedia(taskId,{bytes:value.bytes,mediaType:value.mediaType,displayName:index===0?"Original review input":`Comparison ${index}`},admit,bounded);
     const bytes=await options.resources.resolve(target,bounded);
     proofs.push({schema_version:2,source:index===0?input.source:input.comparisons[index-1]!.source,target,task_session_id:admission.task_session_id,work_id:admission.document.id,role:"analysis-input",byte_count:bytes.size,media_type:bytes.mediaType,...(range?{source_audio_range:range}:{}),...(snapshot?{video_snapshot:true as const}:{})});
    }
    return creationMaterializationProofSchema.parse({...proofs[0],comparisons:input.comparisons.map((item,i)=>({role:item.role,purpose:item.purpose,proof:proofs[i+1]}))});
   });
  },
  async analyze(taskId,input,proof,signal){
   return withinAnalysisDeadline(options,input,signal,async bounded=>{
    const admission=await original(options,taskId,input),checks=analysisChecks(options,admission,bounded);
    await checks.intermediate();
    const sources=await source(options,admission,input,bounded,"current");
    await verifyMaterialization(options,admission,input,proof,bounded);
    const publish=async(evidence:ReturnType<typeof creationAssetAnalysisEvidenceSchema.parse>)=>{
     await checks.verified();
     const result_ref=await options.resources.putJson(taskId,evidence,bounded,checks.intermediate);
     return creationAssetAnalysisOutputSchema.parse({schema_version:2,task_id:taskId,input_digest:hash(input),result_ref});
    };
    if(input.mode==="video")return publish(await analyzeCreationVideo(options,lease,admission,input,proof,checks.intermediate,bounded,proof.video_snapshot?sources[0]?.bytes:undefined,checks.verified));
    if(input.mode==="document"||input.mode==="vision"){
     const analyze=input.mode==="document"?analyzeCreationDocument:analyzeCreationImage;
     return publish(await analyze(options,lease,admission,input,proof,checks.verified,bounded));
    }
    if(!proof.media_type.startsWith("audio/"))throw Error("analysis_media_mode_mismatch");
    const range=await audioRangeEvidence(options,admission,proof,bounded);
    if(range&&range.peak_dbfs===null)return publish(transcriptionEvidence(taskId,input,proof,range));
    const expected=request(taskId,input,proof);
    await checks.verified();
    const result=audioTranscriptionResultSchema.parse(await lease.resolveTranscription(input.selection!).transcribe(expected.value,bounded));
    if(Buffer.byteLength(result.transcript,"utf8")>input.limits.max_text_bytes)throw Error("analysis_text_limit");
    const state=await options.entry().sessions.get(admission.task_session_id),call=state?.operations.find(op=>op.id===admission.operation_id)?.provider_calls?.find(call=>call.request_digest===hash(expected.value)&&call.provider_task_id===taskId);
    if(call?.status!=="succeeded"||!call.result_ref)throw Error("analysis_provider_result_unproven");
    return publish(transcriptionEvidence(taskId,input,proof,range,{ref:call.result_ref,result}));
   });
  },
  async verify(taskId,input,output,signal){return verifyCreationAnalysis(options,await original(options,taskId,input),output,signal);},
 };
 return {definition:createAssetAnalysisDefinition(),services:{analysis},lease,snapshot:lease.snapshot};
 }};
}
export type UtilityAssetAnalysisTaskServiceFactory=ReturnType<typeof createUtilityAssetAnalysisTaskServiceFactory>;
