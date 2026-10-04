import { z } from "zod";
import { compositionExecutionIntentSchema,compositionExecutionVariantSchema } from "@onepix/application";
import { artifactRefSchema,resourceRefSchema,historyJsonValueSchema,sha256Schema,taskIdSchema } from "@onepix/domain";
export const isCreationCompositionPipeline=(id:string,version:string)=>id==="creation.compose"&&version==="1.0.0";
export const creationCompositionInputSchema=z.object({schema_version:z.literal(1),intent:compositionExecutionIntentSchema.refine(v=>v.owner.kind==="creation"),expected_owner_digest:sha256Schema}).strict();
export const creationCompositionOutputSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,pipeline:z.object({id:z.literal("creation.compose"),version:z.literal("1.0.0")}).strict(),final_video:artifactRefSchema.refine(v=>v.kind==="video"),thumbnail:artifactRefSchema.refine(v=>v.kind==="image"),receipt_ref:resourceRefSchema,work:z.object({id:z.string().min(1).max(256),revision:z.number().int().nonnegative(),digest:sha256Schema}).strict(),variant:compositionExecutionVariantSchema,probe:historyJsonValueSchema,evidence:historyJsonValueSchema}).strict().refine(v=>[v.final_video,v.thumbnail,v.receipt_ref].every(ref=>ref.task_id===v.task_id));
export const creationCompositionContextSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,input:creationCompositionInputSchema,admitted:z.boolean(),receipt_ref:resourceRefSchema.nullable(),output:creationCompositionOutputSchema.nullable()}).strict();
export type CreationCompositionPipelineInput=z.infer<typeof creationCompositionInputSchema>;
export type CreationCompositionPipelineOutput=z.infer<typeof creationCompositionOutputSchema>;
export interface CreationCompositionPipelinePort {
 admit(request:{task_id:string;input:CreationCompositionPipelineInput},signal:AbortSignal):Promise<void>;
 reconcile(request:{task_id:string;input:CreationCompositionPipelineInput},signal:AbortSignal):Promise<{status:"pending";stage:"composition"|"thumbnail";reason:"unknown"|"publication"}|{status:"ready";receipt_ref:z.infer<typeof resourceRefSchema>}>;
 /** Must verify the original common receipt and finalize only the original owner's metadata. */
 finalize(request:{task_id:string;input:CreationCompositionPipelineInput;receipt_ref:z.infer<typeof resourceRefSchema>},signal:AbortSignal):Promise<CreationCompositionPipelineOutput>;
}
