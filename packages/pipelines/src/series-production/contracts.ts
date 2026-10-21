import {z} from "zod";
import {resourceRefSchema,taskIdSchema} from "@onepix/domain";
import {seriesProductionInputSchema,seriesDeliverySchema} from "@onepix/application";
export {seriesProductionInputSchema,seriesDeliverySchema};
export const seriesProductionContextSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,input:seriesProductionInputSchema,resolved:resourceRefSchema.nullable(),scripts:resourceRefSchema.nullable(),shared_assets:resourceRefSchema.nullable(),episodes:resourceRefSchema.nullable(),sealed:resourceRefSchema.nullable(),journal:resourceRefSchema.nullable(),assessment:resourceRefSchema.nullable(),output:seriesDeliverySchema.nullable(),verified:z.boolean()}).strict().superRefine((v,c)=>{if([v.resolved,v.scripts,v.shared_assets,v.episodes,v.sealed,v.journal,v.assessment].some(ref=>ref&&ref.task_id!==v.task_id)||v.output&&v.output.task_id!==v.task_id||v.verified&&!v.output)c.addIssue({code:"custom",message:"series_checkpoint_owner"});});
export type SeriesProductionContextV1=z.infer<typeof seriesProductionContextSchema>;
