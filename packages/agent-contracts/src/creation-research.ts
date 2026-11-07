import { nativeFileIdentitySchema } from "@onepix/domain";
import { z } from "zod";
import { artifactRecordSchema, artifactRefSchema, resourceRefSchema, taskIdSchema, creationResearchActionSchema, creationResearchAuthorizationSchema, projectIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { preflightJsonValue } from "./safety.js";
const digest=z.string().regex(/^[a-f0-9]{64}$/u);
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const count=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const grantId=z.string().regex(/^research_grant_[a-f0-9]{64}$/u);
export const creationResearchGrantSchema=z.object({
 schema_version:z.literal(1),id:grantId,task_session_id:taskSessionIdSchema,work_id:id,
 scope:z.enum(["global","project"]),project_id:projectIdSchema.optional(),
 original_owner:z.object({kind:z.enum(["initialization","intent"]),operation_id:id,identity_digest:digest}).strict(),
 request_digest:digest,model_digest:digest,resource_digest:digest,
 connectors:z.array(z.object({connector_id:z.enum(["exa","tavily"]),credential_version:z.uuid(),adapter_version:z.literal("1.0.0")}).strict()).max(2),
 authorization:creationResearchAuthorizationSchema,created_at:z.iso.datetime(),
}).strict().superRefine((value,ctx)=>{
 if((value.scope==="project")!==(value.project_id!==undefined))ctx.addIssue({code:"custom",message:"research_scope_mismatch"});
 if(JSON.stringify(value.connectors.map(pin=>pin.connector_id))!==JSON.stringify(value.authorization.connectors))ctx.addIssue({code:"custom",message:"research_connector_pin_mismatch"});
});
export const creationResearchActionSchemaV1=z.object({
 operation_id:digest,action_id:id,input_digest:digest,tool_id:creationResearchActionSchema,
 cost:z.discriminatedUnion("kind",[z.object({kind:z.literal("known"),microunits:count}).strict(),z.object({kind:z.literal("unknown")}).strict()]),
}).strict();
export const creationResearchReservationSchema=creationResearchActionSchemaV1.extend({
 started_at:z.iso.datetime(),deadline:z.iso.datetime(),time_reserved_ms:count,
 status:z.enum(["reserved","succeeded","failed"]),
}).strict();
export const creationResearchLedgerSchema=z.object({
 schema_version:z.literal(1),grant:creationResearchGrantSchema,
 usage:z.object({operations:count,network_requests:count,bytes:count,time_ms:count,cost_microunits:count,unknown_cost_operations:count}).strict(),
 operations:z.array(creationResearchReservationSchema),
}).strict();
const output=z.preprocess((value,ctx)=>{
 const checked=preflightJsonValue(value,{maxSerializedBytes:256*1024,maxStringBytes:256*1024,maxDepth:64,maxNodes:65536,maxObjectKeys:2048,maxArrayItems:4096});
 if(checked.ok)return checked.value;ctx.addIssue({code:"custom",message:"research_receipt_limit"});return z.NEVER;
},z.json());
export const creationResearchOutcomeSchema=z.object({status:z.enum(["succeeded","failed"]),output}).strict();
export const creationResearchReceiptSchema=z.object({
 schema_version:z.literal(1),grant_id:grantId,operation:creationResearchActionSchemaV1,
 completed_at:z.iso.datetime(),outcome:creationResearchOutcomeSchema,
}).strict();
export type CreationResearchGrantV1=z.infer<typeof creationResearchGrantSchema>;
export type CreationResearchActionV1=z.infer<typeof creationResearchActionSchemaV1>;
export type CreationResearchLedgerV1=z.infer<typeof creationResearchLedgerSchema>;
export type CreationResearchReservationV1=z.infer<typeof creationResearchReservationSchema>;
export type CreationResearchOutcomeV1=z.infer<typeof creationResearchOutcomeSchema>;

const researchImportSourceSchema=z.object({kind:z.enum(["screenshot","download"]),source_url:z.url().max(8192),observed:z.object({page_id:z.string().regex(/^page_[a-f0-9]{32}$/u),snapshot_epoch:count.min(1),viewport_epoch:count.min(1)}).strict(),retrieved_at:z.iso.datetime(),content_digest:digest,content_type:z.string().max(128),rights:z.literal("unknown")}).strict();
const nativeImportBinding=z.object({operation_id:digest,binding_sha256:digest}).strict();
export const creationResearchNativeImportSchema=z.object({
 schema_version:z.literal(1),namespace:z.literal("workspace-operations-v3"),root_path:z.string().min(1).max(4096),lease_id:id,
 source:researchImportSourceSchema,byte_count:count.min(1).max(128*1024*1024),path:z.string().min(1).max(4096),
 format:z.object({extension:z.enum(["png","jpg","webp","mp4","wav","mp3","pdf","txt"]),kind:z.enum(["image","video","audio"]).optional()}).strict(),
 write:nativeImportBinding,directories:z.array(nativeImportBinding.extend({path:z.string().min(1).max(4096)})).length(3),
}).strict();
export type CreationResearchNativeImportV1=z.infer<typeof creationResearchNativeImportSchema>;

/** Host-owned destination frozen before receiving bytes; importing fences every native effect. */
export const creationResearchDestinationSchema=z.object({
 schema_version:z.literal(1),grant_id:grantId,operation_id:digest,input_digest:digest,
 task_session_id:taskSessionIdSchema,task_id:taskIdSchema,work_id:id,
 workspace_owner_digest:digest,root_id:id,root_identity:nativeFileIdentitySchema,root_revision:count,root_path_digest:digest,
 output_prefix:z.string().min(1).max(4096),phase:z.enum(["prepared","importing"]),
 native_import:creationResearchNativeImportSchema.optional(),
}).strict();
export type CreationResearchDestinationV1=z.infer<typeof creationResearchDestinationSchema>;

export const creationResearchImportSchema=z.object({
 schema_version:z.literal(1),id:z.string().regex(/^import_[a-f0-9]{26}$/u),grant_id:grantId,operation_id:digest,input_digest:digest,
 task_session_id:taskSessionIdSchema,task_id:taskIdSchema,work_id:id,scope:z.enum(["global","project"]),project_id:projectIdSchema.optional(),
 source:researchImportSourceSchema,
 workspace:z.object({root_id:id,root_identity:nativeFileIdentitySchema,root_revision:count,path:z.string().min(1).max(4096),native_operation_id:digest,binding_sha256:digest}).strict(),
 resource:resourceRefSchema,media:z.object({artifact:artifactRefSchema,record:artifactRecordSchema}).strict().optional(),byte_count:count.min(1),committed_at:z.iso.datetime(),
}).strict().superRefine((value,ctx)=>{
 if(value.id!==`import_${value.operation_id.slice(0,26)}`||value.resource.task_id!==value.task_id||value.resource.digest!==value.source.content_digest||(value.scope==="project")!==(value.project_id!==undefined))ctx.addIssue({code:"custom",message:"research_import_identity_mismatch"});
 const media=value.media;if(media&&(media.artifact.id!==`art_${value.operation_id.slice(0,26)}`||media.artifact.task_id!==value.task_id||media.record.task_id!==value.task_id||media.artifact.digest!==value.source.content_digest||media.record.sha256!==value.source.content_digest||media.record.size!==value.byte_count||media.record.kind!==media.artifact.kind))ctx.addIssue({code:"custom",message:"research_import_artifact_mismatch"});
});
export type CreationResearchImportV1=z.infer<typeof creationResearchImportSchema>;
