import {
  onePixErrorRecordSchema,
  taskIdSchema,
} from "@onepix/domain";
import { providerProfileIdSchema } from "@onepix/model-ports";
import { z } from "zod";

const MAX_BATCH_TOPICS = 100;
const MAX_TOPIC_CODE_POINTS = 10_000;
const MAX_TOTAL_TOPIC_CODE_POINTS = 100_000;

function boundedNonBlankText(maximum: number) {
  return z.string().superRefine((value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
    }
    if ([...value].length > maximum) {
      context.addIssue({
        code: "custom",
        message: `Expected at most ${maximum} Unicode code points`,
      });
    }
  });
}

const directSelectionFields = {
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
};
const capabilitySelectionFields = {
  ...directSelectionFields,
  workflow_id: z.string().min(1).max(256).optional(),
};

const exactSelectionSchema = z.object(capabilitySelectionFields).strict();
const directSelectionSchema = z.object(directSelectionFields).strict();
const workflowSpeechSelectionSchema = exactSelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id === undefined) {
      context.addIssue({
        code: "custom",
        message: "Workflow Speech requires an exact workflow",
        path: ["workflow_id"],
      });
    }
  },
);
const desktopBatchSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("direct"),
    selection: directSelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    selection: workflowSpeechSelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
]);

const visualPromptFields = {
  max_prompt_words: z.number().int().min(0).max(10_000).optional(),
  min_prompt_words: z.number().int().min(0).max(10_000).optional(),
};

const desktopBatchVisualSchema = z.object({
  ...capabilitySelectionFields,
  ...visualPromptFields,
}).strict().superRefine((value, context) => {
  if (
    value.min_prompt_words !== undefined &&
    value.max_prompt_words !== undefined &&
    value.min_prompt_words > value.max_prompt_words
  ) {
    context.addIssue({
      code: "custom",
      message: "Minimum prompt words cannot exceed maximum prompt words",
    });
  }
});

export const desktopBatchGenerateConfigurationSchema = z.object({
  n_scenes: z.number().int().min(1).max(100).optional(),
  narration_max_words: z.number().int().min(0).max(10_000).optional(),
  narration_min_words: z.number().int().min(0).max(10_000).optional(),
  speech: desktopBatchSpeechSchema,
  text_selection: directSelectionSchema,
  visual: desktopBatchVisualSchema,
}).strict().superRefine((value, context) => {
  if (
    value.narration_min_words !== undefined &&
    value.narration_max_words !== undefined &&
    value.narration_min_words > value.narration_max_words
  ) {
    context.addIssue({
      code: "custom",
      message: "Minimum narration words cannot exceed maximum narration words",
    });
  }
});

export const desktopBatchCreateInputSchema = z.object({
  configuration: desktopBatchGenerateConfigurationSchema,
  schema_version: z.literal(2),
  title_prefix: boundedNonBlankText(200).optional(),
  topics: z.array(boundedNonBlankText(MAX_TOPIC_CODE_POINTS))
    .min(1)
    .max(MAX_BATCH_TOPICS),
}).strict().superRefine((value, context) => {
  const total = value.topics.reduce(
    (count, topic) => count + [...topic].length,
    0,
  );
  if (total > MAX_TOTAL_TOPIC_CODE_POINTS) {
    context.addIssue({
      code: "custom",
      message: `Expected at most ${MAX_TOTAL_TOPIC_CODE_POINTS} topic code points`,
      path: ["topics"],
    });
  }
});

const indexedBatchItem = {
  index: z.number().int().min(0).max(MAX_BATCH_TOPICS - 1),
};
const startedBatchItem = {
  ...indexedBatchItem,
  task_id: taskIdSchema,
};

const pendingBatchItemSchema = z.object({
  ...indexedBatchItem,
  status: z.literal("pending"),
}).strict();
const runningBatchItemSchema = z.object({
  ...startedBatchItem,
  status: z.literal("running"),
}).strict();
const succeededBatchItemSchema = z.object({
  ...startedBatchItem,
  status: z.literal("succeeded"),
}).strict();
const failedBatchItemSchema = z.object({
  ...startedBatchItem,
  error: onePixErrorRecordSchema,
  status: z.literal("failed"),
}).strict();
const cancelledBatchItemSchema = z.object({
  ...startedBatchItem,
  error: onePixErrorRecordSchema,
  status: z.literal("cancelled"),
}).strict();
const notStartedBatchItemSchema = z.object({
  ...indexedBatchItem,
  status: z.literal("not_started"),
}).strict();

export const batchActivityItemSchema = z.discriminatedUnion("status", [
  pendingBatchItemSchema,
  runningBatchItemSchema,
  succeededBatchItemSchema,
  failedBatchItemSchema,
  cancelledBatchItemSchema,
  notStartedBatchItemSchema,
]);

export const batchActivitySchema = z.object({
  active_index: z.number().int().min(0).max(MAX_BATCH_TOPICS - 1).nullable(),
  batch_id: taskIdSchema,
  completed: z.number().int().min(0).max(MAX_BATCH_TOPICS),
  error: onePixErrorRecordSchema.optional(),
  items: z.array(batchActivityItemSchema).min(1).max(MAX_BATCH_TOPICS),
  phase: z.enum(["running", "cancelling", "completed", "cancelled", "failed"]),
  schema_version: z.literal(1),
  total: z.number().int().min(1).max(MAX_BATCH_TOPICS),
}).strict().superRefine((value, context) => {
  if (value.items.length !== value.total) {
    context.addIssue({ code: "custom", message: "Batch item total mismatch" });
  }
  const running = value.items.filter((item) => item.status === "running");
  const decided = value.items.filter((item) =>
    ["succeeded", "failed", "cancelled", "not_started"].includes(item.status)
  );
  if (running.length > 1) {
    context.addIssue({ code: "custom", message: "Only one Batch item may run" });
  }
  const expectedActive = running[0]?.index ?? null;
  if (value.active_index !== expectedActive) {
    context.addIssue({ code: "custom", message: "Active Batch item mismatch" });
  }
  if (value.completed !== decided.length) {
    context.addIssue({ code: "custom", message: "Batch completed count mismatch" });
  }
  for (const [index, item] of value.items.entries()) {
    if (item.index !== index) {
      context.addIssue({
        code: "custom",
        message: "Batch item indexes must preserve input order",
        path: ["items", index, "index"],
      });
    }
  }

  const terminal = value.phase === "completed" ||
    value.phase === "cancelled" ||
    value.phase === "failed";
  if (terminal && running.length !== 0) {
    context.addIssue({ code: "custom", message: "Terminal Batch cannot be running" });
  }
  if (value.phase === "completed") {
    if (
      decided.length !== value.total ||
      value.items.some((item) =>
        item.status === "cancelled" || item.status === "not_started"
      )
    ) {
      context.addIssue({ code: "custom", message: "Completed Batch item mismatch" });
    }
  }
  if (value.phase === "cancelled") {
    if (
      decided.length !== value.total ||
      !value.items.some((item) =>
        item.status === "cancelled" || item.status === "not_started"
      )
    ) {
      context.addIssue({ code: "custom", message: "Cancelled Batch item mismatch" });
    }
  }
  if ((value.phase === "failed") !== (value.error !== undefined)) {
    context.addIssue({ code: "custom", message: "Batch failure error mismatch" });
  }
});

export type DesktopBatchCreateInputV2 = z.output<
  typeof desktopBatchCreateInputSchema
>;
export type BatchActivityItemV1 = z.output<typeof batchActivityItemSchema>;
export type BatchActivityV1 = z.output<typeof batchActivitySchema>;
