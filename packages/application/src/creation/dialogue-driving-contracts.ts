import {compositionPlanningLimits} from "./composition-capacity.js";
import {z} from "zod";
import {characterBindingSchema,taskIdSchema,dialogueAudioBindingSchema,outputSpecSchema,productionIdSchema,sha256Schema} from "@onepix/domain";
export const dialogueDrivingAudioInputSchema=z.object({schema_version:z.literal(1),binding:dialogueAudioBindingSchema,bytes:z.instanceof(Uint8Array),shot_id:productionIdSchema,duration_frames:z.number().int().positive().max(3600),offset_frames:z.number().int().nonnegative().max(3600),start_frame:z.number().int().nonnegative().max(compositionPlanningLimits.maxFrames).default(0),fps:outputSpecSchema.shape.fps,correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u)}).strict();
export const dialogueDrivingAudioReceiptSchema=z.object({schema_version:z.literal(1),algorithm:z.literal("dialogue-driving-audio-1"),shot_id:productionIdSchema,utterance_id:productionIdSchema,source_digest:sha256Schema,output_digest:sha256Schema,sample_rate:z.literal(48000),channels:z.literal(1),leading_samples:z.number().int().safe().nonnegative(),speech_samples:z.number().int().safe().positive(),trailing_samples:z.number().int().safe().nonnegative(),output_samples:z.number().int().safe().positive(),duration_frames:z.number().int().positive().max(3600),offset_frames:z.number().int().nonnegative().max(3600),start_frame:z.number().int().nonnegative().max(compositionPlanningLimits.maxFrames),fps:outputSpecSchema.shape.fps,rounding:z.literal("ceil-rational-frame-boundary")}).strict().refine(value=>value.leading_samples+value.speech_samples+value.trailing_samples===value.output_samples,"dialogue_driving_sample_mismatch");
export type DialogueDrivingAudioInputV1=z.input<typeof dialogueDrivingAudioInputSchema>;
export type DialogueDrivingAudioReceiptV1=z.infer<typeof dialogueDrivingAudioReceiptSchema>;
export interface DialogueDrivingAudioPort {prepare(input:DialogueDrivingAudioInputV1,signal:AbortSignal):Promise<{bytes:Uint8Array;receipt:DialogueDrivingAudioReceiptV1}>;}

const sampleCount=z.number().int().safe().nonnegative().max(48000*120);
/** One role's original canonical cues on the shared shot clock; all other intervals are silence. */
export const performanceDrivingAudioInputSchema=z.object({
 schema_version:z.literal(2),shot_id:productionIdSchema,character:characterBindingSchema,
 duration_frames:z.number().int().positive().max(3600),start_frame:z.number().int().nonnegative().max(compositionPlanningLimits.maxFrames),fps:outputSpecSchema.shape.fps,
 cues:z.array(z.object({binding:dialogueAudioBindingSchema,bytes:z.instanceof(Uint8Array),offset_samples:sampleCount}).strict()).min(1).max(64),
 correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),
}).strict();
export const performanceDrivingAudioReceiptSchema=z.object({
 schema_version:z.literal(2),algorithm:z.literal("dialogue-performance-audio-2"),shot_id:productionIdSchema,role_id:productionIdSchema,instance_id:productionIdSchema,character_binding_digest:sha256Schema,task_id:taskIdSchema,
 output_digest:sha256Schema,sample_rate:z.literal(48000),channels:z.literal(1),output_samples:sampleCount.min(1),
 start_frame:performanceDrivingAudioInputSchema.shape.start_frame,duration_frames:performanceDrivingAudioInputSchema.shape.duration_frames,fps:outputSpecSchema.shape.fps,
 cues:z.array(z.object({utterance_id:productionIdSchema,source_digest:sha256Schema,offset_samples:sampleCount,speech_samples:sampleCount.min(1)}).strict()).min(1).max(64),
 rounding:z.literal("global-rational-frame-boundary"),
}).strict();
export type PerformanceDrivingAudioInputV2=z.input<typeof performanceDrivingAudioInputSchema>;
export type PerformanceDrivingAudioReceiptV2=z.infer<typeof performanceDrivingAudioReceiptSchema>;
export interface PerformanceDrivingAudioPort{prepareSilentPerformance(input:SilentPerformanceDrivingInputV1,signal:AbortSignal):Promise<{bytes:Uint8Array;receipt:SilentPerformanceDrivingReceiptV1}>;preparePerformance(input:PerformanceDrivingAudioInputV2,signal:AbortSignal):Promise<{bytes:Uint8Array;receipt:PerformanceDrivingAudioReceiptV2}>;}

/** Explicit silence for an authenticated visible listener. It never weakens the voiced cue contract. */
export const silentPerformanceDrivingInputSchema=z.object({
 schema_version:z.literal(1),task_id:taskIdSchema,character:characterBindingSchema,shot_id:productionIdSchema,
 start_frame:performanceDrivingAudioInputSchema.shape.start_frame,duration_frames:performanceDrivingAudioInputSchema.shape.duration_frames,fps:outputSpecSchema.shape.fps,
 correlation_id:performanceDrivingAudioInputSchema.shape.correlation_id,
}).strict();
export const silentPerformanceDrivingReceiptSchema=z.object({
 schema_version:z.literal(1),algorithm:z.literal("dialogue-silent-performance-1"),task_id:taskIdSchema,shot_id:productionIdSchema,
 role_id:productionIdSchema,instance_id:productionIdSchema,character_binding_digest:sha256Schema,output_digest:sha256Schema,
 sample_rate:z.literal(48000),channels:z.literal(1),output_samples:sampleCount.min(1),
 start_frame:performanceDrivingAudioInputSchema.shape.start_frame,duration_frames:performanceDrivingAudioInputSchema.shape.duration_frames,fps:outputSpecSchema.shape.fps,
 cues:z.tuple([]),rounding:z.literal("global-rational-frame-boundary"),
}).strict();
export type SilentPerformanceDrivingInputV1=z.input<typeof silentPerformanceDrivingInputSchema>;
export type SilentPerformanceDrivingReceiptV1=z.infer<typeof silentPerformanceDrivingReceiptSchema>;
