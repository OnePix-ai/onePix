import {z} from "zod";
import {sha256Schema} from "./media-ref.js";
import {taskSessionIdSchema,taskSessionEventIdSchema} from "./task-session.js";
/** A host-issued locator for original user bytes, never preference or mutation authority. */
export const memoryMessageEvidenceSchema=z.object({kind:z.literal("user_message"),task_session_id:taskSessionIdSchema,event_id:taskSessionEventIdSchema,digest:sha256Schema,excerpt:z.string().trim().min(1).max(4096).refine(value=>new TextEncoder().encode(value).byteLength<=4096)}).strict();
export type MemoryMessageEvidence=z.infer<typeof memoryMessageEvidenceSchema>;
