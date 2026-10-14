import { describe, expect, it } from "vitest";

import {
  batchAdmissionSchema,
  batchCreateInputSchema,
  batchCreateOutputSchema,
  createBatchUseCase,
  type BatchChildExecutionPort,
  type BatchChildOutcome,
  type BatchChildRequest,
  type BatchExecutionObserver,
  type BatchSummaryStore,
  type BatchTaskIdSource,
} from "@onepix/application/batch";
import type { OnePixErrorRecord, TaskId } from "@onepix/domain";

const workflowError: OnePixErrorRecord = {
  code: "WORKFLOW_FAILED",
  message: "Fixture workflow failure",
  retryable: false,
};

const exactConfiguration = {
  n_scenes: 5,
  narration_max_words: 20,
  narration_min_words: 5,
  speech: {
    mode: "direct" as const,
    selection: {
      model_id: "speech-shared",
      profile_id: "provider_profile_01k00000000000000000000002",
      provider_id: "shared-provider",
    },
    speed: 1,
    voice_id: "voice-a",
  },
  text_selection: {
    model_id: "text-shared",
    profile_id: "provider_profile_01k00000000000000000000001",
    provider_id: "shared-provider",
  },
  visual: {
    max_prompt_words: 60,
    min_prompt_words: 30,
    model_id: "visual-shared",
    profile_id: "provider_profile_01k00000000000000000000003",
    provider_id: "shared-provider",
  },
};

function configuration(): {
  n_scenes?: number;
  narration_max_words?: number;
  narration_min_words?: number;
  speech: typeof exactConfiguration.speech;
  text_selection: typeof exactConfiguration.text_selection;
  visual: typeof exactConfiguration.visual;
} {
  return structuredClone(exactConfiguration);
}

