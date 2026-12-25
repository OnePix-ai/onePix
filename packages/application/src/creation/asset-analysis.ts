import { nativeFileIdentitySchema } from "@onepix/domain";
import {z} from "zod";
import {artifactRecordSchema,artifactRefSchema,resourceRefSchema,sha256Schema,taskIdSchema,taskSessionIdSchema,creationAnalysisLimitsSchema,creationAnalysisModeSchema,resourceScopeSchema,relativeArtifactPathSchema,assetVersionRefSchema} from "@onepix/domain";
import {creationSourceAdoptionOriginSchema} from "./source-adoption.js";
import {creationFileReferenceOriginSchema} from "./file-reference.js";
import {capabilitySelectionSchema} from "../capability.js";
import {sampledVideoComparisonSchema,sampledVideoContinuitySchema,sampledVideoTransitionSchema} from "./sampled-video-continuity.js";
import {compositionPlanningLimits} from "./composition-capacity.js";
const comparisonRole=z.enum(["reference","candidate"]),comparisonPurpose=z.enum(["identity","appearance","geometry","scene","performance","lip-sync","other"]);
const frameRange=z.object({start_frame:z.number().int().safe().nonnegative(),end_frame:z.number().int().safe().positive()}).strict().refine(value=>value.start_frame<value.end_frame,"analysis_video_frame_range_empty");
const videoScopeFields={
 transition_frames:z.array(z.number().int().safe().positive()).min(1).max(6).refine(values=>values.every((value,i)=>i===0||value>values[i-1]!),"analysis_transition_frames_not_ordered").optional(),
 video_frame_range:frameRange.optional(),
};
const audioRange=z.object({
 start_ms:z.number().int().nonnegative(),
 end_ms:z.number().int().positive().max(compositionPlanningLimits.maxDurationSeconds*1000),
}).strict().refine(({start_ms,end_ms})=>end_ms>start_ms&&end_ms-start_ms<=30000,"analysis_audio_range_invalid");
const audioSampleRange=z.object({
 start_sample:z.number().int().nonnegative(),end_sample:z.number().int().positive().max(compositionPlanningLimits.maxDurationSeconds*48000),sample_rate:z.literal(48000),
}).strict().refine(({start_sample,end_sample})=>end_sample>start_sample&&end_sample-start_sample<=30*48000,"analysis_audio_sample_range_invalid");
function validateAnalysisScope(value:{mode:string;transition_frames?:number[]|undefined;video_frame_range?:unknown;audio_range?:unknown},ctx:z.RefinementCtx){
 if((value.transition_frames||value.video_frame_range)&&value.mode!=="video"||value.transition_frames&&value.video_frame_range)ctx.addIssue({code:"custom",message:"analysis_video_scope_mode_unsupported"});
 if(value.audio_range&&value.mode!=="transcription")ctx.addIssue({code:"custom",message:"analysis_audio_range_mode_unsupported"});
}
const analysisCommandFields={schema_version:z.literal(2),...videoScopeFields,audio_range:audioRange.optional(),comparisons:z.array(z.object({role:comparisonRole,purpose:comparisonPurpose,artifact:artifactRefSchema}).strict()).max(3).optional(),question:z.string().max(4096).default("Describe the visible content and read any text.")};
type AnalysisArtifact = z.infer<typeof artifactRefSchema>;
function validateComparisons(
 mode:string, primary:AnalysisArtifact|undefined,
 comparisons:ReadonlyArray<{role:string;artifact:AnalysisArtifact|undefined}>,ctx:z.RefinementCtx,
) {
 const seen=new Set([primary?.digest]);
 for(const [index,{role,artifact}] of comparisons.entries()){
  if(artifact?.kind==="image"&&(mode==="vision"||mode==="video"))continue;
  if(artifact?.kind==="video"&&primary?.kind==="video"&&mode==="video"&&role==="candidate"&&!seen.has(artifact.digest)){
   seen.add(artifact.digest);
   continue;
  }
  ctx.addIssue({code:"custom",message:"Expected a reference image or a distinct video candidate for video analysis",path:["comparisons",index]});
 }
}
export const creationAssetAnalysisCommandSchema=z.union([
 z.object({...analysisCommandFields,artifact:artifactRefSchema,mode:creationAnalysisModeSchema.exclude(["document"])}).strict(),
 z.object({...analysisCommandFields,document:resourceRefSchema,import_operation_id:sha256Schema,mode:z.literal("document")}).strict(),
]).superRefine((value,ctx)=>{
 validateComparisons(value.mode,"artifact" in value?value.artifact:undefined,value.comparisons??[],ctx);
 validateAnalysisScope(value,ctx);
});
export const creationDocumentSourceSchema=z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,work_id:z.string().min(1).max(128),scope:resourceScopeSchema,task_id:taskIdSchema,original_owner_digest:sha256Schema,import_operation_id:sha256Schema,import_action_id:z.string().min(1).max(128),import_action_digest:sha256Schema,import_command_digest:sha256Schema,import_binding_digest:sha256Schema,root_id:z.string().min(1).max(128),root_identity:nativeFileIdentitySchema,root_revision:z.number().int().nonnegative(),relative_path:relativeArtifactPathSchema,resource:resourceRefSchema,byte_count:z.number().int().positive().max(20971520),media_type:z.enum(["application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document"])}).strict().refine(value=>value.task_id===value.resource.task_id,"document_source_task_mismatch");
export const creationCompositionAnalysisSourceSchema=z.object({kind:z.literal("composition-publication"),artifact:artifactRefSchema,proof:z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,scope:resourceScopeSchema,work:z.object({id:z.string().min(1).max(128),revision:z.number().int().nonnegative(),digest:sha256Schema,render_input_digest:sha256Schema}).strict(),publication:z.object({kind:z.enum(["pipeline-run","creation"]),owner_id:z.string().min(1).max(128),owner_digest:sha256Schema,parent_operation_id:z.string().min(1).max(128),admission_digest:sha256Schema,receipt:resourceRefSchema}).strict(),record:artifactRecordSchema}).strict()}).strict().refine(value=>value.artifact.kind==="video"&&value.artifact.task_id===value.proof.record.task_id&&value.artifact.task_id===value.proof.publication.receipt.task_id&&value.artifact.digest===value.proof.record.sha256&&value.proof.record.kind==="video"&&value.proof.record.size>0,"composition_analysis_output_mismatch");
export type CreationCompositionAnalysisSource=z.infer<typeof creationCompositionAnalysisSourceSchema>;
const productionSelection=z.object({kind:z.enum(["asset-view","asset-media","storyboard","clip"]),asset_id:z.string().min(1).max(128).optional(),view_id:z.string().min(1).max(128).optional(),shot_id:z.string().min(1).max(128).optional(),selected:resourceRefSchema,status:z.enum(["selected","candidate"]).default("selected")}).strict();
const productionSourceProof={schema_version:z.literal(2),task_session_id:taskSessionIdSchema,scope:resourceScopeSchema,work:z.object({id:z.string().min(1).max(128),revision:z.number().int().safe().nonnegative(),digest:sha256Schema}).strict(),selection:productionSelection,record:artifactRecordSchema,media_type:z.enum(["image/png","image/jpeg","image/webp","video/mp4","audio/wav","audio/mpeg"])};
export const creationGeneratedAnalysisSourceSchema=z.object({kind:z.literal("generated-publication"),artifact:artifactRefSchema,proof:z.object({...productionSourceProof,producer:z.object({operation_id:z.string().min(1).max(128),admission_digest:sha256Schema,receipt:resourceRefSchema,transformations:z.array(resourceRefSchema).max(16)}).strict()}).strict()}).strict().refine(value=>value.artifact.task_id===value.proof.record.task_id&&value.artifact.digest===value.proof.record.sha256&&value.artifact.kind===value.proof.record.kind&&value.proof.record.size>0&&value.proof.producer.receipt.task_id===value.artifact.task_id&&value.proof.producer.transformations.every(ref=>ref.task_id===value.artifact.task_id)&&value.proof.media_type.startsWith(`${value.artifact.kind}/`),"generated_analysis_record_mismatch");
export const creationAdoptedAssetAnalysisSourceSchema=z.object({kind:z.literal("asset-version-adoption"),artifact:artifactRefSchema,proof:z.object({...productionSourceProof,version:assetVersionRefSchema,adoption:resourceRefSchema}).strict()}).strict().refine(value=>value.artifact.task_id===value.proof.record.task_id&&value.artifact.digest===value.proof.record.sha256&&value.artifact.kind===value.proof.record.kind&&value.proof.record.size>0&&value.proof.adoption.task_id===value.artifact.task_id&&value.proof.media_type.startsWith(`${value.artifact.kind}/`),"adopted_analysis_record_mismatch");
export const creationProductionAnalysisSourceSchema=z.discriminatedUnion("kind",[creationGeneratedAnalysisSourceSchema,creationAdoptedAssetAnalysisSourceSchema]);
export type CreationProductionAnalysisSource=z.infer<typeof creationProductionAnalysisSourceSchema>;
export const creationMaterializationSourceSchema=z.discriminatedUnion("kind",[creationGeneratedAnalysisSourceSchema,creationAdoptedAssetAnalysisSourceSchema,creationCompositionAnalysisSourceSchema,z.object({kind:z.literal("workspace-adoption"),origin:creationSourceAdoptionOriginSchema,artifact:artifactRefSchema}).strict(),z.object({kind:z.literal("file-reference"),origin:creationFileReferenceOriginSchema,artifact:artifactRefSchema}).strict(),z.object({kind:z.literal("workspace-document"),proof:creationDocumentSourceSchema}).strict()]);
export const creationMaterializationBaseProofSchema=z.object({schema_version:z.literal(2),source:creationMaterializationSourceSchema,target:resourceRefSchema,task_session_id:taskSessionIdSchema,work_id:z.string().min(1).max(128),role:z.enum(["analysis-input","generation-input"]),byte_count:z.number().int().positive().max(20971520),media_type:z.string().min(1).max(128),source_audio_range:audioSampleRange.optional(),video_snapshot:z.literal(true).optional()}).strict().refine(value=>value.source_audio_range||value.video_snapshot
 ?value.role==="analysis-input"&&value.source.kind==="composition-publication"&&(value.source_audio_range?value.media_type==="audio/wav"&&!value.video_snapshot:value.media_type==="application/json")
 :(value.source.kind==="workspace-document"?value.source.proof.resource.digest:value.source.artifact.digest)===value.target.digest,"materialization_bytes_changed");
