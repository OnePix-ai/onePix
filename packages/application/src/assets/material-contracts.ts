import {z} from "zod";
import {assetVersionManifestSchema,assetVersionRefSchema,resourceScopeSchema,type ResourceScope} from "@onepix/domain";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const count=z.number().int().safe().nonnegative();
export const materialNameSchema=z.string().trim().min(1).max(256).refine(value=>!/[\u0000-\u001f\u007f]/u.test(value));
export const materialDescriptionSchema=z.string().max(4096);
export const materialTextSchema=z.string().min(1).max(262144).refine(value=>new TextEncoder().encode(value).byteLength<=262144&&!value.includes("\0"));
export const materialOperationIdSchema=z.string().regex(/^material_operation_[a-f0-9]{32}$/u);
export const materialImportHandleSchema=z.string().regex(/^material_import_[a-f0-9]{32}$/u);
export const materialKindSchema=z.enum(["image","audio","video","document","subject"]);
export const materialSourceSchema=z.enum(["manual","imported","task"]);
export const materialRowSchema=z.object({version:assetVersionRefSchema,name:materialNameSchema,description:materialDescriptionSchema,kind:materialKindSchema,source:materialSourceSchema,reference_count:count,updated_at:z.iso.datetime({offset:true}).nullable()}).strict();
export type MaterialRowV1=z.infer<typeof materialRowSchema>;
export const materialCursorSchema=z.object({catalog_revision:count,query_digest:z.string().regex(/^[a-f0-9]{64}$/u),offset:count}).strict();
export const materialQuerySchema=z.object({query:z.string().max(256),kind:z.enum(["all",...materialKindSchema.options]),source:z.enum(["all",...materialSourceSchema.options]),page_size:z.number().int().min(1).max(100),cursor:materialCursorSchema.optional()}).strict();
export type MaterialQueryV1=z.infer<typeof materialQuerySchema>;
export const materialActionSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("list"),filter:materialQuerySchema}).strict(),
 z.object({kind:z.literal("read"),version:assetVersionRefSchema}).strict(),
 z.object({kind:z.literal("rebind"),version:assetVersionRefSchema,expected_location_revision:count}).strict(),
 z.object({kind:z.literal("create"),operation_id:materialOperationIdSchema,name:materialNameSchema,description:materialDescriptionSchema,text:materialTextSchema}).strict(),
 z.object({kind:z.literal("import"),operation_id:materialOperationIdSchema,handle:materialImportHandleSchema,name:materialNameSchema,description:materialDescriptionSchema}).strict(),
 z.object({kind:z.literal("edit"),operation_id:materialOperationIdSchema,version:assetVersionRefSchema,name:materialNameSchema,description:materialDescriptionSchema,text:materialTextSchema.optional(),replacement_import:materialImportHandleSchema.optional()}).strict().refine(value=>value.text===undefined||value.replacement_import===undefined,"material_replacement_ambiguous"),
 z.object({kind:z.literal("operation"),operation_id:materialOperationIdSchema}).strict(),
 z.object({kind:z.literal("delete_impact"),asset_id:id}).strict(),
 z.object({kind:z.literal("delete"),operation_id:materialOperationIdSchema,version:assetVersionRefSchema}).strict(),
]);
export type MaterialActionV1=z.infer<typeof materialActionSchema>;
export const materialPageSchema=z.object({kind:z.literal("page"),scope:resourceScopeSchema,catalog_revision:count,offset:count,items:z.array(materialRowSchema).max(100),total_count:count,pending_delete_count:count.optional(),next_cursor:materialCursorSchema.optional()}).strict();
export const materialDeletionImpactSchema=z.object({kind:z.literal("impact"),asset_id:id,current_version:assetVersionRefSchema.nullable(),deletable:z.boolean(),blocking_task_count:count,restricted_count:count,dependency_count:count,pending_publication_count:count,tasks:z.array(z.object({task_id:id,task_session_id:id.optional(),display_title:materialNameSchema}).strict()).max(2048)}).strict();
export const materialValueSchema=z.discriminatedUnion("kind",[
 materialPageSchema,
 z.object({kind:z.literal("rejected"),reason:z.enum(["revision_conflict","validation_failed","scope_denied"]),applied:z.literal(false)}).strict(),
 z.object({kind:z.literal("detail"),row:materialRowSchema,manifest:assetVersionManifestSchema,current_version:assetVersionRefSchema.nullable(),versions:z.array(assetVersionRefSchema).max(2048),text:materialTextSchema.nullable(),files_status:z.enum(["available","missing","changed","damaged","root-unbound"]),location_revision:count}).strict(),
 z.object({kind:z.literal("rebound"),version:assetVersionRefSchema}).strict(),
 z.object({kind:z.literal("saved"),operation_id:materialOperationIdSchema,version:assetVersionRefSchema}).strict(),
 z.object({kind:z.literal("pending"),operation_id:materialOperationIdSchema}).strict(),
 z.object({kind:z.literal("missing"),operation_id:materialOperationIdSchema}).strict(),
 materialDeletionImpactSchema,
 z.object({kind:z.literal("deleted"),operation_id:materialOperationIdSchema,asset_id:id}).strict(),
]);
export type MaterialValueV1=z.infer<typeof materialValueSchema>;
export type MaterialManagementPort=(action:MaterialActionV1,context:{actor:"user";task_scope:ResourceScope;operation_id:string;timestamp:string},signal:AbortSignal,check:()=>Promise<void>)=>Promise<MaterialValueV1>;
