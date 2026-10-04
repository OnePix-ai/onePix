import {z} from "zod";
export const creationAnalysisModeSchema=z.enum(["vision","transcription","document","video"]);
export const creationAnalysisLimitsSchema=z.object({
 max_source_bytes:z.number().int().min(1).max(20*1024*1024),max_frames:z.number().int().min(1).max(12),max_pages:z.number().int().min(1).max(12),max_text_bytes:z.number().int().min(1).max(262144),max_duration_ms:z.number().int().min(1).max(300000),max_provider_calls:z.number().int().min(1).max(12),max_output_tokens:z.number().int().min(1).max(8192),
}).strict();
export const DEFAULT_CREATION_ANALYSIS_LIMITS=Object.freeze({max_source_bytes:20*1024*1024,max_frames:12,max_pages:12,max_text_bytes:262144,max_duration_ms:120000,max_provider_calls:12,max_output_tokens:8192});
export const creationAnalysisRequestAuthorizationSchema=z.object({schema_version:z.literal(1),modes:z.array(creationAnalysisModeSchema).min(1).max(4).refine(value=>new Set(value).size===value.length),limits:creationAnalysisLimitsSchema}).strict();
export type CreationAnalysisLimitsV1=z.infer<typeof creationAnalysisLimitsSchema>;