export const creationMaterializationProofSchema=creationMaterializationBaseProofSchema.safeExtend({comparisons:z.array(z.object({role:comparisonRole,purpose:comparisonPurpose,proof:creationMaterializationBaseProofSchema}).strict()).max(3).default([])}).superRefine((value,ctx)=>{if(value.comparisons.some(item=>item.proof.target.task_id!==value.target.task_id||item.proof.task_session_id!==value.task_session_id||item.proof.work_id!==value.work_id))ctx.addIssue({code:"custom",message:"analysis_comparison_owner_mismatch"});});
export const creationAssetAnalysisInputSchema=z.object({schema_version:z.literal(2),...videoScopeFields,audio_range:audioRange.optional(),source:creationMaterializationSourceSchema,comparisons:z.array(z.object({role:comparisonRole,purpose:comparisonPurpose,source:creationMaterializationSourceSchema}).strict()).max(3).default([]),mode:creationAnalysisModeSchema,question:z.string().max(4096),selection:capabilitySelectionSchema.optional(),authorization_digest:sha256Schema,limits:creationAnalysisLimitsSchema,deadline:z.iso.datetime()}).strict().superRefine((value,ctx)=>{
 const artifact=(source:typeof value.source)=>source.kind==="workspace-document"?undefined:source.artifact;
 validateComparisons(value.mode,artifact(value.source),value.comparisons.map(item=>({role:item.role,artifact:artifact(item.source)})),ctx);
 validateAnalysisScope(value,ctx);
 if((value.transition_frames||value.video_frame_range||value.audio_range)&&value.source.kind!=="composition-publication")ctx.addIssue({code:"custom",message:"analysis_scoped_source_unsupported"});
});
const candidateEvidence = sampledVideoComparisonSchema.extend({
 artifact:artifactRefSchema.refine(ref=>ref.kind==="video"),
 frames:z.array(z.object({
  frame_index:z.number().int().nonnegative(),requested_ms:z.number().int().nonnegative(),
  pts:z.string().max(32),duration_ticks:z.string().max(32),
 }).strict()).min(1).max(12),
 time_base:z.object({numerator:z.number().int().positive(),denominator:z.number().int().positive()}).strict(),
});
const captionSignal = z.object({
 start_sample:z.number().int().nonnegative(),end_sample:z.number().int().positive(),fully_covered:z.boolean(),
 digital_silence:z.boolean(),peak_dbfs:z.number().max(0).nullable(),rms_dbfs:z.number().max(0).nullable(),
}).strict();
export const creationAssetAnalysisEvidenceSchema=z.object({
 schema_version:z.literal(2),task_id:taskIdSchema,input_digest:sha256Schema,source:creationMaterializationProofSchema,mode:creationAnalysisModeSchema,
 provider_result_refs:z.array(resourceRefSchema).max(12),
 audio_range:z.object({
   source_digest:sha256Schema,work_revision:z.number().int().nonnegative(),range:audioSampleRange,
   transcript_timing:z.enum(["untimed","not-assessed"]),
   peak_dbfs:z.number().max(0).nullable(),rms_dbfs:z.number().max(0).nullable(),
   authored_captions:z.array(z.object({shot_id:z.string().min(1).max(128),start_frame:z.number().int().nonnegative(),end_frame:z.number().int().positive(),text:z.string().max(4096),signal:captionSignal.optional()}).strict()).max(32),
   caption_text_comparison:z.enum(["normalized-match","different","not-assessed"]).optional(),
   authored_caption_count:z.number().int().nonnegative(),
 }).strict().optional(),
 // Paragraph start/end identify UTF-16 offsets in the original extraction text; end is exclusive.
 document:z.object({extraction_ref:resourceRefSchema,source_digest:sha256Schema,page_count:z.number().int().nonnegative().max(100).nullable(),paragraphs:z.array(z.object({index:z.number().int().positive(),start:z.number().int().nonnegative(),end:z.number().int().nonnegative()}).strict()).max(2048),pages:z.array(z.object({page:z.number().int().positive().max(100),text_extracted:z.boolean(),visual:z.enum(["not-needed","observed","unobserved"]),raster:resourceRefSchema.optional()}).strict()).max(100)}).strict().optional(),
 image:z.object({native_ref:resourceRefSchema,width:z.number().int().positive(),height:z.number().int().positive(),orientation:z.number().int().min(1).max(8),thumbnail:resourceRefSchema,thumbnail_artifact:artifactRefSchema,thumbnail_width:z.number().int().positive().max(512),thumbnail_height:z.number().int().positive().max(512)}).strict().optional(),
 ocr:z.object({text:z.string().max(262144),regions:z.array(z.object({text:z.string().max(4096),bounds:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1),width:z.number().positive().max(1),height:z.number().positive().max(1)}).strict()}).strict()).max(128),coordinate_space:z.literal("normalized-displayed-image"),basis:z.literal("model-derived"),confidence:z.literal("unknown")}).strict().optional(),
 video:z.object({comparisons:z.array(candidateEvidence).max(3).optional(),native_ref:resourceRefSchema,source_digest:sha256Schema,time_base:z.object({numerator:z.number().int().positive(),denominator:z.number().int().positive()}).strict(),start_pts:z.string(),end_pts:z.string(),decoded_frames:z.number().int().positive().max(compositionPlanningLimits.maxFrames),frames:z.array(z.object({pts:z.string(),duration_ticks:z.string(),frame_index:z.number().int().nonnegative(),resource:resourceRefSchema,width:z.number().int().positive(),height:z.number().int().positive()}).strict()).max(12),cuts:z.object({threshold:z.number().min(0).max(1),capped:z.boolean(),coverage:z.literal("full-decoded-clock"),candidates:z.array(z.object({pts:z.string(),duration_ticks:z.string(),frame_index:z.number().int().nonnegative(),score:z.number().min(0).max(1)}).strict()).max(12)}).strict().optional(),scenes:z.array(z.object({start_pts:z.string(),end_pts:z.string(),sample_indices:z.array(z.number().int().min(0).max(11)).max(12),description:z.string().max(1024),basis:z.enum(["sampled-visual-evidence","unobserved"]),confidence:z.literal("unknown")}).strict()).max(13),continuity:sampledVideoContinuitySchema.optional(),transitions:z.array(sampledVideoTransitionSchema).max(6).optional(),frame_range:frameRange.optional()}).strict().optional(),
 description:z.string().max(16384),text:z.string().max(262144),basis:z.enum(["model-derived","deterministic-extraction","transcription"]),confidence:z.literal("unknown"),
 coverage:z.object({kind:z.enum(["image","sampled-video","document-pages","document-paragraphs","untimed-audio","audio-interval"]),pages:z.array(z.number().int().positive().max(100)).max(12).optional(),sample_count:z.number().int().min(0).max(12).optional(),complete:z.boolean()}).strict(),
 diagnostics:z.array(z.string().max(1024)).max(32),adapter:z.object({id:z.string().min(1).max(128),version:z.string().min(1).max(128)}).strict(),
}).strict().refine(value=>value.source.target.task_id===value.task_id,"analysis_resource_task_mismatch");
export const creationAssetAnalysisOutputSchema=z.object({schema_version:z.literal(2),task_id:taskIdSchema,result_ref:resourceRefSchema,input_digest:sha256Schema}).strict().refine(value=>value.task_id===value.result_ref.task_id,"analysis_result_task_mismatch");
export type CreationMaterializationProof=z.infer<typeof creationMaterializationProofSchema>;
export type CreationAssetAnalysisInput=z.infer<typeof creationAssetAnalysisInputSchema>;
export type CreationAssetAnalysisEvidence=z.infer<typeof creationAssetAnalysisEvidenceSchema>;
export type CreationAssetAnalysisOutput=z.infer<typeof creationAssetAnalysisOutputSchema>;
export interface CreationAssetAnalysisPort {
 materialize(taskId:string,input:CreationAssetAnalysisInput,signal:AbortSignal):Promise<CreationMaterializationProof>;
 analyze(taskId:string,input:CreationAssetAnalysisInput,source:CreationMaterializationProof,signal:AbortSignal):Promise<CreationAssetAnalysisOutput>;
 verify(taskId:string,input:CreationAssetAnalysisInput,output:CreationAssetAnalysisOutput,signal:AbortSignal):Promise<CreationAssetAnalysisEvidence>;
}
