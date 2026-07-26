import { describe, expect, it } from "vitest";

import {
  batchCreateInputSchema,
  batchCreateOutputSchema,
  createBatchUseCase,
  type BatchChildExecutionPort,
  type BatchChildRequest,
  type BatchSummaryStore,
  type BatchTaskIdSource,
} from "@onepix/application/batch";
import type { OnePixErrorRecord, TaskId } from "@onepix/domain";

const workflowError: OnePixErrorRecord = {
  code: "WORKFLOW_FAILED",
  message: "Fixture workflow failure",
  retryable: false,
};

function configuration(): {
  n_scenes?: number;
  narration_max_words?: number;
  narration_min_words?: number;
  visual: { model_id: string; provider_id: string };
} {
  return {
    n_scenes: 5,
    narration_max_words: 20,
    narration_min_words: 5,
    visual: { model_id: "flux-1-dev", provider_id: "runninghub" },
  };
}

function batchInput(topics: string[], titlePrefix?: string) {
  return {
    configuration: configuration(),
    ...(titlePrefix === undefined ? {} : { title_prefix: titlePrefix }),
    schema_version: 1 as const,
    topics,
  };
}

function standardOutput(topic: string) {
  return { schema_version: 1, topic };
}

class FixedIds implements BatchTaskIdSource {
  #next = 0;

  nextTaskId(): TaskId {
    this.#next += 1;
    return `task_${this.#next}`;
  }
}

class RecordingSummaries implements BatchSummaryStore {
  readonly saved: Array<{ batchId: TaskId; result: unknown }> = [];
  failure: unknown;

  async save(batchId: TaskId, result: unknown): Promise<void> {
    this.saved.push({ batchId, result });
    if (this.failure !== undefined) throw this.failure;
  }
}

function fakeBatchChild(
  run: BatchChildExecutionPort["run"],
  cancel: BatchChildExecutionPort["cancel"] = async () => undefined,
): BatchChildExecutionPort {
  return { cancel, run };
}

