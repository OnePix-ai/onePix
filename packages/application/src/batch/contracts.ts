import {
  onePixErrorRecordSchema,
  taskIdSchema,
  type OnePixErrorRecord,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

import { standardDraftInputSchema, standardGenerateConfigurationSchema, type StandardDraftInputV2 } from "../standard/index.js";

export const MAX_BATCH_INPUT_CODE_POINTS = 100_000;
export const MAX_BATCH_ADMISSION_BYTES = 3 * 1_024 * 1_024;
const maxTextCodePoints = MAX_BATCH_INPUT_CODE_POINTS;
const maxTitleCodePoints = 200;
const textEncoder = new TextEncoder();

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
  schema_version: z.literal(2),
  title_prefix: nonBlankTitleSchema.optional(),
  topics: z.array(nonBlankTopicSchema).min(1).max(100),
}).strict().superRefine((value, context) => {
  const totalCodePoints = value.topics.reduce(
    (total, topic) => total + [...topic].length,
    0,
  );
  if (totalCodePoints > MAX_BATCH_INPUT_CODE_POINTS) {
    context.addIssue({
      code: "custom",
      message: `Batch topics must contain at most ${MAX_BATCH_INPUT_CODE_POINTS} Unicode code points in total`,
      path: ["topics"],
    });
  }
});

export const batchAdmissionAgentSourceSchema = z.object({
  agent_session_id: z.string().regex(/^agt_[a-f0-9]{32}$/u),
  approval_id: z.string().min(1).max(128),
  bundle_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  context_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  plan_id: z.string().regex(/^pln_[a-f0-9]{32}$/u),
}).strict();

export const batchAdmissionSchema = z.object({
  batch_id: taskIdSchema,
  child_task_ids: z.array(taskIdSchema).min(1).max(100),
  input: batchCreateInputSchema,
  provider_snapshot: z.json().optional(),
  provider_snapshot_id: z.string()
    .regex(/^provider_snapshot_[a-f0-9]{64}$/u)
    .optional(),
  schema_version: z.literal(1),
  source: batchAdmissionAgentSourceSchema,
}).strict().superRefine((value, context) => {
  if (textEncoder.encode(`${JSON.stringify(value)}\n`).byteLength > MAX_BATCH_ADMISSION_BYTES) {
    context.addIssue({
      code: "custom",
      message: `Batch admission must be at most ${MAX_BATCH_ADMISSION_BYTES} UTF-8 bytes`,
    });
  }
  if (value.child_task_ids.length !== value.input.topics.length) {
    context.addIssue({
      code: "custom",
      message: "Batch child IDs must match topic count",
      path: ["child_task_ids"],
    });
  }
  if (new Set([value.batch_id, ...value.child_task_ids]).size !== value.child_task_ids.length + 1) {
    context.addIssue({
      code: "custom",
      message: "Batch admission IDs must be unique",
      path: ["child_task_ids"],
    });
  }
  if (
    (value.provider_snapshot === undefined) !==
      (value.provider_snapshot_id === undefined)
  ) {
    context.addIssue({
      code: "custom",
      message: "Batch provider snapshot and identity must appear together",
      path: ["provider_snapshot"],
    });
  }
  if (
    value.provider_snapshot !== undefined &&
    (
      typeof value.provider_snapshot !== "object" ||
      value.provider_snapshot === null ||
      Array.isArray(value.provider_snapshot) ||
      value.provider_snapshot.snapshot_id !== value.provider_snapshot_id
    )
  ) {
    context.addIssue({
      code: "custom",
      message: "Batch provider snapshot identity must match",
      path: ["provider_snapshot", "snapshot_id"],
    });
  }
});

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

export type BatchCreateInputV2 = z.output<typeof batchCreateInputSchema>;
export type BatchAdmissionAgentSourceV1 = z.output<typeof batchAdmissionAgentSourceSchema>;
export type BatchAdmissionV1 = z.output<typeof batchAdmissionSchema>;
export type BatchCreateOutputV1 = z.output<typeof batchCreateOutputSchema>;
export type BatchItemV1 = z.output<typeof batchItemSchema>;
export type BatchChildRequest = Extract<StandardDraftInputV2, { mode: "generate" }>;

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

export interface BatchSummaryReader {
  load(batchId: TaskId): Promise<BatchCreateOutputV1 | undefined>;
}

export interface BatchAdmissionStore {
  complete(batchId: TaskId): Promise<void>;
  list(): Promise<readonly BatchAdmissionV1[]>;
  save(admission: BatchAdmissionV1): Promise<void>;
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
  configuration: BatchCreateInputV2["configuration"],
  topic: string,
  titlePrefix: string | undefined,
): BatchChildRequest {
  const parsed = standardDraftInputSchema.parse({
    ...configuration,
    mode: "generate",
    schema_version: 2,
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
