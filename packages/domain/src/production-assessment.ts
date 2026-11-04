import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,sha256Schema} from "./media-ref.js";
import {taskSessionIdSchema} from "./task-session.js";
import {creationQualityReportSchema,creationQualityCoverageSchema,creationQualityIntervalSchema} from "./creation-quality.js";
import {productionIdSchema,productionRevisionRefSchema} from "./production-assets.js";
export const productionAssessmentSubjectSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("asset-package"),asset_input_digest:sha256Schema,package:resourceRefSchema,views:z.array(artifactRefSchema.refine(ref=>ref.kind==="image")).min(1).max(64)}).strict(),
 z.object({kind:z.literal("video"),render_input_digest:sha256Schema,output:artifactRefSchema.refine(ref=>ref.kind==="video")}).strict(),
]);
export const productionHumanRecordLocatorSchema=z.object({task_session_id:taskSessionIdSchema,event_id:productionIdSchema,digest:sha256Schema}).strict();
export const productionAssessmentSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,task_session_id:taskSessionIdSchema,work:productionRevisionRefSchema,subject:productionAssessmentSubjectSchema,quality:creationQualityReportSchema,created_at:z.iso.datetime(),deterministic:z.object({status:z.enum(["pass","fail","not-assessed"]),finding_ids:z.array(productionIdSchema).max(1024)}).strict(),perceptual:z.object({status:z.enum(["not-assessed","observed","concern"]),finding_ids:z.array(productionIdSchema).max(1024),coverage:z.array(creationQualityCoverageSchema).max(1024),uncertainty:z.enum(["unknown","limited"]),reason:z.string().min(1).max(2048).optional()}).strict(),human:z.discriminatedUnion("status",[z.object({status:z.literal("not-assessed")}).strict(),z.object({status:z.enum(["pass","fail"]),record:productionHumanRecordLocatorSchema,subject_digest:sha256Schema,recorded_at:z.iso.datetime()}).strict()])}).strict();
export type ProductionAssessmentV1=z.infer<typeof productionAssessmentSchema>;
export type ProductionAssessmentSubjectV1=z.infer<typeof productionAssessmentSubjectSchema>;

/** Actual output observations are independent from storyboard input slots and never assert a quality pass. */
export const dialogueOutputObservationSchema=z.object({
 schema_version:z.literal(1),task_session_id:taskSessionIdSchema,shot_id:productionIdSchema,
 output:artifactRefSchema.refine(ref=>ref.kind==="video"),video_receipt:resourceRefSchema,
 interval:creationQualityIntervalSchema,instance_id:productionIdSchema,utterance_id:productionIdSchema.optional(),
 finding:z.enum(["speaking","listener","missing","identity-switch","cross-talk","uncertain"]),
 method:z.object({id:productionIdSchema,version:z.string().min(1).max(128)}).strict(),evidence_resource:resourceRefSchema,
}).strict();
export type DialogueOutputObservationV1=z.infer<typeof dialogueOutputObservationSchema>;
/** Only an original native observer record over decoded output can back a proposed observation. */
export const dialogueOutputObservationEvidenceSchema=z.object({schema_version:z.literal(1),source:z.literal("decoded-video-output"),observation:dialogueOutputObservationSchema.omit({evidence_resource:true})}).strict();