function batchInput(topics: string[], titlePrefix?: string) {
  return {
    configuration: configuration(),
    ...(titlePrefix === undefined ? {} : { title_prefix: titlePrefix }),
    schema_version: 2 as const,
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
  it("copies one immutable V2 Text, Speech, and visual selection snapshot into every child", async () => {
    const requests: BatchChildRequest[] = [];
    const input = {
      configuration: structuredClone(exactConfiguration),
      schema_version: 2 as const,
      topics: ["first", "second"],
    };
    const execution = createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        requests.push(request);
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(input, new AbortController().signal);

    input.configuration.text_selection.profile_id =
      "provider_profile_01k00000000000000000000009";
    input.configuration.speech.selection.profile_id =
      "provider_profile_01k00000000000000000000009";
    input.configuration.visual.profile_id =
      "provider_profile_01k00000000000000000000009";
    await execution;

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request).toMatchObject({
        schema_version: 2,
        speech: exactConfiguration.speech,
        text_selection: exactConfiguration.text_selection,
        visual: exactConfiguration.visual,
      });
      expect(Object.isFrozen(request.text_selection)).toBe(true);
      expect(Object.isFrozen(request.speech)).toBe(true);
      expect(Object.isFrozen(request.speech!.selection)).toBe(true);
      expect(Object.isFrozen(request.visual)).toBe(true);
    }
    expect(requests[0]?.text_selection).not.toBe(requests[1]?.text_selection);
    expect(requests[0]?.speech).not.toBe(requests[1]?.speech);
    expect(requests[0]?.visual).not.toBe(requests[1]?.visual);
  });

  it("rejects zero and 101 topics, oversized aggregate text, whitespace topics, and unknown input keys", () => {
    expect(() => batchCreateInputSchema.parse(batchInput([]))).toThrow();
    expect(() => batchCreateInputSchema.parse(batchInput(Array.from({ length: 101 }, () => "topic")))).toThrow();
    expect(() => batchCreateInputSchema.parse(batchInput([" \n "]))).toThrow();
    expect(() => batchCreateInputSchema.parse(batchInput([
      "a".repeat(100_000),
      "b",
    ]))).toThrow();
    expect(() => batchCreateInputSchema.parse({ ...batchInput(["topic"]), unknown: true })).toThrow();
    expect(() => batchCreateInputSchema.parse({
      ...batchInput(["topic"]),
      configuration: {
        ...configuration(),
        text_selection: {
          ...exactConfiguration.text_selection,
          workflow_id: "workflow.text.invalid",
        },
      },
    })).toThrow();
  });

  it("bounds the durable Agent admission independently of generic JSON storage", () => {
    const snapshotId = `provider_snapshot_${"e".repeat(64)}`;
    expect(() => batchAdmissionSchema.parse({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0"],
      input: batchInput(["topic"]),
      provider_snapshot: {
        padding: "x".repeat(3 * 1_024 * 1_024),
        snapshot_id: snapshotId,
      },
      provider_snapshot_id: snapshotId,
      schema_version: 1,
      source: {
        agent_session_id: `agt_${"a".repeat(32)}`,
        approval_id: "approval-size-bound",
        bundle_digest: "b".repeat(64),
        context_digest: "c".repeat(64),
        plan_id: `pln_${"d".repeat(32)}`,
      },
    })).toThrow();
  });

  it("accepts the one and 100 topic boundaries", () => {
    expect(batchCreateInputSchema.parse(batchInput(["only"])).topics).toEqual(["only"]);
    expect(batchCreateInputSchema.parse(batchInput(Array.from({ length: 100 }, (_, index) => `topic ${index}`))).topics)
      .toHaveLength(100);
  });

  it("runs children serially, continues after failure, and preserves order", async () => {
    const active: string[] = [];
    const firstStarted = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    let maxActive = 0;
    const child = fakeBatchChild(async (_taskId, request) => {
      active.push(request.text);
      maxActive = Math.max(maxActive, active.length);
      try {
        if (request.text === "first") {
          firstStarted.resolve();
          await releaseFirst.promise;
        }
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

    const execution = createBatchUseCase({ child, ids, summaries }).execute(
      batchInput(["first", "fixture failure", "third"]),
      new AbortController().signal,
    );
    await firstStarted.promise;
    expect(active).toEqual(["first"]);
    expect(maxActive).toBe(1);
    releaseFirst.resolve();
    const result = await execution;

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

    expect(observed).toMatchObject({ text: "first", visual: { model_id: "visual-shared" } });
    expect(Object.isFrozen(observed)).toBe(true);
    expect(Object.isFrozen(observed?.visual)).toBe(true);
  });

  it("cancels only the active child once and marks every remaining item not_started", async () => {
    const controller = new AbortController();
    const activeStarted = Promise.withResolvers<void>();
    const completion = Promise.withResolvers<void>();
    const cancelled: TaskId[] = [];
    const started: string[] = [];
    const execution = createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, request) => {
          started.push(request.text);
          activeStarted.resolve();
          await completion.promise;
          return { error: { code: "TASK_CANCELLED", message: "Cancelled", retryable: false }, status: "cancelled" };
        },
        async (taskId) => { cancelled.push(taskId); },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second", "third"]), controller.signal);

    await activeStarted.promise;
    controller.abort();
    await Promise.resolve();
    completion.resolve();
    const result = await execution;

    expect(cancelled).toEqual(["task_2"]);
    expect(started).toEqual(["first"]);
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

  it("rejects duplicate batch and started child IDs while accepting not_started null IDs", () => {
    const valid = {
      batch_id: "task_batch",
      counts: { cancelled: 0, failed: 0, not_started: 1, succeeded: 2, total: 3 },
      items: [
        { index: 0, output: standardOutput("first"), status: "succeeded", task_id: "task_first", topic: "first" },
        { index: 1, output: standardOutput("second"), status: "succeeded", task_id: "task_second", topic: "second" },
        { index: 2, status: "not_started", task_id: null, topic: "third" },
      ],
      schema_version: 1 as const,
    };

    expect(batchCreateOutputSchema.parse(valid)).toEqual(valid);
    expect(() => batchCreateOutputSchema.parse({
      ...valid,
      batch_id: "task_first",
    })).toThrow();
    expect(() => batchCreateOutputSchema.parse({
      ...valid,
      items: [valid.items[0], { ...valid.items[1], task_id: "task_first" }, valid.items[2]],
    })).toThrow();
  });

  it("maps throwing batch and child ID sources to one fixed redacted input error", async () => {
    for (const throwAt of [1, 2]) {
      const secret = `Authorization: Bearer id-source-secret-${throwAt}`;
      let calls = 0;
      let childRuns = 0;
      const error = await createBatchUseCase({
        child: fakeBatchChild(async (_taskId, request) => {
          childRuns += 1;
          return { output: standardOutput(request.text), status: "succeeded" };
        }),
        ids: {
          nextTaskId: () => {
            calls += 1;
            if (calls === throwAt) throw { message: secret, token: secret };
            return `task_${calls}`;
          },
        },
        summaries: new RecordingSummaries(),
      }).execute(batchInput(["first"]), new AbortController().signal).catch((reason: unknown) => reason);

      expect(error).toEqual({ code: "INPUT_INVALID", message: "Invalid batch request", retryable: false });
      expect(JSON.stringify(error)).not.toContain(secret);
      expect(childRuns).toBe(0);
    }
  });

  it("does not start or cancel a child when its ID source aborts synchronously", async () => {
    const controller = new AbortController();
    let calls = 0;
    let cancelled = 0;
    let runs = 0;
    const result = await createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, request) => {
          runs += 1;
          return { output: standardOutput(request.text), status: "succeeded" };
        },
        async () => { cancelled += 1; },
      ),
      ids: {
        nextTaskId: () => {
          calls += 1;
          if (calls === 2) controller.abort();
          return `task_${calls}`;
        },
      },
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), controller.signal);

    expect(runs).toBe(0);
    expect(cancelled).toBe(0);
    expect(result.items.map(({ status }) => status)).toEqual(["not_started", "not_started"]);
    expect(result.items.map(({ task_id }) => task_id)).toEqual([null, null]);
  });

  it("records every topic as not_started when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let cancelled = 0;
    let runs = 0;
    const result = await createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, request) => {
          runs += 1;
          return { output: standardOutput(request.text), status: "succeeded" };
        },
        async () => { cancelled += 1; },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), controller.signal);

    expect(runs).toBe(0);
    expect(cancelled).toBe(0);
    expect(result.items.map(({ status }) => status)).toEqual(["not_started", "not_started"]);
  });

  it("preserves a normalized success when abort happens after execution and listener removal", async () => {
    const controller = new AbortController();
    let cancelled = 0;
    const result = await createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, request) => ({ output: standardOutput(request.text), status: "succeeded" }),
        async () => { cancelled += 1; },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first"]), controller.signal);

    controller.abort();
    await Promise.resolve();
    expect(result.items.map(({ status }) => status)).toEqual(["succeeded"]);
    expect(cancelled).toBe(0);
  });

  it("detaches the abort listener after a child throw and after summary storage failure", async () => {
    const childThrowController = new AbortController();
    let childThrowCancels = 0;
    const childThrowResult = await createBatchUseCase({
      child: fakeBatchChild(
        async () => { throw new Error("child failed"); },
        async () => { childThrowCancels += 1; },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first"]), childThrowController.signal);
    childThrowController.abort();

    const storageController = new AbortController();
    let storageCancels = 0;
    const summaries = new RecordingSummaries();
    summaries.failure = new Error("disk full");
    await expect(createBatchUseCase({
      child: fakeBatchChild(
        async (_taskId, request) => ({ output: standardOutput(request.text), status: "succeeded" }),
        async () => { storageCancels += 1; },
      ),
      ids: new FixedIds(),
      summaries,
    }).execute(batchInput(["first"]), storageController.signal)).rejects.toEqual({
      code: "STORAGE_FAILED",
      message: "Batch summary storage failed",
      retryable: false,
    });
    storageController.abort();

    expect(childThrowResult.items.map(({ status }) => status)).toEqual(["failed"]);
    expect(childThrowCancels).toBe(0);
    expect(storageCancels).toBe(0);
  });

  it("keeps each child request isolated when an earlier child attempts nested mutation", async () => {
    const requests: BatchChildRequest[] = [];
    let mutationFailed = false;
    await createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        requests.push(request);
        if (request.text === "first") {
          try {
            const visual = request.visual;
            if (visual !== undefined && "model_id" in visual) {
              visual.model_id = "mutated";
            }
          } catch {
            mutationFailed = true;
          }
        }
        return { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), new AbortController().signal);

    expect(mutationFailed).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toBe(requests[1]);
    expect(requests[1]).toMatchObject({ text: "second", visual: { model_id: "visual-shared" } });
    expect(Object.isFrozen(requests[0])).toBe(true);
    expect(Object.isFrozen(requests[1])).toBe(true);
    expect(Object.isFrozen(requests[1]?.visual)).toBe(true);
  });

  it("finishes an aborted Batch without waiting for a never-settling child cancel", async () => {
    const controller = new AbortController();
    const childStarted = Promise.withResolvers<void>();
    const childCompleted = Promise.withResolvers<BatchChildOutcome>();
    let cancels = 0;
    const execution = createBatchUseCase({
      child: fakeBatchChild(
        async () => {
          childStarted.resolve();
          return childCompleted.promise;
        },
        async () => {
          cancels += 1;
          return new Promise<void>(() => undefined);
        },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), controller.signal);

    await childStarted.promise;
    controller.abort();
    childCompleted.resolve({ output: standardOutput("first"), status: "succeeded" });

    await expect(Promise.race([
      execution,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("Batch waited for cancel")), 50)),
    ])).resolves.toMatchObject({
      items: [{ status: "cancelled" }, { status: "not_started" }],
    });
    expect(cancels).toBe(1);
  });

  it("preserves a settled success when its queued abort runs before another child can start", async () => {
    const controller = new AbortController();
    const firstStarted = Promise.withResolvers<void>();
    const started: string[] = [];
    const cancelled: TaskId[] = [];
    let settleFirst: (() => void) | undefined;
    const execution = createBatchUseCase({
      child: fakeBatchChild(
        (_taskId, request) => {
          started.push(request.text);
          if (request.text === "first") {
            firstStarted.resolve();
            return new Promise<BatchChildOutcome>((resolve) => {
              settleFirst = () => {
                resolve({ output: standardOutput("first"), status: "succeeded" });
                queueMicrotask(() => controller.abort());
              };
            });
          }
          return Promise.resolve({ output: standardOutput(request.text), status: "succeeded" });
        },
        async (taskId) => { cancelled.push(taskId); },
      ),
      ids: new FixedIds(),
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), controller.signal);

    await firstStarted.promise;
    settleFirst?.();
    const result = await execution;

    expect(started).toEqual(["first"]);
    expect(cancelled).toEqual([]);
    expect(result.items.map(({ status }) => status)).toEqual(["succeeded", "not_started"]);
  });

  it("contains synchronous throws and asynchronous rejections from child cancellation", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const cancel of [
        () => { throw new Error("synchronous cancel failure"); },
        async () => { throw new Error("asynchronous cancel failure"); },
      ]) {
        const controller = new AbortController();
        const childStarted = Promise.withResolvers<void>();
        const childCompleted = Promise.withResolvers<BatchChildOutcome>();
        const execution = createBatchUseCase({
          child: fakeBatchChild(
            async () => {
              childStarted.resolve();
              return childCompleted.promise;
            },
            cancel,
          ),
          ids: new FixedIds(),
          summaries: new RecordingSummaries(),
        }).execute(batchInput(["first"]), controller.signal);

        await childStarted.promise;
        expect(() => controller.abort()).not.toThrow();
        childCompleted.resolve({ output: standardOutput("first"), status: "succeeded" });
        await expect(execution).resolves.toMatchObject({ items: [{ status: "cancelled" }] });
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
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

  it("reports normalized Batch progress in exact semantic order", async () => {
    const progress: unknown[] = [];
    const observer: BatchExecutionObserver = {
      itemSettled: (item) => progress.push(["settled", item.index, item.status]),
      itemStarted: (item) => progress.push(["started", item.index, item.task_id]),
      summaryReady: (summary) => progress.push(["summary", summary.items.length]),
    };
    await createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => ({
        output: standardOutput(request.text),
        status: "succeeded",
      })),
      ids: new FixedIds(),
      observer,
      summaries: new RecordingSummaries(),
    }).execute(batchInput(["first", "second"]), new AbortController().signal);

    expect(progress).toEqual([
      ["started", 0, "task_2"],
      ["settled", 0, "succeeded"],
      ["started", 1, "task_3"],
      ["settled", 1, "succeeded"],
      ["summary", 2],
    ]);
  });

  it("contains observer failures without changing execution or persistence", async () => {
    const summaries = new RecordingSummaries();
    const started: string[] = [];
    const throwing = (): never => {
      throw new Error("observer transport unavailable");
    };
    const result = await createBatchUseCase({
      child: fakeBatchChild(async (_taskId, request) => {
        started.push(request.text);
        return request.text === "first"
          ? { error: workflowError, status: "failed" }
          : { output: standardOutput(request.text), status: "succeeded" };
      }),
      ids: new FixedIds(),
      observer: {
        itemSettled: throwing,
        itemStarted: throwing,
        summaryReady: throwing,
      },
      summaries,
    }).execute(batchInput(["first", "second"]), new AbortController().signal);

    expect(started).toEqual(["first", "second"]);
    expect(result.items.map((item) => item.status)).toEqual(["failed", "succeeded"]);
    expect(summaries.saved).toEqual([{ batchId: "task_1", result }]);
  });

  it("reports the complete cancelled summary before a failing save", async () => {
    const controller = new AbortController();
    const childStarted = Promise.withResolvers<void>();
    const childCompleted = Promise.withResolvers<BatchChildOutcome>();
    const summaries = new RecordingSummaries();
    summaries.failure = new Error("disk full");
    let observed: unknown;
    const execution = createBatchUseCase({
      child: fakeBatchChild(async () => {
        childStarted.resolve();
        return childCompleted.promise;
      }),
      ids: new FixedIds(),
      observer: {
        itemSettled: () => undefined,
        itemStarted: () => undefined,
        summaryReady: (summary) => { observed = summary; },
      },
      summaries,
    }).execute(batchInput(["first", "second", "third"]), controller.signal);

    await childStarted.promise;
    controller.abort();
    childCompleted.resolve({
      error: { code: "TASK_CANCELLED", message: "Cancelled", retryable: false },
      status: "cancelled",
    });
    await expect(execution).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect(observed).toMatchObject({
      items: [
        { index: 0, status: "cancelled" },
        { index: 1, status: "not_started" },
        { index: 2, status: "not_started" },
      ],
    });
  });
});
