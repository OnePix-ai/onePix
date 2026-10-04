import { settingsResourceRequestSchema, settingsResourceValueSchema } from "./settings-resources.js";
import { z } from "zod";
import { projectIdSchema, taskSessionIdSchema, resourceScopeSchema, resourceKindSchema, resourceRevisionRefSchema, resourceCatalogCursorSchema, resourceCatalogPageSchema, resourceDescriptorSchema, resourceOperationIdSchema, resourceErrorCodeSchema } from "@onepix/domain";
import { creationResourceReadRequestSchema, creationResourceSourcePageSchema } from "@onepix/domain";
export const taskResourceTargetSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("task"),task_session_id:taskSessionIdSchema}).strict(),
 z.object({kind:z.literal("workspace"),project_id:projectIdSchema.optional()}).strict(),
]);
export const taskResourceListSchema=z.object({target:taskResourceTargetSchema,kind:resourceKindSchema,cursor:resourceCatalogCursorSchema.optional()}).strict();
export const taskResourceResolveSchema=z.object({target:taskResourceTargetSchema,ref:resourceRevisionRefSchema}).strict();
export const taskResourceReadSchema=z.object({target:taskResourceTargetSchema,page:creationResourceReadRequestSchema}).strict();
export const taskResourceImportSchema=z.object({target:taskResourceTargetSchema,collection_ref:resourceRevisionRefSchema.extend({kind:z.literal("knowledge")}).strict().optional()}).strict();
export const taskResourceFailureSchema=z.union([resourceErrorCodeSchema,z.enum(["collection_unavailable","import_source_invalid"])]);
export const taskResourceResultSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("settings"),value:settingsResourceValueSchema}).strict(),
 z.object({kind:z.literal("error"),code:taskResourceFailureSchema}).strict(),
 z.object({kind:z.literal("list"),page:resourceCatalogPageSchema}).strict(),
 z.object({kind:z.literal("resolve"),descriptor:resourceDescriptorSchema}).strict(),
 z.object({kind:z.literal("read"),page:creationResourceSourcePageSchema}).strict(),
 z.object({kind:z.literal("import"),descriptor:resourceDescriptorSchema.nullable()}).strict(),
]);
export const taskResourceInputSchema=z.discriminatedUnion("kind",[
 settingsResourceRequestSchema.extend({kind:z.literal("settings")}).strict(),
 taskResourceListSchema.extend({kind:z.literal("list"),resource_kind:resourceKindSchema}),
 taskResourceResolveSchema.extend({kind:z.literal("resolve")}),
 taskResourceReadSchema.extend({kind:z.literal("read")}),
 taskResourceImportSchema.extend({kind:z.literal("import"),source:z.object({display_name:z.string().min(1).max(192).refine(value=>new TextEncoder().encode(value).length<=192&&!/[\\/\p{Cc}]/u.test(value)),base64:z.string().min(1).max(349528).regex(/^[A-Za-z0-9+/]*={0,2}$/u)}).strict()}),
]);
const envelope={schema_version:z.literal(1),request_id:z.string().regex(/^task_resource_request_[a-z0-9]{26}$/u),timestamp:z.iso.datetime({offset:true})};
export const taskResourceUtilityCommandSchema=z.discriminatedUnion("type",[
 z.object({...envelope,type:z.literal("task-resources.request"),operation_id:resourceOperationIdSchema,scope:resourceScopeSchema,input:taskResourceInputSchema}).strict(),
 z.object({...envelope,type:z.literal("task-resources.cancel")}).strict(),
]);
export const taskResourceUtilityEventSchema=z.discriminatedUnion("type",[
 z.object({...envelope,type:z.literal("task-resources.result"),result:taskResourceResultSchema}).strict(),
 z.object({...envelope,type:z.literal("task-resources.failed"),code:taskResourceFailureSchema}).strict(),
]);
export type TaskResourceTarget=z.infer<typeof taskResourceTargetSchema>;
export type TaskResourceInput=z.infer<typeof taskResourceInputSchema>;
export type TaskResourceResult=z.infer<typeof taskResourceResultSchema>;
