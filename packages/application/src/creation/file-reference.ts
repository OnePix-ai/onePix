import { creationFileByteLimit, happyWanLocalMedia } from "@onepix/domain";
import {z} from "zod";
import {artifactRefSchema,artifactRecordSchema,resourceRefSchema,sha256Schema,taskAgentFileReferenceSchema,taskIdSchema,taskSessionIdSchema} from "@onepix/domain";

export const creationFileReferenceOriginSchema=z.object({id:taskAgentFileReferenceSchema.shape.id,receipt_digest:sha256Schema}).strict();
/** Human-selected source custody is distinct from a model workspace action. */
export const creationFileMaterializationSchema=z.object({
 schema_version:z.literal(1),id:taskAgentFileReferenceSchema.shape.id,reference:taskAgentFileReferenceSchema,
 task_session_id:taskSessionIdSchema,task_id:taskIdSchema,work_id:z.string().min(1).max(128),original_owner_digest:sha256Schema,
 resource:resourceRefSchema,media_type:z.string().min(1).max(128),byte_count:z.number().int().nonnegative().max(happyWanLocalMedia.video.maxBytes),
 artifact:artifactRefSchema.optional(),record:artifactRecordSchema.optional(),
}).strict().superRefine((value,context)=>{
 if (value.byte_count > creationFileByteLimit(value.media_type)) context.addIssue({code:"custom",path:["byte_count"],message:"Selected file exceeds its byte limit"});
 if(value.id!==value.reference.id||value.task_id!==value.resource.task_id||value.resource.digest!==value.reference.digest||(["text","directory"].includes(value.reference.kind)?!!value.artifact||!!value.record:!value.artifact||!value.record))context.addIssue({code:"custom",message:"file_materialization_identity_mismatch"});
 if(value.artifact&&value.record&&(value.artifact.task_id!==value.task_id||value.artifact.digest!==value.reference.digest||value.artifact.kind!==value.reference.kind||value.record.kind!==value.artifact.kind||value.record.task_id!==value.task_id||value.record.sha256!==value.reference.digest||value.record.size!==value.byte_count))context.addIssue({code:"custom",message:"file_materialization_media_mismatch"});
});
export type CreationFileMaterialization=z.infer<typeof creationFileMaterializationSchema>;
