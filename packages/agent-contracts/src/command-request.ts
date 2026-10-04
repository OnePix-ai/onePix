import { toolReferenceSchema } from "@onepix/domain";
import { z } from "zod";

import {
  preflightSafeJsonValue,
  type JsonValue,
} from "./safety.js";

const commandIdSchema = z.string().regex(/^cmd_[a-f0-9]{32}$/u);
const taskIdSchema = z.string().regex(/^agtask_[a-f0-9]{32}$/u);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

const planningCommandInputSchema = z.unknown().transform((value, context): JsonValue => {
  const result = preflightSafeJsonValue(value, {
    maxArrayItems: 4_096,
    maxDepth: 64,
    maxNodes: 32_768,
    maxObjectKeys: 2_048,
    maxSerializedBytes: 2 * 1_024 * 1_024,
    maxStringBytes: 2 * 1_024 * 1_024,
  });
  if (!result.ok) {
    context.addIssue({
      code: "custom",
      message: result.issues[0]?.message ?? "Expected bounded command input",
    });
    return z.NEVER;
  }
  return result.value;
});

export const planningCommandRequestSchema = z.object({
  command: toolReferenceSchema,
  command_id: commandIdSchema,
  idempotency_key: digestSchema.optional(),
  input: planningCommandInputSchema,
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();

export type PlanningCommandRequestV1 = z.infer<typeof planningCommandRequestSchema>;
