import {z} from "zod";
import {taskIdSchema,taskSessionIdSchema} from "@onepix/domain";
/** The original metadata key becomes the authoritative deletion commit; no task content is retained. */
export const taskSessionDeletionReceiptSchema=z.object({schema_version:z.literal(1),deleted:z.literal(true),task_session_id:taskSessionIdSchema,revision:z.number().int().safe().nonnegative(),task_ids:z.array(taskIdSchema).max(257)}).strict();
