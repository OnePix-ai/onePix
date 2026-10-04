import { z } from "zod";
import { taskSessionIdSchema, creationResearchActionSchema } from "@onepix/domain";
import { creationResearchOutcomeSchema } from "@onepix/agent-contracts";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
export const creatorResearchRequestSchema=z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,action_event_id:id,command:z.object({id:creationResearchActionSchema,version:z.literal("1.0.0")}).strict(),input:z.json()}).strict();
export const creatorResearchBridgeInputSchema=z.object({phase:z.enum(["dispatch","lookup"]),request:creatorResearchRequestSchema}).strict();
export const creatorResearchResultSchema=z.union([creationResearchOutcomeSchema,z.object({status:z.literal("unknown"),output:z.object({reason:z.string().max(128)}).strict()}).strict(),z.null()]);
export type CreatorResearchRequestV1=z.infer<typeof creatorResearchRequestSchema>;
export type CreatorResearchResultV1=z.infer<typeof creatorResearchResultSchema>;
