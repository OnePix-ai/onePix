import {z} from "zod";
import {artifactRefSchema,assetViewAngleSchema,productionIdSchema} from "@onepix/domain";
const image=artifactRefSchema.refine(value=>value.kind==="image");
/** Read-only native facts. Renderer receives media identities for the existing preview API, never storage paths. */
export const productionWorkViewSchema=z.object({schema_version:z.literal(1),assets:z.array(z.object({id:productionIdSchema,name:z.string().min(1).max(256),views:z.array(z.object({id:productionIdSchema,angle:assetViewAngleSchema,artifact:image}).strict()).max(16)}).strict()).max(32),roles:z.array(z.object({id:productionIdSchema,name:z.string().min(1).max(256),instance_id:productionIdSchema,voice_id:z.string().max(256).optional()}).strict()).max(64),dialogue:z.array(z.object({id:productionIdSchema,role_id:productionIdSchema,text:z.string().max(4096)}).strict()).max(1024),boards:z.array(z.object({shot_id:productionIdSchema,artifact:image}).strict()).max(128),assessment:z.literal("not-assessed"),final_video:artifactRefSchema.refine(value=>value.kind==="video").optional()}).strict();
export type ProductionWorkViewV1=z.infer<typeof productionWorkViewSchema>;
