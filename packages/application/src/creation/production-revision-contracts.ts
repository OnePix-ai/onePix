import {z} from "zod";
import {productionIdSchema,sha256Schema,taskIdSchema,taskSessionIdSchema} from "@onepix/domain";
export const productionRevisionRequestSchema=z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,expected_revision:z.number().int().nonnegative(),operation_id:productionIdSchema,action_id:productionIdSchema,kind:z.enum(["caption","voice"]),episode_id:productionIdSchema.optional(),change_digest:sha256Schema}).strict();
export const productionRevisionScopeSchema=z.object({root_task_id:taskIdSchema,work_id:productionIdSchema,parent_allowance_id:sha256Schema,snapshot_digest:sha256Schema,paid_rounds_granted:z.union([z.literal(0),z.literal(1)]),effect:z.object({task_id:taskIdSchema,operation_id:productionIdSchema,admission_digest:sha256Schema}).strict().optional(),media_nodes:z.array(productionIdSchema).max(3)}).strict();
export const productionRevisionAttemptSchema=z.object({schema_version:z.literal(1),id:sha256Schema,request:productionRevisionRequestSchema,request_digest:sha256Schema,scope:productionRevisionScopeSchema,status:z.enum(["reserved","succeeded","failed","unknown","cancelled"]),created_at:z.iso.datetime(),updated_at:z.iso.datetime(),result_digest:sha256Schema.optional()}).strict();
export type ProductionRevisionRequestV1=z.input<typeof productionRevisionRequestSchema>;
export type ProductionRevisionScopeV1=z.infer<typeof productionRevisionScopeSchema>;
export type ProductionRevisionAttemptV1=z.infer<typeof productionRevisionAttemptSchema>;
