import {taskOwnershipScope} from "@onepix/domain";
import {verifyAutomaticBatchOwner} from "./automatic-batch-owner.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import {createHash} from "node:crypto";
import {lstat,realpath} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import {checkCreationCommitAdmission,canonicalCreationValue,compileStylePrompt,finalProductionTimingContext,finalProductionTimingSchema,deriveFinalProductionClock,pipelineRunCompositionIdentitySchema,productionPlanSchema,productionPhaseResultSchema,type FinalProductionTimingV1,type JsonObject} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {pipelineCheckpointSchema,resourceRefSchema,artifactRecordSchema,type PipelineCheckpointV1} from "@onepix/domain";
import {speechRequestSchema,videoGenerationRequestSchema,imageGenerationRequestSchema,selectImageGenerationSize} from "@onepix/model-ports";
import {standardContextSchema} from "@onepix/pipelines";
import {standardAuthoredWork} from "@onepix/pipelines/composition-sources";
import {compositionSourceEvidenceSchema} from "@onepix/media";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import {readCreationProducedProviderResult} from "../task-session/creation-provider-accounting.js";
import {compositionDigest as hash,verifiedCompositionBytes,assertInventoryArtifactIdentity} from "../media/creation-composition-authority.js";
import {readSealedProductionPlan} from "./production-plan-owner.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
function fail():never{throw Error("final_timing_original_evidence_denied");}
const {receipt_ref:_receiptField,...timingFields}=finalProductionTimingSchema.shape;
const receiptSchema=z.object({schema_version:z.literal(1),kind:z.literal("standard-final-timing"),timing:z.object(timingFields).strict(),produced_checkpoint:pipelineCheckpointSchema,admission_digest:z.string(),run_digest:z.string(),workspace_digest:z.string(),calls_digest:z.string(),sources:z.array(z.object({artifact:z.json(),record:artifactRecordSchema,evidence:compositionSourceEvidenceSchema,provider_proof:z.json()}).strict())}).strict();
type HistoricalTiming = { readonly timing: FinalProductionTimingV1; readonly sources: z.infer<typeof receiptSchema>["sources"] };
const retainedImageProofSchema = z.object({kind:z.literal("provider-result"),request:imageGenerationRequestSchema});
type SourceFacts=z.infer<typeof compositionSourceEvidenceSchema>[];
interface NativeFactsCache {runtime:DesktopPipelineRunCompositionPortOptions["runtime"];bytes:number;entries:Map<string,{facts:SourceFacts;bytes:number}>;}
// Private native measurements only. No authorization, caller receipt or pending/failed measurement enters this cache.
const nativeFacts=new WeakMap<DesktopPipelineRunCompositionPortOptions,NativeFactsCache>();
const maxFactEntries=8,maxFactBytes=4*1024*1024;
const copyFacts=(facts:SourceFacts)=>facts.map(value=>compositionSourceEvidenceSchema.parse(value));
function retainFacts(options:DesktopPipelineRunCompositionPortOptions,key:string,facts:SourceFacts){
 const detached=copyFacts(facts),bytes=Buffer.byteLength(JSON.stringify(detached));if(bytes>maxFactBytes)return;
 let cache=nativeFacts.get(options);if(!cache||cache.runtime!==options.runtime){cache={runtime:options.runtime,bytes:0,entries:new Map()};nativeFacts.set(options,cache);}
 const old=cache.entries.get(key);if(old){cache.bytes-=old.bytes;cache.entries.delete(key);}cache.entries.set(key,{facts:detached,bytes});cache.bytes+=bytes;
 while(cache.entries.size>maxFactEntries||cache.bytes>maxFactBytes){const first=cache.entries.keys().next().value!;cache.bytes-=cache.entries.get(first)!.bytes;cache.entries.delete(first);}
}
async function verifiedFactsScope<T>(options:DesktopPipelineRunCompositionPortOptions,operation:()=>Promise<T>):Promise<T>{try{return await operation();}catch(error){nativeFacts.delete(options);throw error;}}
const providerResultSchema=z.object({schema_version:z.literal(1),kind:z.literal("creation-provider-result"),call_id:z.string(),request_digest:z.string(),provider_task_id:z.string(),provider_snapshot_digest:z.string(),output:z.json()}).strict();
async function native(options:DesktopPipelineRunCompositionPortOptions,signal:AbortSignal){signal.throwIfAborted();const admission=options.nativeAdmission?.();if(!admission)fail();await checkCreationCommitAdmission(admission);signal.throwIfAborted();}
async function json(options:DesktopPipelineRunCompositionPortOptions,ref:ReturnType<typeof resourceRefSchema.parse>,signal:AbortSignal){
 const resolved=await options.resources.resolve(ref,signal);signal.throwIfAborted();
 if(!same(resolved.reference,ref)||resolved.mediaType!=="application/json"||resolved.size!==resolved.bytes.byteLength||createHash("sha256").update(resolved.bytes).digest("hex")!==ref.digest)fail();
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resolved.bytes)) as unknown;
}
/** Independent read of the retained, complete original producer stage. Never dispatches a provider. */
async function readHistoricalSeal(options:DesktopPipelineRunCompositionPortOptions,taskId:string,checkpoint:PipelineCheckpointV1,timing:FinalProductionTimingV1,signal:AbortSignal){
 signal.throwIfAborted();const run=await options.tasks.loadRun(taskId);if(!run||run.status!=="completed"||run.origin?.kind!=="creation")fail();const origin=run.origin;
 const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),store=new FilePipelineRunCompositionStore(options.root),owner=await store.get(`pipeline_${hash(identity)}_storyboard`),final=await store.get(`pipeline_${hash(identity)}`),state=await options.sessions?.get(run.origin.task_session_id);
 const plan=productionPlanSchema.parse(checkpoint.context.production_plan),prepared=productionPhaseResultSchema.parse(checkpoint.context.production_preparation);
 if(!state||state.operations.find(row=>row.id===origin.operation_id)?.status!=="succeeded"||!owner||owner.phase.kind!=="storyboard"||!same(owner.run,identity)||!final||final.phase.kind!=="final"||!same(final.run,identity)||!same(final.checkpoint.context.final_timing,timing)||final.document_digest!==timing.document_digest||final.document_digest!==hash(final.document)||final.checkpoint_digest!==hash(final.checkpoint)||!same(final.checkpoint.context,{...checkpoint.context,final_timing:timing})||!same(final.request,checkpoint.original_request)||final.request_digest!==checkpoint.request_sha256||!same(owner.request,checkpoint.original_request)||owner.request_digest!==checkpoint.request_sha256||plan.phase_id!==owner.phase.phase_id||prepared.phase_id!==owner.phase.phase_id||prepared.status!=="ready"||prepared.owner_id!==owner.id||!same(prepared.draft,owner.document)||plan.prepared_document_digest!==owner.document_digest||plan.request_digest!==owner.request_digest||!same(plan.effective.context,owner.checkpoint.context)||!same(plan.work,{id:plan.document.id,revision:plan.document.revision,digest:hash(plan.document)}))fail();
 const retained=await options.sessions!.getDocument(run.origin.task_session_id,plan.work.revision);if(!same(retained,plan.document))fail();
 return {run,owner,plan,checkpoint,creation:{state}};
}
/** Independent read of the retained, complete original producer stage. Never dispatches a provider. */
async function readCompletedProduction(options:DesktopPipelineRunCompositionPortOptions,taskId:string,signal:AbortSignal,retained?:PipelineCheckpointV1,historical?:HistoricalTiming){return verifiedFactsScope(options,()=>readCompletedProductionBody(options,taskId,signal,retained,historical));}
async function readCompletedProductionBody(options:DesktopPipelineRunCompositionPortOptions,taskId:string,signal:AbortSignal,retained?:PipelineCheckpointV1,historical?:HistoricalTiming){
 await native(options,signal);
 const sealed=historical?await readHistoricalSeal(options,taskId,retained??fail(),historical.timing,signal):await readSealedProductionPlan(options,taskId,signal),{run,plan}=sealed;
 const original=run.origin?.kind==="creation"?await options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal,Boolean(historical)):undefined;
 const state=sealed.creation?.state,admission=original&&original.parent,operation=state?.operations.find(value=>value.id===admission?.operation_id);
 if(!admission||!state||!operation||!options.creationAuthority?.verifyProducerPhaseIntent||"kind" in admission.request||admission.source.kind==="approved_plan"||admission.batch_parent||
  admission.task_id!==taskId||admission.request.pipeline_id!=="standard"||admission.identity_digest!==hash(creationAdmissionIdentity(admission))||admission.input_digest!==hash(admission.request)||requireVideoCreationDocument(admission.document).shots.length||requireVideoCreationDocument(admission.document).timeline.clips.length||admission.document.artifacts.length||requireVideoCreationDocument(admission.document).audio_tracks.length||
  operation.cancel_requested_at||operation.provider_receipt!==taskId||!operation.dispatched_at||(!historical&&(!same(state.document,plan.document)||state.session.phase!=="working"||state.session.pending_review))||!same(plan.work,{id:plan.document.id,revision:plan.document.revision,digest:hash(plan.document)}))fail();
 if(admission.batch_budget_owner)await verifyAutomaticBatchOwner(options,admission,signal,Boolean(historical));
 if(!historical)await options.creationAuthority.verifyProducerPhaseIntent(admission,state,signal);
 const checkpoint=retained??await options.checkpoints.load(taskId);
 if(!checkpoint||checkpoint.task_id!==taskId||checkpoint.pipeline_id!=="standard"||checkpoint.completed_stage!=="produce_assets"||checkpoint.next_stage!=="post_production"||checkpoint.request_sha256!==admission.input_digest||!same(checkpoint.original_request,admission.request)||!same(checkpoint.context.production_plan,plan))fail();
 const context=standardContextSchema.parse(checkpoint.context);
 if(context.task_id!==taskId||context.input.authoring?.output||context.input.authoring?.shots?.some(shot=>shot.duration_frames!==undefined)||!context.production_preparation||!context.storyboard||!context.input.authoring?.narration||!["video","image"].includes(context.input.authoring.visual_kind)||!context.input.speech||context.input.speech.mode!=="direct"||"mode" in context.input.visual||plan.document.continuity||plan.source_overrides.length||!same(finalProductionTimingContext(checkpoint.context),checkpoint.context))fail();
 const calls=operation.provider_calls??[],all=state.operations.flatMap(row=>row.provider_calls??[]).filter(call=>call.provider_task_id===taskId);
 if(!calls.length||calls.length!==all.length||calls.some(call=>call.provider_task_id!==taskId||call.status!=="succeeded"||!call.result_ref||call.provider_snapshot_digest!==admission.provider_snapshot?.digest)||new Set(calls.map(call=>call.id)).size!==calls.length)fail();
 for(const call of calls){
  if(!call.result_ref||call.result_ref.task_id!==taskId)fail();
  const proof=providerResultSchema.parse(await json(options,call.result_ref,signal));
  if(proof.call_id!==call.id||proof.request_digest!==call.request_digest||proof.provider_task_id!==taskId||proof.provider_snapshot_digest!==call.provider_snapshot_digest)fail();
 }
 const workspace=await options.workspaces.load(taskId),path=join(await realpath(options.tasksRoot),taskId),[resolved,stat]=await Promise.all([realpath(path),lstat(path)]);
 // Historical seals require the exact retained metadata, provider results and
 // media bytes; only fresh effects also require the current runtime directory fence.
 if(!workspace||!stat.isDirectory()||stat.isSymbolicLink()||resolved!==path||workspace.task_id!==taskId||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||!same(workspace,sealed.owner.workspace)||!historical&&hash({path:resolved,dev:stat.dev,ino:stat.ino})!==sealed.owner.workspace_root_digest)fail();
 const inventory=context.inventory;assertInventoryArtifactIdentity(inventory,taskId,"final_timing_inventory_identity");
 if(inventory.length!==plan.effective.shots.length*2||context.storyboard.frames.length!==plan.effective.shots.length)fail();
 const records=await options.artifacts.list(taskId),sources=[] as {artifact:typeof inventory[number]["artifact"];record:typeof records[number];provider_proof:Awaited<ReturnType<typeof readCreationProducedProviderResult>>;verified_bytes:{sha256:string;size:number}}[];
 const visualCapability=context.input.authoring.visual_kind;
 if(visualCapability!=="image"&&visualCapability!=="video")fail();
 const imageConfiguration=visualCapability==="image"&&!historical?await (options.retainedImageConfiguration??fail())(taskId,context.input.visual,admission.provider_snapshot!,signal):undefined;
 for(const [index,shot]of plan.effective.shots.entries())for(const capability of ["speech",visualCapability] as const){
  const rows=inventory.filter(row=>row.frame_index===index&&row.operation===(capability==="speech"?"speech":"visual")),item=rows[0];
  if(rows.length!==1||!item||item.artifact.kind!==(capability==="speech"?"audio":visualCapability))fail();
  const matches=records.filter(record=>record.task_id===taskId&&record.kind===item.artifact.kind&&record.path===item.path&&record.sha256===item.artifact.digest&&record.size===item.size_bytes);
  if(matches.length!==1)fail();const record=matches[0]!,bytes=await verifiedCompositionBytes(options.artifacts,item.artifact,record,signal);
  const speech=context.input.speech!,selection=context.input.visual;if("mode" in selection||speech.mode!=="direct")fail();const correlation_id=`correlation_${index.toString(36).padStart(24,"0")}${capability==="speech"?"sp":capability==="image"?"im":"vi"}`;
  // The sealed image request retains its original size policy. Rebuild the request
  // and verify its digest against the original call and result before trusting it.
  const imageConstraints = historical && capability === "image"
    ? retainedImageProofSchema.parse(historical.sources[index * 2 + 1]?.provider_proof).request.dimension_constraints
    : imageConfiguration;
  const authoredShot = context.input.authoring.shots?.[index];
  const videoSize = authoredShot?.video_size ?? {width:plan.effective.output.width,height:plan.effective.output.height};
  const visualSelection = capability === "video" ? authoredShot?.selection ?? selection : selection;
  const request=capability==="speech"?{...speechRequestSchema.parse({task_id:taskId,correlation_id,budget:{max_duration_seconds:3600,max_text_characters:20000},format:"wav",speed:speech.speed,text:context.storyboard.frames[index]!.narration,voice:speech.voice_id,...(speech.reference_audio?{reference_audio:speech.reference_audio}:{})}),selection:speech.selection}:(capability==="image"?imageGenerationRequestSchema:videoGenerationRequestSchema).parse({task_id:taskId,correlation_id,...(capability==="image"?selectImageGenerationSize({width:plan.effective.output.width,height:plan.effective.output.height},imageConstraints,authoredShot?.image_size):videoSize),inputs:[],parameters:{},prompt:compileStylePrompt(shot.visual_prompt!,context.resolved_style_plan,shot.id),selection:{profile_id:visualSelection.profile_id,provider_id:visualSelection.provider_id,model_id:visualSelection.model_id}});
  const relevant=all.filter(call=>call.capability===capability&&call.id===`provider_${hash({task_id:taskId,capability,correlation_id}).slice(0,48)}`);if(relevant.length!==1)fail();
  const provider_proof=await readCreationProducedProviderResult({parent:admission,state,request,capability,artifact:item.artifact,resources:options.resources},signal);await json(options,provider_proof.result_ref,signal);
  sources.push({artifact:item.artifact,record,provider_proof,verified_bytes:{sha256:createHash("sha256").update(bytes).digest("hex"),size:bytes.byteLength}});
 }
 await native(options,signal);
 if(!same(state,await options.sessions!.get(admission.task_session_id))||!same(run,await options.tasks.loadRun(taskId)))fail();
 return {sealed,run,state,operation,admission,checkpoint,context,sources,workspace_digest:hash({workspace,root:sealed.owner.workspace_root_digest})};
}
export async function verifyCompletedProduction(options:DesktopPipelineRunCompositionPortOptions,taskId:string,signal:AbortSignal,retained?:PipelineCheckpointV1){const value=await readCompletedProduction(options,taskId,signal,retained);return {task_id:taskId,admission_digest:hash(value.admission),state_revision:value.state.revision,checkpoint_digest:hash(value.checkpoint),context_digest:hash(value.context),provider_calls_digest:hash(value.operation.provider_calls),work_digest:hash(value.state.document)};}
async function measured(options:DesktopPipelineRunCompositionPortOptions,read:Awaited<ReturnType<typeof readCompletedProduction>>,signal:AbortSignal){
 const run=pipelineRunCompositionIdentitySchema.parse({task_id:read.run.task_id,created_at:read.run.created_at,pipeline_id:read.run.pipeline_id,pipeline_version:read.run.pipeline_version,provider_invocation_scope:read.run.provider_invocation_scope,origin:read.run.origin}),key=hash({schema_version:1,owner:{run,admission_digest:hash(read.admission),workspace_digest:read.workspace_digest},runtime:options.runtime,sources:read.sources.map(({artifact,record,verified_bytes})=>({artifact,record,verified_bytes}))}),cache=nativeFacts.get(options),cached=cache?.runtime===options.runtime?cache.entries.get(key):undefined;
 const evidence:SourceFacts=cached?copyFacts(cached.facts):[];
 if(!cached)for(const source of read.sources){
   const executor=new FfmpegMediaExecutor({artifactStore:options.artifacts,runtime:options.runtime,utilityRoot:options.utilityRoot,inputBytes:{resolve:async ref=>same(ref,source.artifact)?verifiedCompositionBytes(options.artifacts,source.artifact,source.record,signal):undefined}});
   const result=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:source.artifact},{taskId:read.run.task_id,correlationId:`correlation_${hash([source.artifact,"final-timing"]).slice(0,26)}`,signal});
   signal.throwIfAborted();if(result.kind!=="composition-source")fail();evidence.push(compositionSourceEvidenceSchema.parse(result.evidence));
 }
 const facts=read.sources.map(({artifact,record,provider_proof},index)=>({artifact,record,provider_proof,evidence:evidence[index]!}));
 const sources=read.sealed.plan.effective.shots.map((shot,index)=>{
  const speech=facts[index*2]!,visual=facts[index*2+1]!;
  if(speech.evidence.kind!=="audio"||visual.evidence.kind!==visual.artifact.kind||!(visual.evidence.kind==="image"||visual.evidence.kind==="video"))fail();
  if(visual.evidence.kind==="image")return {shot_id:shot.id,speech:{artifact:speech.artifact as FinalProductionTimingV1["sources"][number]["visual"]["artifact"],...speech.evidence.audio},visual:{artifact:visual.artifact as FinalProductionTimingV1["sources"][number]["visual"]["artifact"]}};
  const frames=visual.evidence.frames,first=frames[0],last=frames.at(-1);if(!first||!last)fail();
  return {shot_id:shot.id,speech:{artifact:speech.artifact as FinalProductionTimingV1["sources"][number]["visual"]["artifact"],...speech.evidence.audio},visual:{artifact:visual.artifact as FinalProductionTimingV1["sources"][number]["visual"]["artifact"],timing:{schema_version:1 as const,stream_index:0,duration_ticks:String(BigInt(last.pts)+BigInt(last.duration)-BigInt(first.pts)),time_base:visual.evidence.time_base}}};
 });
 // Strip inspection-only channels: the public timing proof binds exact sample count and rate.
 const publicSources=sources.map(source=>({...source,speech:{artifact:source.speech.artifact,samples:source.speech.samples,sample_rate:48000 as const}}));
 deriveFinalProductionClock({task_id:read.run.task_id,authoring:read.context.input.authoring,prepared:read.context.production_preparation!.draft,plan:read.sealed.plan,sources:publicSources});
 await native(options,signal);if(!cached)retainFacts(options,key,evidence);
 return {facts,sources:publicSources};
}
/** Local exact measurements become a task-owned, immutable overlay; the sealed plan is unchanged. */
export async function resolveFinalProductionTiming(options:DesktopPipelineRunCompositionPortOptions,request:{task_id:string;pipeline_id:"standard";context:JsonObject},signal:AbortSignal){return verifiedFactsScope(options,()=>resolveFinalProductionTimingBody(options,request,signal));}
async function resolveFinalProductionTimingBody(options:DesktopPipelineRunCompositionPortOptions,request:{task_id:string;pipeline_id:"standard";context:JsonObject},signal:AbortSignal){
 const context=standardContextSchema.parse(request.context);
 if(!context.input.authoring?.narration||!["video","image"].includes(context.input.authoring.visual_kind)||context.input.speech?.mode!=="direct"||"mode" in context.input.visual||context.input.visual.workflow_id||context.production_plan?.document.continuity||context.input.authoring.output||context.input.authoring.shots?.some(shot=>shot.duration_frames!==undefined)||!context.production_plan||!context.production_preparation)return undefined;
 // A still that already covers its narration needs no clock change or new proof.
 // Existing composition continues to verify its original bytes and sealed clock.
 if(context.input.authoring.visual_kind==="image"&&context.production_plan.effective.shots.every((shot,index)=>{
  const rows=context.inventory.filter(item=>item.frame_index===index&&item.operation==="speech"),duration=rows[0]?.probe?.format.duration,fps=context.production_plan!.effective.output.fps;
  return rows.length===1&&duration!==undefined&&duration>0&&Math.ceil(duration*fps.numerator/fps.denominator)<=shot.duration_frames;
 }))return undefined;
 const run=await options.tasks.loadRun(request.task_id);if(!run?.origin||run.origin.kind!=="creation")return undefined;
 const parent=await options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal);
 if(!parent||parent.parent.identity_digest!==hash(creationAdmissionIdentity(parent.parent)))fail();
 if(parent.parent.source.kind==="approved_plan"||requireVideoCreationDocument(parent.parent.document).shots.length||requireVideoCreationDocument(parent.parent.document).timeline.clips.length||parent.parent.document.artifacts.length||requireVideoCreationDocument(parent.parent.document).audio_tracks.length)return undefined;
 const plan=context.production_plan,prepared=context.production_preparation.draft;
 const clock=(document:typeof prepared)=>({output:document.brief.output,shots:document.shots.map(shot=>[shot.id,shot.duration_frames]),clips:document.timeline.clips.map(clip=>[clip.id,clip.shot_id,clip.start_frame,clip.duration_frames,clip.source_in_frame]),transitions:document.timeline.transitions??[]});
 if(plan.document.audio_tracks.length||plan.effective.shots.some(shot=>shot.source_audio)||plan.document.shots.some(shot=>Object.values(shot.locked).some(Boolean)||shot.caption_timing)||plan.document.timeline.transitions?.length||!same(clock(plan.document),clock(prepared))||!same(plan.effective.output,prepared.brief.output)||plan.effective.shots.some((shot,index)=>shot.id!==prepared.shots[index]?.id||shot.duration_frames!==prepared.shots[index]?.duration_frames))return undefined;
 const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),owner=await new FilePipelineRunCompositionStore(options.root).get(`pipeline_${hash(identity)}`);
 const existing=context.final_timing??owner?.checkpoint.context.final_timing;
 if(existing){const timing=finalProductionTimingSchema.parse(existing);await verifyFinalProductionTiming(options,timing,request.context,signal);return timing;}
 const read=await readCompletedProduction(options,request.task_id,signal);
 if(!same(read.checkpoint.context,request.context))fail();const measurement=await measured(options,read,signal);
 const placeholder=resourceRefSchema.parse({schema_version:1,task_id:request.task_id,id:`res_${"0".repeat(26)}`,digest:"0".repeat(64)});
 const seed=finalProductionTimingSchema.parse({schema_version:1,policy_version:"standard-final-timing-v1",task_id:request.task_id,pipeline_id:"standard",from_plan_digest:hash(read.sealed.plan),produced_checkpoint_digest:hash(read.checkpoint),context_digest:hash(read.context),from_work:read.sealed.plan.work,document_digest:"0".repeat(64),sources:measurement.sources,receipt_ref:placeholder});
 const document=standardAuthoredWork(standardContextSchema.parse({...read.context,final_timing:seed}));
 const {receipt_ref:_ref,...timing}={...seed,document_digest:hash(document)};
 const body=receiptSchema.parse({schema_version:1,kind:"standard-final-timing",timing,produced_checkpoint:read.checkpoint,admission_digest:hash(read.admission),run_digest:hash(identity),workspace_digest:read.workspace_digest,calls_digest:hash(read.operation.provider_calls),sources:measurement.facts});
 await native(options,signal);const current=await readCompletedProduction(options,request.task_id,signal);if(!same(current.checkpoint,read.checkpoint)||!same(current.state,read.state))fail();
 const receipt_ref=await options.resources.putJson(request.task_id,body,signal);
 return finalProductionTimingSchema.parse({...timing,receipt_ref});
}
/** Verify both the retained original checkpoint and the exact allowed context overlay. */
export async function verifyFinalProductionTiming(options:DesktopPipelineRunCompositionPortOptions,timing:FinalProductionTimingV1,context:JsonObject,signal:AbortSignal,historical=false){return verifiedFactsScope(options,()=>verifyFinalProductionTimingBody(options,timing,context,signal,historical));}
async function verifyFinalProductionTimingBody(options:DesktopPipelineRunCompositionPortOptions,timing:FinalProductionTimingV1,context:JsonObject,signal:AbortSignal,historical=false){
 const body=receiptSchema.parse(await json(options,timing.receipt_ref,signal)),{receipt_ref:_ref,...publicBody}=timing;
 if(!same(body.timing,publicBody)||timing.task_id!==context.task_id||!same(finalProductionTimingContext(context),body.produced_checkpoint.context)||timing.produced_checkpoint_digest!==hash(body.produced_checkpoint)||timing.context_digest!==hash(body.produced_checkpoint.context))fail();
 const read=await readCompletedProduction(options,timing.task_id,signal,body.produced_checkpoint,historical?{timing,sources:body.sources}:undefined),measurement=await measured(options,read,signal),identity=pipelineRunCompositionIdentitySchema.parse({task_id:read.run.task_id,created_at:read.run.created_at,pipeline_id:read.run.pipeline_id,pipeline_version:read.run.pipeline_version,provider_invocation_scope:read.run.provider_invocation_scope,origin:read.run.origin});
 if(!same(measurement.sources,timing.sources)||!same(measurement.facts,body.sources)||body.admission_digest!==hash(read.admission)||body.run_digest!==hash(identity)||body.workspace_digest!==read.workspace_digest||body.calls_digest!==hash(read.operation.provider_calls)||timing.from_plan_digest!==hash(read.sealed.plan)||!same(timing.from_work,read.sealed.plan.work))fail();
 const overlay=standardContextSchema.parse({...read.context,final_timing:timing}),document=standardAuthoredWork(overlay);if(timing.document_digest!==hash(document))fail();
 return {checkpoint:pipelineCheckpointSchema.parse({...read.checkpoint,context:overlay}),produced_checkpoint:read.checkpoint,document};
}
