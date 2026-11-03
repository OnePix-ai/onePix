import {z} from "zod";
import {assetVersionRefSchema,resourceScopeSchema} from "@onepix/domain";
import {materialOperationIdSchema,materialImportHandleSchema,materialActionSchema,materialValueSchema} from "@onepix/application";
import {projectFilePreviewSchema} from "./project.js";
export {materialActionSchema,materialValueSchema};
export type {MaterialActionV1,MaterialValueV1,MaterialRowV1,MaterialQueryV1} from "@onepix/application";
export const materialFileRequestSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("pick_import"),scope:resourceScopeSchema,operation_id:materialOperationIdSchema}).strict(),
 z.object({kind:z.literal("preview"),scope:resourceScopeSchema,version:assetVersionRefSchema,entry_id:z.string().min(1).max(128).optional()}).strict(),
 z.object({kind:z.literal("open_file"),scope:resourceScopeSchema,version:assetVersionRefSchema,entry_id:z.string().min(1).max(128).optional()}).strict(),
 z.object({kind:z.literal("open_folder"),scope:resourceScopeSchema,version:assetVersionRefSchema.optional()}).strict(),
]);
export const materialFileValueSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("picked"),handle:materialImportHandleSchema,name:z.string().min(1).max(256),media_type:z.string().max(128),byte_count:z.number().int().positive()}).strict(),
 z.object({kind:z.literal("cancelled")}).strict(),z.object({kind:z.literal("opened")}).strict(),z.object({kind:z.literal("none")}).strict(),
 z.object({kind:z.literal("preview"),preview:projectFilePreviewSchema}).strict(),
]);
export type MaterialFileRequest=z.infer<typeof materialFileRequestSchema>;
export type MaterialFileValue=z.infer<typeof materialFileValueSchema>;
