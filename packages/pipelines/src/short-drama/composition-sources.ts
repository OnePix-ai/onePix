import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,relativeArtifactPathSchema,productionIdSchema} from "@onepix/domain";
import {normalizedProbeSchema} from "@onepix/media";
/** Original native publications for this recipe, not Standard inventory or caller-supplied source grants. */
export const shortDramaSourceInventoryItemSchema=z.object({utterance_id:productionIdSchema.optional(),artifact:artifactRefSchema,frame_index:z.number().int().min(0).max(127).nullable(),operation:z.enum(["visual","speech","authored_audio","final","thumbnail"]),path:relativeArtifactPathSchema,size_bytes:z.number().int().positive().max(512*1024*1024),generation_receipt:resourceRefSchema,probe:normalizedProbeSchema.optional()}).strict().superRefine((value,ctx)=>{
 const untimed=value.operation==="final"||value.operation==="thumbnail"||value.operation==="authored_audio",kind=value.artifact.kind,valid=value.operation==="speech"||value.operation==="authored_audio"?kind==="audio":value.operation==="final"?kind==="video":value.operation==="thumbnail"?kind==="image":kind==="image"||kind==="video";
 if(untimed!==(value.frame_index===null)||!valid||value.generation_receipt.task_id!==value.artifact.task_id||value.utterance_id!==undefined&&value.operation!=="speech")ctx.addIssue({code:"custom",message:"drama_native_source_identity"});
});
export type ShortDramaSourceInventoryItemV1=z.infer<typeof shortDramaSourceInventoryItemSchema>;
