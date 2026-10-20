import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,taskIdSchema} from "@onepix/domain";
import {shortDramaPipelineInputSchema,type ShortDramaPipelineInputV1} from "@onepix/application";
export {shortDramaPipelineInputSchema,type ShortDramaPipelineInputV1};
export const shortDramaPipelineOutputSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,pipeline:z.object({id:z.literal("short-drama"),version:z.literal("1.0.0")}).strict(),final_video:artifactRefSchema.refine(ref=>ref.kind==="video"),thumbnail:artifactRefSchema.refine(ref=>ref.kind==="image"),snapshot:resourceRefSchema,publication:resourceRefSchema,work:resourceRefSchema,assessment:resourceRefSchema}).strict().refine(value=>[value.final_video,value.thumbnail,value.snapshot,value.publication,value.work,value.assessment].every(ref=>ref.task_id===value.task_id),"drama_delivery_task_mismatch");
export type ShortDramaPipelineOutputV1=z.infer<typeof shortDramaPipelineOutputSchema>;
/** Checkpoints contain retained JSON/media references, never decoded bytes or provider SDK state. */
export const shortDramaContextSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,input:shortDramaPipelineInputSchema,screenplay:resourceRefSchema.nullable(),assets:resourceRefSchema.nullable(),dialogue:resourceRefSchema.nullable(),storyboards:resourceRefSchema.nullable(),snapshot:resourceRefSchema.nullable(),videos:resourceRefSchema.nullable(),composition:resourceRefSchema.nullable(),output:shortDramaPipelineOutputSchema.nullable(),verified:z.boolean()}).strict().superRefine((value,ctx)=>{
 if([value.screenplay,value.assets,value.dialogue,value.storyboards,value.snapshot,value.videos,value.composition].some(ref=>ref&&ref.task_id!==value.task_id)||value.output&&value.output.task_id!==value.task_id||value.verified&&!value.output)ctx.addIssue({code:"custom",message:"drama_checkpoint_owner_mismatch"});
});
export type ShortDramaContextV1=z.infer<typeof shortDramaContextSchema>;
