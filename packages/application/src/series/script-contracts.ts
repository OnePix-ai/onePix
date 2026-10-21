import {z} from "zod";
import {screenplaySchema,storyRequirementSchema,storyChangeSchema,productionIdSchema,sha256Schema,episodeContextPackSchema,storyStateCommitSchema,resourceRefSchema} from "@onepix/domain";
import {episodeContextInputSchema} from "./context-pack.js";
export const seriesScriptInputSchema=z.object({schema_version:z.literal(1),series_id:productionIdSchema,provider_snapshot_digest:sha256Schema,episodes:z.array(z.object({context:episodeContextInputSchema,state_source:z.enum(["explicit","predecessor"]).default("explicit"),retained_screenplay:resourceRefSchema.optional(),requires:z.array(storyRequirementSchema).max(128).default([]),changes:z.array(storyChangeSchema).max(256).default([])}).strict()).min(1).max(12)}).strict();
export type SeriesScriptInputV1=z.input<typeof seriesScriptInputSchema>;
export const seriesPreparedScriptsSchema=z.object({schema_version:z.literal(1),series_id:productionIdSchema,input_digest:sha256Schema,episodes:z.array(z.object({episode_id:productionIdSchema,context:episodeContextPackSchema,screenplay:screenplaySchema,commit:storyStateCommitSchema}).strict()).min(1).max(12),digest:sha256Schema}).strict();
export type SeriesPreparedScriptsV1=z.infer<typeof seriesPreparedScriptsSchema>;
export interface SeriesScriptPort {prepare(input:SeriesScriptInputV1,signal:AbortSignal):Promise<SeriesPreparedScriptsV1>;}
