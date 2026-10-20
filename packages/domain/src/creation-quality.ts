import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,sha256Schema} from "./media-ref.js";
import {taskSessionIdSchema} from "./task-session.js";
import {creationStageSchema} from "./creation-policy.js";

const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const targetId=z.string().min(1).max(256).regex(/^[a-zA-Z0-9_:-]+$/u);
const count=z.number().int().safe().nonnegative();
const ticks=z.string().regex(/^-?\d{1,24}$/u);
export const creationQualityTargetSchema=z.object({kind:z.enum(["work","shot","clip","cue","track","asset","view","instance","utterance"]),id:targetId}).strict();
export const creationQualityIntervalSchema=z.object({
 time_base:z.object({numerator:count.min(1),denominator:count.min(1)}).strict(),start_pts:ticks,end_pts:ticks,
}).strict().refine(value=>BigInt(value.end_pts)>BigInt(value.start_pts),"quality_interval_reversed");
const sample=z.object({pts:ticks,duration_ticks:ticks.refine(value=>BigInt(value)>0n),frame_index:count}).strict();
export const creationQualityCoverageSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("complete"),examined_frames:count,total_frames:count,unobserved:z.literal(false),truncated:z.literal(false)}).strict().refine(value=>value.examined_frames===value.total_frames,"quality_incomplete_frame_coverage"),
 z.object({kind:z.literal("sampled"),examined_frames:count,total_frames:count,samples:z.array(sample).max(3600),unobserved:z.literal(true),truncated:z.boolean()}).strict().refine(value=>value.examined_frames<=value.total_frames&&value.samples.length<=value.examined_frames&&new Set(value.samples.map(item=>item.frame_index)).size===value.samples.length,"quality_sample_coverage_mismatch"),
 z.object({kind:z.literal("authored-text"),examined_ids:z.array(targetId).max(256),expected_ids:z.array(targetId).max(256)}).strict(),
 z.object({kind:z.literal("untimed-audio"),complete:z.boolean()}).strict(),
 z.object({kind:z.literal("unavailable"),reason:z.string().min(1).max(2048)}).strict(),
]);
export const creationQualityRemedySchema=z.object({
 kind:z.enum(["text","source-selection","trim","timing","mix","regenerate"]),target:creationQualityTargetSchema,
 explanation:z.string().min(1).max(2048),estimated_cost:z.discriminatedUnion("kind",[
  z.object({kind:z.literal("local")}).strict(),z.object({kind:z.literal("known"),microunits:count}).strict(),z.object({kind:z.literal("unknown")}).strict(),
 ]),
}).strict();
export const creationQualityFindingSchema=z.object({
 id,category:z.enum(["output-profile","timeline","text-bounds","placeholder-copy","blank-frames","visual-content","continuity","voice-configuration","audio-content","source-claims","script","capability"]),
 source:z.enum(["hard-check","model-judgment"]),status:z.enum(["pass","fail","concern","unavailable","not-covered"]),
 targets:z.array(creationQualityTargetSchema).min(1).max(256),interval:creationQualityIntervalSchema.optional(),
 evidence:z.array(z.union([artifactRefSchema,resourceRefSchema])).max(256),coverage:creationQualityCoverageSchema,
 uncertainty:z.enum(["none","unknown","limited"]),explanation:z.string().min(1).max(8192),remedies:z.array(creationQualityRemedySchema).max(8),
}).strict().superRefine((value,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:"custom",message});
 if(value.source==="model-judgment"&&(value.status==="fail"||value.uncertainty==="none"))fail("model_judgment_is_not_hard_failure_or_certainty");
 const coverage=value.coverage;
 if(coverage.kind==="unavailable"&&!["unavailable","not-covered"].includes(value.status))fail("missing_evidence_cannot_pass");
 if(coverage.kind==="authored-text"&&value.status==="pass"&&coverage.expected_ids.some(id=>!coverage.examined_ids.includes(id)))fail("missing_text_coverage_cannot_pass");
});
/** Immutable observations, never an editable timeline or blanket aesthetic pass. */
const qualityWork={id,revision:count,digest:sha256Schema};
const publication=<const K extends readonly [string,...string[]]>(kinds:K)=>z.object({kind:z.enum(kinds),owner_id:id,owner_digest:sha256Schema}).strict();
const origin=z.object({operation_id:id,admission_digest:sha256Schema,receipt:resourceRefSchema,publication:publication(["pipeline-run","creation","asset-preparation","asset-adoption"]).optional()}).strict();
export const creationQualityReportCommonSchema=z.object({
 schema_version:z.literal(2),id,task_session_id:taskSessionIdSchema,stage:creationStageSchema,policy_version:z.literal("quality-v2"),created_at:z.iso.datetime(),origin,
 artifacts:z.array(artifactRefSchema).min(1).max(64),
 analysis:z.array(z.object({operation_id:id,artifact_digest:sha256Schema,configuration_digest:sha256Schema,provider_snapshot_digest:sha256Schema,adapter:z.object({id:z.string().min(1).max(128),version:z.string().min(1).max(128)}).strict(),evidence:resourceRefSchema}).strict()).max(32).optional(),
 findings:z.array(creationQualityFindingSchema).min(1).max(1024),
}).strict().refine(value=>new Set(value.findings.map(item=>item.id)).size===value.findings.length,"duplicate_quality_finding");
export const videoCreationQualityReportSchema=creationQualityReportCommonSchema.safeExtend({subject:z.literal("video"),work:z.object({...qualityWork,render_input_digest:sha256Schema}).strict(),origin:origin.extend({publication:publication(["pipeline-run","creation"]).optional()})});
export const assetCreationQualityReportSchema=creationQualityReportCommonSchema.safeExtend({subject:z.literal("asset-package"),work:z.object({...qualityWork,asset_input_digest:sha256Schema}).strict(),asset_package:resourceRefSchema,origin:origin.extend({publication:publication(["pipeline-run","asset-preparation","asset-adoption"])})});
export const creationQualityReportSchema=z.discriminatedUnion("subject",[videoCreationQualityReportSchema,assetCreationQualityReportSchema]);
export type CreationQualityReportV2=z.infer<typeof creationQualityReportSchema>;
export type VideoCreationQualityReportV2=z.infer<typeof videoCreationQualityReportSchema>;
export type AssetCreationQualityReportV2=z.infer<typeof assetCreationQualityReportSchema>;
export type CreationQualityFindingV2=z.infer<typeof creationQualityFindingSchema>;
export type CreationQualityTargetV2=z.infer<typeof creationQualityTargetSchema>;
export type CreationQualityRemedyV2=z.infer<typeof creationQualityRemedySchema>;
export function requireVideoCreationQualityReport(report:CreationQualityReportV2):VideoCreationQualityReportV2 {if(report.subject!=="video")throw Error("video_quality_report_required");return report;}
