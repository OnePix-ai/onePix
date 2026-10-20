import {comparisonPreviewsSchema,prepareAnalysisComparisons,verifyAnalysisComparisons} from "./creation-analysis-comparisons.js";
import {createHash} from "node:crypto";
import {z} from "zod";
import {canonicalCreationValue,creationAssetAnalysisEvidenceSchema,creationMaterializationProofSchema,type CreationAssetAnalysisInput,type CreationMaterializationProof,type CreationAssetAnalysisEvidence} from "@onepix/application";
import {resourceRefSchema,taskIdSchema,type ResourceRef} from "@onepix/domain";
import {sampledFramesSchema,sceneCutCandidatesSchema} from "@onepix/media";
import {visionAnalysisRequestSchema,visionAnalysisResultSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import type {TaskResourceStore} from "@onepix/persistence";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {StandardMediaService} from "../standard/media-service.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const nativeSchema=z.object({schema_version:z.literal(2),comparison_previews:comparisonPreviewsSchema,task_id:taskIdSchema,input_digest:z.string(),source:creationMaterializationProofSchema,samples:sampledFramesSchema,cuts:sceneCutCandidatesSchema,resources:z.array(resourceRefSchema).min(1).max(12)}).strict();
interface Options {entry:()=>DesktopCreationEntry;resources:TaskResourceStore;media?:Pick<StandardMediaService,"sampleFrames"|"detectSceneCuts"|"imagePreview">;}
function visualRequest(taskId:string,input:CreationAssetAnalysisInput,native:z.infer<typeof nativeSchema>,index:number){
 if(!input.selection)throw Error("analysis_provider_unavailable");const frame=native.samples.frames[index]!;
 return visionAnalysisRequestSchema.parse({task_id:taskId,correlation_id:`correlation_${hash({taskId,input,index,frame}).slice(0,26)}`,selection:input.selection,inputs:[{kind:"image",resource:native.resources[index]},...native.source.comparisons.map(row=>({kind:"image" as const,resource:row.proof.target}))],prompt:`Describe this sampled frame at native PTS ${frame.pts} with time base ${native.samples.time_base.numerator}/${native.samples.time_base.denominator}. Do not infer unseen intervals. ${input.question}\nInputs: primary image at slot 1; ${native.source.comparisons.map((row,i)=>`slot ${i+2} ${row.role}:${row.purpose}`).join("; ")}. Compare only the named evidence; keep uncertainty. Coordinates refer only to the primary image. `,max_output_tokens:input.limits.max_output_tokens,response_format:"text",temperature:0});
}
async function derive(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,nativeRef:ResourceRef,native:z.infer<typeof nativeSchema>,signal:AbortSignal){
 const {samples,cuts,source}=native;
 await verifyAnalysisComparisons({resources:options.resources,artifacts:options.entry().dependencies.artifacts},source,native.comparison_previews,signal);
 if(native.task_id!==admission.task_id||native.input_digest!==hash(input)||!same(source.source,input.source)||!same(source.comparisons.map(row=>({role:row.role,purpose:row.purpose,source:row.proof.source})),input.comparisons)||samples.source_digest!==source.target.digest||cuts.source_digest!==source.target.digest||!same(samples.time_base,cuts.time_base)||samples.start_pts!==cuts.start_pts||samples.end_pts!==cuts.end_pts||samples.decoded_frames!==cuts.decoded_frames||samples.frames.length!==native.resources.length)throw Error("analysis_native_proof_mismatch");
 const state=await options.entry().sessions.get(admission.task_session_id),operation=state?.operations.find(value=>value.id===admission.operation_id),observations:Array<{index:number;text:string;ref:ResourceRef}>=[];
 for(const [index,frame] of samples.frames.entries()){
  const resource=native.resources[index]!,bytes=await options.resources.resolve(resource,signal),artifact=await options.entry().dependencies.artifacts.get(admission.task_id,frame.path),record=(await options.entry().dependencies.artifacts.list(admission.task_id)).find(value=>value.path===frame.path);
  if(resource.task_id!==admission.task_id||resource.digest!==frame.artifact.digest||frame.artifact.task_id!==admission.task_id||bytes.mediaType!=="image/png"||!record||record.sha256!==resource.digest||record.size!==bytes.size||!artifact||!Buffer.from(artifact).equals(Buffer.from(bytes.bytes)))throw Error("analysis_frame_bytes_mismatch");
  const request=visualRequest(admission.task_id,input,native,index),call=operation?.provider_calls?.find(value=>value.request_digest===hash(request)&&value.provider_task_id===admission.task_id&&value.capability==="vision");
  if(!call||call.status!=="succeeded"||!call.result_ref)throw Error("analysis_frame_result_unproven");
  const proof=JSON.parse(new TextDecoder().decode((await options.resources.resolve(call.result_ref,signal)).bytes));
  if(proof.call_id!==call.id||proof.request_digest!==call.request_digest||proof.provider_task_id!==admission.task_id)throw Error("analysis_frame_result_mismatch");
  const result=visionAnalysisResultSchema.parse(proof.output);if(typeof result.response!=="string")throw Error("analysis_frame_result_invalid");observations.push({index,text:result.response,ref:call.result_ref});
 }
 const text=observations.map(value=>`[Sample ${value.index+1}; native PTS ${samples.frames[value.index]!.pts}] ${value.text}`).join("\n");if(Buffer.byteLength(text)>input.limits.max_text_bytes)throw Error("analysis_text_limit");
 const boundaries=[samples.start_pts,...cuts.candidates.map(value=>value.pts).filter(value=>BigInt(value)>BigInt(samples.start_pts)&&BigInt(value)<BigInt(samples.end_pts)),samples.end_pts];
 const scenes=boundaries.slice(0,-1).map((start_pts,index)=>{const end_pts=boundaries[index+1]!,sample_indices=samples.frames.flatMap((frame,i)=>BigInt(frame.pts)>=BigInt(start_pts)&&BigInt(frame.pts)<BigInt(end_pts)?[i]:[]);return {start_pts,end_pts,sample_indices,description:sample_indices.map(i=>observations[i]!.text).join("\n").slice(0,1024),basis:sample_indices.length?"sampled-visual-evidence" as const:"unobserved" as const,confidence:"unknown" as const};});
 return creationAssetAnalysisEvidenceSchema.parse({schema_version:2,task_id:admission.task_id,input_digest:hash(input),source,mode:"video",text,description:text.slice(0,16384),basis:"model-derived",confidence:"unknown",provider_result_refs:observations.map(value=>value.ref),coverage:{kind:"sampled-video",sample_count:samples.frames.length,complete:false},video:{native_ref:nativeRef,source_digest:samples.source_digest,time_base:samples.time_base,start_pts:samples.start_pts,end_pts:samples.end_pts,decoded_frames:samples.decoded_frames,frames:samples.frames.map((frame,index)=>({pts:frame.pts,duration_ticks:frame.duration_ticks,frame_index:frame.frame_index,resource:native.resources[index],width:frame.width,height:frame.height})),cuts:{threshold:cuts.threshold,capped:cuts.capped,coverage:cuts.coverage,candidates:cuts.candidates},scenes},diagnostics:["Descriptions cover sampled frames only; cut candidates are not exact semantic scene boundaries."],adapter:{id:"ffmpeg-sampled-vision",version:"1.0.0"}});
}
export async function analyzeCreationVideo(options:Options,lease:ProviderRegistryLease,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,source:CreationMaterializationProof,admit:()=>Promise<void>,signal:AbortSignal){
 if(!options.media||!source.media_type.startsWith("video/")||!input.selection)throw Error("analysis_video_adapter_unavailable");
 const comparison_previews=await prepareAnalysisComparisons({resources:options.resources,artifacts:options.entry().dependencies.artifacts,media:options.media},admission.task_id,input,source,admit,signal);
 await admit();const cuts=await options.media.detectSceneCuts({kind:"detectSceneCuts",operation:"detect_native_cut_candidates",video:source.target,threshold:0.3,max_candidates:12},signal,admit);
 const durationMs=Number(BigInt(cuts.end_pts)-BigInt(cuts.start_pts))*cuts.time_base.numerator*1000/cuts.time_base.denominator,count=Math.min(input.limits.max_frames,input.limits.max_provider_calls,cuts.decoded_frames);
 const timestamps_ms=Array.from({length:count},(_,index)=>Math.floor(durationMs*index/count)),outputs=timestamps_ms.map((_,index)=>({schema_version:1 as const,task_id:admission.task_id,id:`art_${hash({input,index}).slice(0,26)}`,kind:"image" as const}));
 const samples=await options.media.sampleFrames({kind:"sampleFrames",operation:"sample_native_frames",video:source.target,timestamps_ms,outputs},signal,admit),resources:ResourceRef[]=[];
 for(const frame of samples.frames){await admit();const bytes=await options.entry().dependencies.artifacts.get(admission.task_id,frame.path);if(!bytes||createHash("sha256").update(bytes).digest("hex")!==frame.artifact.digest)throw Error("analysis_frame_bytes_mismatch");resources.push(await options.resources.putDerivedMedia(admission.task_id,{bytes,mediaType:"image/png",displayName:`frame-${frame.frame_index}.png`},admit,signal));}
 const native=nativeSchema.parse({schema_version:2,comparison_previews,task_id:admission.task_id,input_digest:hash(input),source,samples,cuts,resources}),nativeRef=await options.resources.putJson(admission.task_id,native,signal,admit);
 for(let index=0;index<samples.frames.length;index++){await admit();await lease.resolveVision(input.selection).analyze(visualRequest(admission.task_id,input,native,index),signal);}
 return derive(options,admission,input,nativeRef,native,signal);
}
export async function verifyCreationVideoEvidence(options:Options,admission:CreationAdmissionV2,input:CreationAssetAnalysisInput,evidence:CreationAssetAnalysisEvidence,signal:AbortSignal){
 const ref=evidence.video?.native_ref;if(!ref||ref.task_id!==admission.task_id)throw Error("analysis_native_proof_missing");const native=nativeSchema.parse(JSON.parse(new TextDecoder().decode((await options.resources.resolve(ref,signal)).bytes)));
 if(!same(await derive(options,admission,input,ref,native,signal),evidence))throw Error("analysis_native_evidence_changed");return evidence;
}
