import {z} from "zod";
import {productionIdSchema,seriesScriptProposalSchema,sha256Schema} from "@onepix/domain";
export const seriesScriptModelInputSchema=z.object({schema_version:z.literal(1),series_id:productionIdSchema,episode_id:productionIdSchema,body:z.string().min(1).max(65536),body_digest:sha256Schema,max_input_bytes:z.number().int().min(1024).max(65536),provider_snapshot_digest:sha256Schema,input_digest:sha256Schema}).strict();
export const seriesScriptModelResultSchema=seriesScriptProposalSchema;
export type SeriesScriptModelInputV1=z.infer<typeof seriesScriptModelInputSchema>;
export type SeriesScriptModelResultV1=z.infer<typeof seriesScriptModelResultSchema>;
