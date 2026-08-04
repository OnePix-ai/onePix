import {
  onePixErrorRecordSchema,
  taskIdSchema,
  type OnePixErrorRecord,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

import { standardDraftInputSchema, standardGenerateConfigurationSchema, type StandardDraftInputV1 } from "../standard/index.js";

const maxTextCodePoints = 100_000;
const maxTitleCodePoints = 200;

function nonBlankText(maximum: number) {
  return z.string().superRefine((value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
    }
    if ([...value].length > maximum) {
      context.addIssue({ code: "custom", message: `Expected at most ${maximum} Unicode code points` });
    }
  });
}

export const nonBlankTopicSchema = nonBlankText(maxTextCodePoints);
export const nonBlankTitleSchema = nonBlankText(maxTitleCodePoints);

export const batchCreateInputSchema = z.object({
  configuration: standardGenerateConfigurationSchema,
  schema_version: z.literal(1),
  title_prefix: nonBlankTitleSchema.optional(),
  topics: z.array(nonBlankTopicSchema).min(1).max(100),
}).strict();

const batchItemBase = {
  index: z.number().int().min(0),
  task_id: taskIdSchema,
  topic: nonBlankTopicSchema,
};

export const batchSucceededItemSchema = z.object({
  ...batchItemBase,
  output: z.json(),
  status: z.literal("succeeded"),
}).strict();

export const batchFailedItemSchema = z.object({
  ...batchItemBase,
  error: onePixErrorRecordSchema,
  status: z.literal("failed"),
}).strict();

export const batchCancelledItemSchema = z.object({
  ...batchItemBase,
  error: onePixErrorRecordSchema,
  status: z.literal("cancelled"),
}).strict();

export const batchNotStartedItemSchema = z.object({
  index: z.number().int().min(0),
  task_id: z.null(),
  topic: nonBlankTopicSchema,
  status: z.literal("not_started"),
}).strict();

export const batchItemSchema = z.discriminatedUnion("status", [
  batchSucceededItemSchema,
  batchFailedItemSchema,
  batchCancelledItemSchema,
  batchNotStartedItemSchema,
]);

export const batchCountsSchema = z.object({
  cancelled: z.number().int().min(0),
  failed: z.number().int().min(0),
  not_started: z.number().int().min(0),
  succeeded: z.number().int().min(0),
  total: z.number().int().min(0),
}).strict();

export const batchCreateOutputSchema = z.object({
  batch_id: taskIdSchema,
  counts: batchCountsSchema,
  items: z.array(batchItemSchema),
  schema_version: z.literal(1),
}).strict().superRefine((value, context) => {
  const allocatedIds = new Set<TaskId>([value.batch_id]);
  const counts = { cancelled: 0, failed: 0, not_started: 0, succeeded: 0, total: value.items.length };
  for (const item of value.items) {
    counts[item.status] += 1;
    if (item.task_id !== null) {
      if (allocatedIds.has(item.task_id)) {
        context.addIssue({ code: "custom", message: "Batch IDs must be unique" });
      }
      allocatedIds.add(item.task_id);
    }
  }
  if (
    counts.total !== value.counts.total ||
    counts.succeeded !== value.counts.succeeded ||
    counts.failed !== value.counts.failed ||
    counts.cancelled !== value.counts.cancelled ||
    counts.not_started !== value.counts.not_started
  ) {
    context.addIssue({ code: "custom", message: "Batch counts must match ordered items" });
  }
  for (const [index, item] of value.items.entries()) {
    if (item.index !== index) {
      context.addIssue({ code: "custom", message: "Batch item indexes must preserve input order", path: ["items", index, "index"] });
    }
  }
});

export type BatchCreateInputV1 = z.output<typeof batchCreateInputSchema>;
export type BatchCreateOutputV1 = z.output<typeof batchCreateOutputSchema>;
export type BatchItemV1 = z.output<typeof batchItemSchema>;
export type BatchChildRequest = Extract<StandardDraftInputV1, { mode: "generate" }>;

export type BatchChildOutcome =
  | { readonly output: unknown; readonly status: "succeeded" }
  | { readonly error: unknown; readonly status: "failed" | "cancelled" };

export interface BatchChildExecutionPort {
  run(taskId: TaskId, request: BatchChildRequest, signal: AbortSignal): Promise<BatchChildOutcome>;
  cancel(taskId: TaskId): Promise<void>;
}

export interface BatchTaskIdSource {
  nextTaskId(): TaskId;
}

export interface BatchSummaryStore {
  save(batchId: TaskId, result: BatchCreateOutputV1): Promise<void>;
}

export interface BatchExecutionObserver {
  itemStarted(value: {
    readonly index: number;
    readonly task_id: TaskId;
  }): void;
  itemSettled(value: BatchItemV1): void;
  summaryReady(value: BatchCreateOutputV1): void;
}

export function createBatchChildRequest(
  configuration: BatchCreateInputV1["configuration"],
  topic: string,
  titlePrefix: string | undefined,
): BatchChildRequest {
  const parsed = standardDraftInputSchema.parse({
    ...configuration,
    mode: "generate",
    schema_version: 1,
    text: topic,
    title: titlePrefix === undefined ? topic : `${titlePrefix} - ${topic}`,
  });
  if (parsed.mode !== "generate") {
    throw new Error("Expected Standard generate request");
  }
  return parsed;
}

export function parseBatchError(value: unknown, fallback: OnePixErrorRecord): OnePixErrorRecord {
  const parsed = onePixErrorRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}