describe("serial Batch creation", () => {
  it("rejects zero and 101 topics, whitespace topics, and unknown input keys", () => {
    expect(() => batchCreateInputSchema.parse(batchInput([]))).toThrow();
    expect(() => batchCreateInputSchema.parse(batchInput(Array.from({ length: 101 }, () => "topic")))).toThrow();
    expect(() => batchCreateInputSchema.parse(batchInput([" \n "]))).toThrow();
    expect(() => batchCreateInputSchema.parse({ ...batchInput(["topic"]), unknown: true })).toThrow();
  });

  it("accepts the one and 100 topic boundaries", () => {
    expect(batchCreateInputSchema.parse(batchInput(["only"])).topics).toEqual(["only"]);
    expect(batchCreateInputSchema.parse(batchInput(Array.from({ length: 100 }, (_, index) => `topic ${index}`))).topics)
      .toHaveLength(100);
  });

  it("runs children serially, continues after failure, and preserves order", async () => {
    const active: string[] = [];
    let maxActive = 0;
    const child = fakeBatchChild(async (_taskId, request) => {
      active.push(request.text);
      maxActive = Math.max(maxActive, active.length);
      try {
        if (request.text === "fixture failure") {
          return { error: workflowError, status: "failed" };
        }
        return { output: standardOutput(request.text), status: "succeeded" };
      } finally {
        active.pop();
      }
    });
    const ids = new FixedIds();
    const summaries = new RecordingSummaries();

    const result = await createBatchUseCase({ child, ids, summaries }).execute(
      batchInput(["first", "fixture failure", "third"]),
      new AbortController().signal,
    );

    expect(maxActive).toBe(1);
    expect(result.items.map(({ status }) => status)).toEqual(["succeeded", "failed", "succeeded"]);
    expect(result.items.map(({ index }) => index)).toEqual([0, 1, 2]);
    expect(result.counts).toEqual({ cancelled: 0, failed: 1, not_started: 0, succeeded: 2, total: 3 });
    expect(summaries.saved).toHaveLength(1);
  });

  it("uses title prefix formatting and distinct strict task IDs", async () => {
    const requests: Array<{ taskId: TaskId; request: BatchChildRequest }> = [];
    const result = await createBatchUseCase({
      child: fakeBatchChild(async (taskId, request) => {
        requests.push({ taskId, request });
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"], "Series"), new AbortController().signal);

    expect(requests.map(({ request }) => request.title)).toEqual(["Series - first", "Series - second"]);
    expect(requests.map(({ taskId }) => taskId)).toEqual(["task_2", "task_3"]);
    expect(result.batch_id).toBe("task_1");
    expect(new Set(result.items.map((item) => item.task_id)).size).toBe(2);
  });

  it("uses a topic as the title when no prefix exists", async () => {
    const titles: string[] = [];
    await createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        titles.push(request.title ?? "");
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["topic title"]), new AbortController().signal);

    expect(titles).toEqual(["topic title"]);
  });

  it("deep-freezes one input snapshot before an awaited child can observe caller mutation", async () => {
    const input = batchInput(["first"]);
    let observed: BatchChildRequest | undefined;
    const completion = Promise.withResolvers<void>();
    const execution = createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        await completion.promise;
        observed = request;
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(input, new AbortController().signal);

    input.configuration.visual.model_id = "mutated";
    input.topics[0] = "mutated topic";
    completion.resolve();
    await execution;

    expect(observed).toMatchObject({ text: "first", visual: { model_id: "flux-1-dev" } });
    expect(Object.isFrozen(observed)).toBe(true);
    expect(Object.isFrozen(observed?.visual)).toBe(true);
  });

  it("cancels only the active child once and marks every remaining item not_started", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const completion = Promise.withResolvers<void>();
    const cancelled: TaskId[] = [];
    const execution = createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, _request) => {
          started.resolve();
          await completion.promise;
          return { error: { code: "TASK_CANCELLED", message: "Cancelled", retryable: false }, status: "cancelled" };
        },
        async (taskId) => { cancelled.push(taskId); },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second", "third"]), controller.signal);

    await started.promise;
    controller.abort();
    await Promise.resolve();
    completion.resolve();
    const result = await execution;

    expect(cancelled).toEqual(["task_2"]);
    expect(result.items.map(({ status }) => status)).toEqual(["cancelled", "not_started", "not_started"]);
    expect(result.items.slice(1).every((item) => item.task_id === null)).toBe(true);
    expect(result.counts).toEqual({ cancelled: 1, failed: 0, not_started: 2, succeeded: 0, total: 3 });
  });

  it("normalizes redacted child errors and enforces output count invariants", async () => {
    const result = await createBatchUseCase({
      child: fakeBatchChild(async () => ({
        error: {
          code: "WORKFLOW_FAILED",
          message: "Authorization: Bearer direct-use-case-secret",
          retryable: false,
        },
        status: "failed",
      })),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first"]), new AbortController().signal);

    expect(result.items[0]).toMatchObject({
      error: { code: "WORKFLOW_FAILED", message: "Authorization: [REDACTED]", retryable: false },
      status: "failed",
    });
    expect(batchCreateOutputSchema.parse(result)).toEqual(result);
    expect(() => batchCreateOutputSchema.parse({
      ...result,
      counts: { ...result.counts, total: 2 },
    })).toThrow();
  });

  it("maps summary storage failure without rewriting completed child outcomes", async () => {
    const summaries = new RecordingSummaries();
    summaries.failure = new Error("disk full");
    let childRuns = 0;
    const useCase = createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        childRuns += 1;
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries,
    });

    await expect(useCase.execute(batchInput(["first"]), new AbortController().signal)).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Batch summary storage failed",
      retryable: false,
    });
    expect(childRuns).toBe(1);
    expect(summaries.saved[0]?.result).toMatchObject({
      items: [{ status: "succeeded" }],
      counts: { cancelled: 0, failed: 0, not_started: 0, succeeded: 1, total: 1 },
    });
  });
});
