import {
  createStandardInput,
  type TaskCoordinator,
  type TaskStore,
} from "@onepix/application";
import {
  batchCreateInputSchema,
  createBatchUseCase,
  type BatchChildOutcome,
  type BatchCreateInputV1,
  type BatchCreateOutputV1,
  type BatchItemV1,
  type BatchSummaryStore,
  type BatchTaskIdSource,
} from "@onepix/application/batch";
import {
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  taskIdSchema,
  taskRunSchema,
  templateBundleRefSchema,
  type OnePixErrorRecord,
  type TaskId,
  type TaskRunV1,
  type TemplateBundleRef,
} from "@onepix/domain";

const inputError = errorRecord("INPUT_INVALID", "Invalid batch request");
const workflowError = errorRecord("WORKFLOW_FAILED", "Batch item failed");
const storageError = errorRecord("STORAGE_FAILED", "Batch item storage failed");
const interruptedError = errorRecord("TASK_INTERRUPTED", "Batch item interrupted");

export interface UtilityBatchExecutionRequest {
  readonly batchId: TaskId;
  readonly childTaskIds: readonly TaskId[];
  readonly input: BatchCreateInputV1;
}

export interface UtilityBatchProgressObserver {
  itemStarted(index: number, taskId: TaskId): void;
  itemSettled(item: BatchItemV1): void;
  summaryReady(result: BatchCreateOutputV1): void;
}

export interface UtilityBatchRunIndex {
  put(run: TaskRunV1): Promise<void>;
}

export interface UtilityBatchService {
  execute(
    request: UtilityBatchExecutionRequest,
    signal: AbortSignal,
    observer: UtilityBatchProgressObserver,
  ): Promise<BatchCreateOutputV1>;
}

export interface UtilityBatchServiceDependencies {
  readonly coordinator: Pick<TaskCoordinator, "cancel" | "start">;
  readonly defaultTemplate: TemplateBundleRef;
  readonly runIndex: UtilityBatchRunIndex;
  readonly summaries: BatchSummaryStore;
  readonly taskStore: Pick<TaskStore, "loadRun">;
}

export function createUtilityBatchService(
  dependencies: UtilityBatchServiceDependencies,
): UtilityBatchService {
  const defaultTemplate = templateBundleRefSchema.parse(
    dependencies.defaultTemplate,
  );
  return Object.freeze({
    async execute(
      requestValue: UtilityBatchExecutionRequest,
      signal: AbortSignal,
      observer: UtilityBatchProgressObserver,
    ): Promise<BatchCreateOutputV1> {
      const request = parseRequest(requestValue);
      const ids = new SeededBatchIds([
        request.batchId,
        ...request.childTaskIds,
      ]);
      const child = {
        cancel: (taskId: TaskId) => dependencies.coordinator.cancel(taskId),
        run: async (taskId: TaskId, draft: unknown): Promise<BatchChildOutcome> => {
          const standard = createStandardInput(draft, { defaultTemplate });
          const pipelineRequest = pipelineRequestSchema.parse({
            input: standard,
            pipeline_id: "standard",
            pipeline_version: "1.0.0",
            schema_version: 1,
          });
          try {
            await dependencies.coordinator.start(taskId, pipelineRequest);
          } catch {
            // A terminal run may already have been persisted before the call failed.
          }
          let run: TaskRunV1 | undefined;
          try {
            const candidate = await dependencies.taskStore.loadRun(taskId);
            run = candidate === undefined ? undefined : taskRunSchema.parse(candidate);
          } catch {
            return { error: workflowError, status: "failed" };
          }
          if (
            run === undefined ||
            run.task_id !== taskId ||
            run.pipeline_id !== "standard" ||
            run.pipeline_version !== "1.0.0" ||
            run.status === "pending" ||
            run.status === "running"
          ) {
            return { error: workflowError, status: "failed" };
          }
          try {
            await dependencies.runIndex.put(run);
          } catch {
            return { error: storageError, status: "failed" };
          }
          if (run.status === "completed") {
            return { output: { task_id: taskId }, status: "succeeded" };
          }
          if (run.status === "cancelled") {
            return {
              error: normalizeError(run.error, errorRecord(
                "TASK_CANCELLED",
                "Batch item cancelled",
              )),
              status: "cancelled",
            };
          }
          return {
            error: normalizeError(
              run.error,
              run.status === "interrupted" ? interruptedError : workflowError,
            ),
            status: "failed",
          };
        },
      };
      return createBatchUseCase({
        child,
        ids,
        observer: {
          itemSettled: (item) => observer.itemSettled(item),
          itemStarted: ({ index, task_id }) =>
            observer.itemStarted(index, task_id),
          summaryReady: (result) => observer.summaryReady(result),
        },
        summaries: dependencies.summaries,
      }).execute(request.input, signal);
    },
  });
}

class SeededBatchIds implements BatchTaskIdSource {
  readonly #ids: readonly TaskId[];
  #next = 0;

  constructor(ids: readonly TaskId[]) {
    this.#ids = ids;
  }

  nextTaskId(): TaskId {
    const taskId = this.#ids[this.#next];
    if (taskId === undefined) throw inputError;
    this.#next += 1;
    return taskId;
  }
}

function parseRequest(value: UtilityBatchExecutionRequest): UtilityBatchExecutionRequest {
  const batchId = taskIdSchema.safeParse(value.batchId);
  const input = batchCreateInputSchema.safeParse(value.input);
  const childTaskIds = value.childTaskIds.map((taskId) =>
    taskIdSchema.safeParse(taskId)
  );
  if (
    !batchId.success ||
    !input.success ||
    childTaskIds.some((result) => !result.success) ||
    childTaskIds.length !== input.data.topics.length
  ) {
    throw inputError;
  }
  const parsedChildIds = childTaskIds.map((result) => {
    if (!result.success) throw inputError;
    return result.data;
  });
  const ids = new Set<TaskId>([batchId.data]);
  for (const taskId of parsedChildIds) {
    if (ids.has(taskId)) throw inputError;
    ids.add(taskId);
  }
  return Object.freeze({
    batchId: batchId.data,
    childTaskIds: Object.freeze(parsedChildIds),
    input: input.data,
  });
}

function normalizeError(
  value: unknown,
  fallback: OnePixErrorRecord,
): OnePixErrorRecord {
  const parsed = onePixErrorRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

function errorRecord(
  code: OnePixErrorRecord["code"],
  message: string,
): OnePixErrorRecord {
  return Object.freeze(onePixErrorRecordSchema.parse({
    code,
    message,
    retryable: false,
  }));
}
