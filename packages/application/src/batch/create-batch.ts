import { onePixErrorRecordSchema, taskIdSchema, type OnePixErrorRecord, type TaskId } from "@onepix/domain";

import { sanitizeJsonValue } from "../sanitize.js";
import {
  batchCreateInputSchema,
  batchCreateOutputSchema,
  createBatchChildRequest,
  parseBatchError,
  type BatchChildExecutionPort,
  type BatchChildOutcome,
  type BatchCreateInputV1,
  type BatchCreateOutputV1,
  type BatchExecutionObserver,
  type BatchItemV1,
  type BatchSummaryStore,
  type BatchTaskIdSource,
} from "./contracts.js";

const inputError = freezeError("INPUT_INVALID", "Invalid batch request");
const workflowError = freezeError("WORKFLOW_FAILED", "Batch item failed");
const cancelledError = freezeError("TASK_CANCELLED", "Batch item cancelled");
const storageError = freezeError("STORAGE_FAILED", "Batch summary storage failed");

export interface CreateBatchUseCaseDependencies {
  readonly child: BatchChildExecutionPort;
  readonly ids: BatchTaskIdSource;
  readonly observer?: BatchExecutionObserver;
  readonly summaries: BatchSummaryStore;
}

export interface BatchUseCase {
  execute(input: unknown, signal: AbortSignal): Promise<BatchCreateOutputV1>;
}

export function createBatchUseCase(dependencies: CreateBatchUseCaseDependencies): BatchUseCase {
  return new SerialBatchUseCase(dependencies);
}

class SerialBatchUseCase implements BatchUseCase {
  readonly #child: BatchChildExecutionPort;
  readonly #ids: BatchTaskIdSource;
  readonly #observer: BatchExecutionObserver | undefined;
  readonly #summaries: BatchSummaryStore;

  constructor(dependencies: CreateBatchUseCaseDependencies) {
    this.#child = dependencies.child;
    this.#ids = dependencies.ids;
    this.#observer = dependencies.observer;
    this.#summaries = dependencies.summaries;
  }

  async execute(value: unknown, signal: AbortSignal): Promise<BatchCreateOutputV1> {
    const input = parseInput(value);
    const batchId = nextDistinctTaskId(this.#ids, new Set());
    const allocatedIds = new Set<TaskId>([batchId]);
    const items: BatchItemV1[] = [];
    let activeTaskId: TaskId | undefined;
    let activeCancellationRequested = false;
    let cancelCalled = false;

    const cancelActiveChild = (): void => {
      if (activeTaskId === undefined || cancelCalled) return;
      cancelCalled = true;
      activeCancellationRequested = true;
      try {
        void this.#child.cancel(activeTaskId).catch(() => undefined);
      } catch {
        // Cancellation is best effort and must not escape the abort listener.
      }
    };
    signal.addEventListener("abort", cancelActiveChild, { once: true });

    try {
      for (const [index, topic] of input.topics.entries()) {
        if (signal.aborted) {
          appendNotStarted(items, input, index);
          break;
        }
        const taskId = nextDistinctTaskId(this.#ids, allocatedIds);
        if (signal.aborted) {
          appendNotStarted(items, input, index);
          break;
        }
        activeTaskId = taskId;
        activeCancellationRequested = false;
        notify(this.#observer, (observer) =>
          observer.itemStarted({ index, task_id: taskId }));
        let outcome: BatchChildOutcome;
        try {
          outcome = await this.#child.run(
            taskId,
            deepFreeze(createBatchChildRequest(input.configuration, topic, input.title_prefix)),
            signal,
          );
        } catch {
          outcome = { error: workflowError, status: "failed" };
        }
        const cancellationRequested = activeCancellationRequested;
        activeTaskId = undefined;
        const item = normalizeBatchOutcome(
          index,
          topic,
          taskId,
          outcome,
          cancellationRequested,
        );
        items.push(item);
        notify(this.#observer, (observer) => observer.itemSettled(item));
        await Promise.resolve();
        if (cancellationRequested || outcome.status === "cancelled" || signal.aborted) {
          appendNotStarted(items, input, index + 1);
          break;
        }
      }
    } finally {
      signal.removeEventListener("abort", cancelActiveChild);
    }

    const result = parseOutput({
      batch_id: batchId,
      counts: countItems(items),
      items,
      schema_version: 1,
    });
    notify(this.#observer, (observer) => observer.summaryReady(result));
    try {
      await this.#summaries.save(batchId, result);
    } catch {
      throw storageError;
    }
    return result;
  }

}

function notify(
  observer: BatchExecutionObserver | undefined,
  operation: (observer: BatchExecutionObserver) => void,
): void {
  if (observer === undefined) return;
  try {
    operation(observer);
  } catch {
    // Progress transport is observational and cannot alter Batch semantics.
  }
}

function parseInput(value: unknown): BatchCreateInputV1 {
  const parsed = batchCreateInputSchema.safeParse(value);
  if (!parsed.success) throw inputError;
  return deepFreeze(parsed.data);
}

function parseOutput(value: unknown): BatchCreateOutputV1 {
  const parsed = batchCreateOutputSchema.safeParse(value);
  if (!parsed.success) throw workflowError;
  return deepFreeze(parsed.data);
}

function nextDistinctTaskId(source: BatchTaskIdSource, allocated: Set<TaskId>): TaskId {
  let candidate: unknown;
  try {
    candidate = source.nextTaskId();
  } catch {
    throw inputError;
  }
  const parsed = taskIdSchema.safeParse(candidate);
  if (!parsed.success || allocated.has(parsed.data)) throw inputError;
  allocated.add(parsed.data);
  return parsed.data;
}

function normalizeBatchOutcome(
  index: number,
  topic: string,
  taskId: TaskId,
  outcome: BatchChildOutcome,
  cancellationRequested: boolean,
): BatchItemV1 {
  if (cancellationRequested) {
    return {
      error: cancelledError,
      index,
      status: "cancelled",
      task_id: taskId,
      topic,
    };
  }
  if (outcome.status === "succeeded") {
    return {
      index,
      output: sanitizeJsonValue(outcome.output),
      status: "succeeded",
      task_id: taskId,
      topic,
    };
  }
  if (outcome.status === "cancelled") {
    return {
      error: parseBatchError(sanitizeJsonValue(outcome.error), cancelledError),
      index,
      status: "cancelled",
      task_id: taskId,
      topic,
    };
  }
  if (outcome.status === "failed") {
    return {
      error: parseBatchError(sanitizeJsonValue(outcome.error), workflowError),
      index,
      status: "failed",
      task_id: taskId,
      topic,
    };
  }
  throw workflowError;
}

function appendNotStarted(items: BatchItemV1[], input: BatchCreateInputV1, start: number): void {
  for (let index = start; index < input.topics.length; index += 1) {
    const topic = input.topics[index];
    if (topic === undefined) continue;
    items.push({ index, status: "not_started", task_id: null, topic });
  }
}

function countItems(items: readonly BatchItemV1[]) {
  const counts = { cancelled: 0, failed: 0, not_started: 0, succeeded: 0, total: items.length };
  for (const item of items) counts[item.status] += 1;
  return counts;
}

function freezeError(code: OnePixErrorRecord["code"], message: string): OnePixErrorRecord {
  return Object.freeze(onePixErrorRecordSchema.parse({ code, message, retryable: false }));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
