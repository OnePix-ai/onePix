import { z } from "zod";

import { ipcErrorSchema, taskIdSchema } from "./ipc.js";
import { progressEventSchema } from "./progress-event.js";

export const utilityStartupRequestId = "utility_startup";

const utilityEnvelope = {
  request_id: z.string().min(1),
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

const taskStartFields = {
  input: z.record(z.string(), z.json()),
  task_id: taskIdSchema,
};

export const utilityCommandSchema = z.discriminatedUnion("type", [
  z.object({ ...utilityEnvelope, type: z.literal("health.check") }).strict(),
  z
    .object({ ...utilityEnvelope, task_id: taskIdSchema, type: z.literal("task.cancel") })
    .strict(),
  z
    .object({ ...utilityEnvelope, task_id: taskIdSchema, type: z.literal("task.resume") })
    .strict(),
  z.object({ ...utilityEnvelope, ...taskStartFields, type: z.literal("task.start") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("utility.shutdown") }).strict(),
]);

export const utilityEventSchema = z.discriminatedUnion("type", [
  z.object({ ...utilityEnvelope, type: z.literal("health.ready") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("health.pong") }).strict(),
  z
    .object({
      ...utilityEnvelope,
      event: progressEventSchema,
      task_id: taskIdSchema,
      type: z.literal("task.event"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      task_id: taskIdSchema,
      type: z.literal("task.interrupted"),
    })
    .strict(),
  z
    .object({ ...utilityEnvelope, error: ipcErrorSchema, type: z.literal("utility.error") })
    .strict(),
]);

export type UtilityCommand = z.infer<typeof utilityCommandSchema>;
export type UtilityEvent = z.infer<typeof utilityEventSchema>;
