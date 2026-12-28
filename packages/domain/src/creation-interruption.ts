import { z } from "zod";
import { creationModelRateLimitSchema } from "./model-rate-limit.js";

const interruption = z.object({
  schema_version: z.literal(1),
  request_status: z.enum(["not_dispatched", "unknown"]),
  // This is the bound planning model, not evidence that a request was sent.
  model_id: creationModelRateLimitSchema.shape.model_id,
}).strict();

export const creationExecutionInterruptionSchema = interruption.extend({
  reason: z.literal("execution_lease_lost"),
  lease_reason: z.enum(["keepalive", "process_exit", "unexpected_output", "other"]).optional(),
  heartbeat_gap_ms: z.number().int().min(0).max(86_400_000).optional(),
});
export type CreationExecutionInterruption = z.infer<typeof creationExecutionInterruptionSchema>;

// Historical cancellation events identify an aborted run, but have no lease evidence.
export const creationConversationInterruptionSchema = z.discriminatedUnion("reason", [
  creationExecutionInterruptionSchema,
  interruption.extend({ reason: z.literal("execution_interrupted") }),
]);
export type CreationConversationInterruption = z.infer<typeof creationConversationInterruptionSchema>;
