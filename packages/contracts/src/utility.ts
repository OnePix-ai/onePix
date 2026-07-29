import { z } from "zod";
import {
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  taskEventRecordSchema,
} from "@onepix/domain";

import { ipcErrorSchema, taskIdSchema } from "./ipc.js";
import {
  previewCompletedPayloadSchema,
  previewCreateInputSchema,
  renderCorrelationIdSchema,
  renderRequestedPayloadSchema,
  renderRequestIdSchema,
} from "./render-bridge.js";

export const utilityStartupRequestId = "utility_startup";

const utilityEnvelope = {
  request_id: z.string().min(1),
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

const taskStartFields = {
  input: pipelineRequestSchema,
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
  z
    .object({
      ...utilityEnvelope,
      ...previewCreateInputSchema.shape,
      type: z.literal("preview.create"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      correlation_id: renderCorrelationIdSchema,
      request_id: renderRequestIdSchema,
      task_id: taskIdSchema,
      type: z.literal("render.bridge"),
    })
    .strict(),
  z.object({ ...utilityEnvelope, type: z.literal("credential.bridge") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("utility.shutdown") }).strict(),
]);

export const utilityEventSchema = z.discriminatedUnion("type", [
  z.object({ ...utilityEnvelope, type: z.literal("health.ready") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("health.pong") }).strict(),
  z
    .object({
      ...utilityEnvelope,
      event: taskEventRecordSchema,
      task_id: taskIdSchema,
      type: z.literal("task.event"),
    })
    .strict()
    .superRefine((event, context) => {
      if (event.task_id !== event.event.task_id) {
        context.addIssue({
          code: "custom",
          message: "Task event ownership must match its record",
          path: ["event", "task_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      task_id: taskIdSchema,
      type: z.literal("task.interrupted"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      error: onePixErrorRecordSchema,
      task_id: taskIdSchema,
      type: z.literal("task.failed"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      ...renderRequestedPayloadSchema.shape,
      request_id: renderRequestIdSchema,
      task_id: taskIdSchema,
      type: z.literal("render.requested"),
    })
    .strict()
    .superRefine((event, context) => {
      const payload = renderRequestedPayloadSchema.safeParse({
        grant_scope: event.grant_scope,
        request: event.request,
      });
      if (!payload.success) {
        for (const issue of payload.error.issues) {
          context.addIssue({
            ...issue,
            path: issue.path,
          });
        }
      }
      if (
        event.request_id !== event.request.request_id ||
        event.task_id !== event.request.task_id
      ) {
        context.addIssue({
          code: "custom",
          message: "Render event ownership must match its request",
          path: ["request_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      ...previewCompletedPayloadSchema.shape,
      task_id: taskIdSchema,
      type: z.literal("preview.completed"),
    })
    .strict()
    .superRefine((event, context) => {
      if (event.preview.task_id !== event.task_id) {
        context.addIssue({
          code: "custom",
          message: "Preview event ownership must match its reference",
          path: ["preview", "task_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      error: ipcErrorSchema,
      task_id: taskIdSchema,
      type: z.literal("preview.failed"),
    })
    .strict(),
  z
    .object({ ...utilityEnvelope, error: ipcErrorSchema, type: z.literal("utility.error") })
    .strict(),
]);

export type UtilityCommand = z.infer<typeof utilityCommandSchema>;
export type UtilityEvent = z.infer<typeof utilityEventSchema>;
