import { nativeFileIdentitySchema } from "@onepix/domain";
import {creationSourceIdentitySchema} from "./source-link.js";
import { z } from "zod";
import { artifactRefSchema, artifactRecordSchema, resourceRefSchema, resourceScopeSchema, sha256Schema, taskSessionIdSchema, taskIdSchema, relativeArtifactPathSchema } from "@onepix/domain";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
export const creationSourceAdoptInputSchema=z.object({schema_version:z.literal(1),import_operation_id:sha256Schema}).strict();
/** Main creates this from the current adoption action and historical import, never model paths. */
export const creationSourceAdmissionSchema=z.object({
 schema_version:z.literal(1),task_session_id:taskSessionIdSchema,work_id:id,scope:resourceScopeSchema,task_id:taskIdSchema,
 original_owner_digest:sha256Schema,action_id:id,action_digest:sha256Schema,request_digest:sha256Schema,grant_revision:z.number().int().nonnegative(),
 import_operation_id:sha256Schema,import_action_id:id,import_command_digest:sha256Schema,import_binding_digest:sha256Schema,
 root_id:id,root_identity:nativeFileIdentitySchema,root_revision:z.number().int().nonnegative(),relative_path:relativeArtifactPathSchema,
 resource:resourceRefSchema,byte_count:z.number().int().safe().nonnegative().max(1073741824),source_identity:creationSourceIdentitySchema.optional(),
}).strict().refine(v=>v.task_id===v.resource.task_id,"source_task_mismatch");
export const creationSourceAdoptionOriginSchema=z.object({id:z.string().regex(/^adoption_[a-f0-9]{26}$/u),receipt_digest:sha256Schema}).strict();
export const creationSourceAdoptionSchema=z.object({schema_version:z.literal(1),id:creationSourceAdoptionOriginSchema.shape.id,source:creationSourceAdmissionSchema,artifact:artifactRefSchema,record:artifactRecordSchema,created_at:z.iso.datetime()}).strict().superRefine((v,c)=>{
 if(v.artifact.task_id!==v.source.task_id||v.record.task_id!==v.source.task_id||v.artifact.digest!==v.source.resource.digest||v.record.sha256!==v.artifact.digest||v.record.size!==v.source.byte_count||v.record.kind!==v.artifact.kind)c.addIssue({code:"custom",message:"source_adoption_identity_mismatch"});
});
export type CreationSourceAdmission=z.infer<typeof creationSourceAdmissionSchema>;
export type CreationSourceAdoption=z.infer<typeof creationSourceAdoptionSchema>;
export interface CreationSourceAdoptionPort {
 adopt(input:z.infer<typeof creationSourceAdoptInputSchema>,signal:AbortSignal):Promise<CreationSourceAdoption>;
 lookup(input:z.infer<typeof creationSourceAdoptInputSchema>,signal:AbortSignal):Promise<CreationSourceAdoption|undefined>;
}
