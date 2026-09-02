import type {
  EventJournalPort,
  PipelineExecutionObserver,
  PipelineExecutionOutcome,
  PipelineExecutionPort,
  TaskCompletionPort,
  TaskEventPublisherPort,
  TaskStore,
} from "@onepix/application";
import { DefaultTaskCoordinator } from "@onepix/application";
import type {
  PipelineRequestV1,
  ProviderInvocationScope,
  TaskEventPayloadV1,
  TaskEventRecordV1,
  TaskId,
  TaskRunV1,
} from "@onepix/domain";
import { describe, expect, test } from "vitest";

const TASK_ID = "task_coordinator" as const;
const NOW = "2026-07-16T01:02:03.000Z";
const REQUEST: PipelineRequestV1 = {
  input: { files: ["/media/clip.mov"] },
  pipeline_id: "asset-based",
  pipeline_version: "1.0.0",
  schema_version: 1,
};

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function pipelinePayload(
  type: "pipeline.started" | "pipeline.completed" | "pipeline.cancelled" | "pipeline.failed",
): TaskEventPayloadV1 {
  if (type === "pipeline.failed" || type === "pipeline.cancelled") {
    return {
      event: {
        error: {
          code: type === "pipeline.failed" ? "WORKFLOW_FAILED" : "TASK_CANCELLED",
          message: type === "pipeline.failed" ? "Task execution failed" : "Task cancelled",
          retryable: false,
        },
        schema_version: 1,
        sequence: 1,
        timestamp: NOW,
        type,
      },
      kind: "pipeline",
    };
  }
  return type === "pipeline.started"
    ? {
        event: {
          pipeline_id: REQUEST.pipeline_id,
          pipeline_version: REQUEST.pipeline_version,
          schema_version: 1,
          sequence: 0,
          timestamp: NOW,
          type,
        },
        kind: "pipeline",
      }
    : {
        event: {
          output: { artifact: "done" },
          schema_version: 1,
          sequence: 1,
          timestamp: NOW,
          type,
        },
        kind: "pipeline",
      };
}

function persisted(taskId: TaskId, payload: TaskEventPayloadV1, journalSequence: number): TaskEventRecordV1 {
  return {
    ...payload,
    journal_sequence: journalSequence,
    schema_version: 1,
    task_id: taskId,
  } as TaskEventRecordV1;
}

class FakeTaskStore implements TaskStore {
  readonly runs = new Map<TaskId, TaskRunV1>();
  readonly saved: TaskRunV1[] = [];
  readonly effects: string[];
  readonly beforeSaveRun: ((run: TaskRunV1) => Promise<void>) | undefined;
  interrupted: readonly TaskId[] = [];

  constructor(effects: string[], beforeSaveRun?: (run: TaskRunV1) => Promise<void>) {
    this.effects = effects;
    this.beforeSaveRun = beforeSaveRun;
  }

  async loadMetadata(): Promise<undefined> { return undefined; }
  async loadStoryboard(): Promise<undefined> { return undefined; }
  async saveMetadata(): Promise<void> {}
  async saveStoryboard(): Promise<void> {}
  async saveConfigSnapshot(): Promise<void> {}

  async loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined> {
    return this.runs.get(taskId);
  }

  async listInterrupted(): Promise<readonly TaskId[]> {
    return [...this.runs.values()]
      .filter((run) => run.status === "interrupted")
      .map((run) => run.task_id)
      .sort();
  }

  async saveRun(run: TaskRunV1): Promise<void> {
    if (this.beforeSaveRun !== undefined) await this.beforeSaveRun(run);
    this.effects.push(`save:${run.status}`);
    this.saved.push(run);
    this.runs.set(run.task_id, run);
  }

  async markUnfinishedInterrupted(): Promise<readonly TaskId[]> {
    this.effects.push("interrupt-persisted");
    return this.interrupted;
  }
}

class FakeExecution implements PipelineExecutionPort {
  readonly cancelled: TaskId[] = [];
  readonly starts: Array<{
    observer: PipelineExecutionObserver;
    providerInvocationScope: ProviderInvocationScope;
    request: PipelineRequestV1;
    taskId: TaskId;
  }> = [];
  readonly resumes: Array<{ observer: PipelineExecutionObserver; taskId: TaskId }> = [];
  readonly effects: string[];
  startImplementation: (
    taskId: TaskId,
    request: PipelineRequestV1,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
  ) => Promise<PipelineExecutionOutcome> = async () => ({ status: "completed", output: null });
  resumeImplementation: (
    taskId: TaskId,
    observer: PipelineExecutionObserver,
  ) => Promise<PipelineExecutionOutcome> = async () => ({ status: "completed", output: null });

  constructor(effects: string[]) {
    this.effects = effects;
  }

  async start(
    taskId: TaskId,
    request: PipelineRequestV1,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    this.effects.push("execute:start");
    this.starts.push({ observer, providerInvocationScope, request, taskId });
    return this.startImplementation(
      taskId,
      request,
      providerInvocationScope,
      observer,
    );
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.effects.push(`cancel:${taskId}`);
    this.cancelled.push(taskId);
  }

  async resume(taskId: TaskId, observer: PipelineExecutionObserver): Promise<PipelineExecutionOutcome> {
    this.effects.push("execute:resume");
    this.resumes.push({ observer, taskId });
    return this.resumeImplementation(taskId, observer);
  }
}

function createHarness(options: {
  readonly beforeAppend?: (payload: TaskEventPayloadV1) => Promise<void>;
  readonly beforeSaveRun?: (run: TaskRunV1) => Promise<void>;
  readonly completion?: TaskCompletionPort;
  readonly effects?: string[];
} = {}) {
  const effects = options.effects ?? [];
  const taskStore = new FakeTaskStore(effects, options.beforeSaveRun);
  const execution = new FakeExecution(effects);
  const published: TaskEventRecordV1[] = [];
  const publishedRunStatuses: Array<TaskRunV1["status"] | undefined> = [];
  let nextSequence = 0;
  const eventJournal: EventJournalPort = {
    append: async (taskId, payload) => {
      await options.beforeAppend?.(payload);
      effects.push(`append:${payload.kind}`);
      return persisted(taskId, payload, nextSequence++);
    },
    read: async () => [],
  };
  const publisher: TaskEventPublisherPort = {
    publish: async (record) => {
      effects.push(`publish:${record.kind}`);
      publishedRunStatuses.push((await taskStore.loadRun(record.task_id))?.status);
      published.push(record);
    },
  };
  const coordinator = new DefaultTaskCoordinator({
    clock: { now: () => new Date(NOW) },
    ...(options.completion === undefined ? {} : { completion: options.completion }),
    eventJournal,
    execution,
    publisher,
    taskStore,
  });
  return {
    coordinator,
    effects,
    eventJournal,
    execution,
    published,
    publishedRunStatuses,
    taskStore,
  };
}

describe("DefaultTaskCoordinator", () => {
  test("separates durable Task admission from background Pipeline completion", async () => {
    const harness = createHarness();
    const outcome = deferred<PipelineExecutionOutcome>();
    harness.execution.startImplementation = () => outcome.promise;

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST, {
      provider_invocation_scope: "agent-interactive",
    });

    await expect(operation.accepted).resolves.toBeUndefined();
    expect(harness.taskStore.saved[0]).toMatchObject({
      provider_invocation_scope: "agent-interactive",
      status: "running",
    });
    let completed = false;
    void operation.completion.then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);

    outcome.resolve({ status: "completed", output: null });
    await expect(operation.completion).resolves.toBeUndefined();
  });

  test("rejects Task admission when the running record is not durable", async () => {
    const harness = createHarness();
    const failure = new Error("running record unavailable");
    harness.taskStore.saveRun = async () => { throw failure; };

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);

    await expect(operation.accepted).rejects.toBe(failure);
    await expect(operation.completion).rejects.toBe(failure);
    expect(harness.execution.starts).toEqual([]);
  });

  test("persists Direct admission by default and exact Agent admission when trusted", async () => {
    const direct = createHarness();
    await direct.coordinator.start(TASK_ID, REQUEST);
    expect(direct.taskStore.saved[0]).toMatchObject({
      provider_invocation_scope: "direct",
    });
    expect(direct.execution.starts[0]?.providerInvocationScope).toBe("direct");

    const agent = createHarness();
    await agent.coordinator.start(
      "task_agent_scope" as TaskId,
      REQUEST,
      { provider_invocation_scope: "agent-interactive" },
    );
    expect(agent.taskStore.saved[0]).toMatchObject({
      provider_invocation_scope: "agent-interactive",
    });
    expect(agent.execution.starts[0]?.providerInvocationScope)
      .toBe("agent-interactive");
  });

  test("finalizes once and persists completion before publishing the buffered terminal event", async () => {
    const effects: string[] = [];
    const harness = createHarness({
      completion: {
        async complete(taskId) {
          effects.push(`complete:${taskId}`);
        },
      },
      effects,
    });
    harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.started"));
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: { artifact: "done" } };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(harness.execution.starts[0]).toMatchObject({ request: REQUEST, taskId: TASK_ID });
    expect(effects).toEqual([
      "save:running",
      "execute:start",
      "append:pipeline",
      "publish:pipeline",
      `complete:${TASK_ID}`,
      "save:completed",
      "append:pipeline",
      "publish:pipeline",
    ]);
    expect(harness.published.map(({ journal_sequence }) => journal_sequence)).toEqual([0, 1]);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "completed"]);
  });

  test("turns output finalization failure into one sequenced failed terminal state", async () => {
    const completionCalls: TaskId[] = [];
    const harness = createHarness({
      completion: {
        async complete(taskId) {
          completionCalls.push(taskId);
          throw new Error("/private/project/secret");
        },
      },
    });
    harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: { artifact: "done" } };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(completionCalls).toEqual([TASK_ID]);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "failed"]);
    expect(harness.published).toHaveLength(1);
    expect(harness.published[0]).toMatchObject({
      event: {
        error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
        sequence: 2,
        type: "pipeline.failed",
      },
      kind: "pipeline",
    });
    expect(JSON.stringify(harness.published)).not.toContain("/private/project/secret");
  });

  test("persists the safe diagnostic from an execution-emitted failed terminal", async () => {
    const harness = createHarness();
    const providerFailure = {
      code: "PROVIDER_TRANSIENT" as const,
      message: "Text provider is temporarily unavailable",
      retryable: true,
    };
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerScope,
      observer,
    ) => {
      await observer.onEvent({
        event: {
          error: providerFailure,
          schema_version: 1,
          sequence: 0,
          timestamp: NOW,
          type: "pipeline.failed",
        },
        kind: "pipeline",
      });
      return { error: providerFailure, status: "failed" };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(harness.taskStore.saved.at(-1)).toMatchObject({
      error: providerFailure,
      status: "failed",
    });
    expect(harness.publishedRunStatuses).toEqual(["failed"]);
  });

  test("claims a synthesized failure before its terminal save can overlap cancel", async () => {
    const failedSaveStarted = deferred<void>();
    const releaseFailedSave = deferred<void>();
    const harness = createHarness({
      beforeSaveRun: async (run) => {
        if (run.status !== "failed") return;
        failedSaveStarted.resolve(undefined);
        await releaseFailedSave.promise;
      },
    });
    harness.execution.startImplementation = async () => ({
      error: {
        code: "WORKFLOW_FAILED",
        message: "Task execution failed",
        retryable: false,
      },
      status: "failed",
    });

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    await operation.accepted;
    await failedSaveStarted.promise;

    let cancellationSettled = false;
    const cancelling = harness.coordinator.cancel(TASK_ID).then(() => {
      cancellationSettled = true;
    });
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);
    releaseFailedSave.resolve(undefined);

    await expect(cancelling).resolves.toBeUndefined();
    await expect(operation.completion).resolves.toBeUndefined();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "failed",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.failed"]);
    expect(harness.publishedRunStatuses).toEqual(["failed"]);
  });

  test("retries cancellation when a concurrent synthesized failure cannot be saved", async () => {
    const failedSaveStarted = deferred<void>();
    const releaseFailedSave = deferred<void>();
    const saveFailure = new Error("failed terminal save failed");
    const harness = createHarness({
      beforeSaveRun: async (run) => {
        if (run.status !== "failed") return;
        failedSaveStarted.resolve(undefined);
        await releaseFailedSave.promise;
        throw saveFailure;
      },
    });
    harness.execution.startImplementation = async () => ({
      error: {
        code: "WORKFLOW_FAILED",
        message: "Task execution failed",
        retryable: false,
      },
      status: "failed",
    });

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    const completion = operation.completion.catch((error: unknown) => error);
    await operation.accepted;
    await failedSaveStarted.promise;
    let cancellationSettled = false;
    const cancelling = harness.coordinator.cancel(TASK_ID).then(() => {
      cancellationSettled = true;
    });
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);

    releaseFailedSave.resolve(undefined);

    await expect(completion).resolves.toBe(saveFailure);
    await expect(cancelling).resolves.toBeUndefined();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "cancelled",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.cancelled"]);
  });

  test("keeps a synthesized failed terminal authoritative while its publication overlaps cancel", async () => {
    const failedAppendStarted = deferred<void>();
    const releaseFailedAppend = deferred<void>();
    const harness = createHarness({
      beforeAppend: async (payload) => {
        if (payload.kind !== "pipeline" || payload.event.type !== "pipeline.failed") return;
        failedAppendStarted.resolve(undefined);
        await releaseFailedAppend.promise;
      },
      completion: {
        async complete() {
          throw new Error("native completion failed");
        },
      },
    });
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerScope,
      observer,
    ) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { output: null, status: "completed" };
    };

    const starting = harness.coordinator.start(TASK_ID, REQUEST);
    await failedAppendStarted.promise;
    await harness.coordinator.cancel(TASK_ID);
    releaseFailedAppend.resolve(undefined);
    await starting;

    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "failed",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.failed"]);
    expect(harness.publishedRunStatuses).toEqual(["failed"]);
  });

  test("claims an execution-emitted failed terminal before a concurrent cancel can append", async () => {
    const failedAppendStarted = deferred<void>();
    const releaseFailedAppend = deferred<void>();
    const harness = createHarness({
      beforeAppend: async (payload) => {
        if (payload.kind !== "pipeline" || payload.event.type !== "pipeline.failed") return;
        failedAppendStarted.resolve(undefined);
        await releaseFailedAppend.promise;
      },
    });
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerScope,
      observer,
    ) => {
      const failed = pipelinePayload("pipeline.failed");
      if (failed.kind !== "pipeline" || failed.event.type !== "pipeline.failed") {
        throw new Error("failed fixture is invalid");
      }
      await observer.onEvent(failed);
      return { error: failed.event.error, status: "failed" };
    };

    const starting = harness.coordinator.start(TASK_ID, REQUEST);
    await failedAppendStarted.promise;
    let cancellationSettled = false;
    const cancelling = harness.coordinator.cancel(TASK_ID).then(() => {
      cancellationSettled = true;
    });
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);
    releaseFailedAppend.resolve(undefined);
    await expect(cancelling).resolves.toBeUndefined();
    await starting;

    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "failed",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.failed"]);
    expect(harness.publishedRunStatuses).toEqual(["failed"]);
  });

  test("waits for a claimed cancellation before synthesizing a returned failure", async () => {
    const cancelAppendStarted = deferred<void>();
    const releaseCancelAppend = deferred<void>();
    const outcome = deferred<PipelineExecutionOutcome>();
    const harness = createHarness({
      beforeAppend: async (payload) => {
        if (payload.kind !== "pipeline" || payload.event.type !== "pipeline.cancelled") return;
        cancelAppendStarted.resolve(undefined);
        await releaseCancelAppend.promise;
      },
    });
    harness.execution.startImplementation = async () => outcome.promise;

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    await operation.accepted;
    const cancelling = harness.coordinator.cancel(TASK_ID);
    await cancelAppendStarted.promise;
    outcome.resolve({
      error: {
        code: "WORKFLOW_FAILED",
        message: "Task execution failed",
        retryable: false,
      },
      status: "failed",
    });
    await Promise.resolve();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running"]);
    releaseCancelAppend.resolve(undefined);

    await expect(cancelling).resolves.toBeUndefined();
    await expect(operation.completion).resolves.toBeUndefined();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "cancelled",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.cancelled"]);
    expect(harness.publishedRunStatuses).toEqual(["cancelled"]);
  });

  test("never finalizes failed or cancelled execution", async () => {
    const completionCalls: TaskId[] = [];
    for (const status of ["failed", "cancelled"] as const) {
      const harness = createHarness({
        completion: {
          async complete(taskId) {
            completionCalls.push(taskId);
          },
        },
      });
      harness.execution.startImplementation = async () => ({
        error: {
          code: status === "failed" ? "WORKFLOW_FAILED" : "TASK_CANCELLED",
          message: status === "failed" ? "Task execution failed" : "Task cancelled",
          retryable: false,
        },
        status,
      });

      await harness.coordinator.start(TASK_ID, REQUEST);
    }

    expect(completionCalls).toEqual([]);
  });

  test("fails closed when execution swallows a duplicate completed-event rejection", async () => {
    const completionCalls: TaskId[] = [];
    const harness = createHarness({
      completion: {
        async complete(taskId) {
          completionCalls.push(taskId);
        },
      },
    });
    harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      await observer.onEvent(pipelinePayload("pipeline.completed")).catch(() => undefined);
      return { status: "completed", output: { artifact: "done" } };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(completionCalls).toEqual([]);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "failed"]);
    expect(harness.published).toHaveLength(1);
    expect(harness.published[0]).toMatchObject({
      event: { sequence: 2, type: "pipeline.failed" },
    });
  });

  test.each([
    ["pipeline.failed", "pipeline.failed"],
    ["pipeline.cancelled", "pipeline.cancelled"],
    ["pipeline.failed", "pipeline.cancelled"],
    ["pipeline.cancelled", "pipeline.failed"],
  ] as const)("rejects a second terminal event after %s then %s", async (first, second) => {
    const harness = createHarness();
    harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
      await observer.onEvent(pipelinePayload(first));
      await observer.onEvent({
        ...pipelinePayload(second),
        event: { ...pipelinePayload(second).event, sequence: 2 },
      } as TaskEventPayloadV1).catch(() => undefined);
      return {
        error: first === "pipeline.failed"
          ? { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false }
          : { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false },
        status: first === "pipeline.failed" ? "failed" : "cancelled",
      };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(harness.published.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual([first]);
    expect(harness.taskStore.saved.at(-1)?.status)
      .toBe(first === "pipeline.failed" ? "failed" : "cancelled");
  });

  test("fails completed execution that emits no completed terminal event", async () => {
    const completionCalls: TaskId[] = [];
    const harness = createHarness({
      completion: { async complete(taskId) { completionCalls.push(taskId); } },
    });
    harness.execution.startImplementation = async () => ({ status: "completed", output: null });

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(completionCalls).toEqual([]);
    expect(harness.taskStore.saved.at(-1)?.status).toBe("failed");
    expect(harness.published).toEqual([
      expect.objectContaining({ event: expect.objectContaining({ sequence: 0, type: "pipeline.failed" }) }),
    ]);
  });

  test.each(["failed", "cancelled"] as const)(
    "rejects a buffered completed event followed by a %s execution outcome",
    async (status) => {
      const completionCalls: TaskId[] = [];
      const harness = createHarness({
        completion: { async complete(taskId) { completionCalls.push(taskId); } },
      });
      harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
        await observer.onEvent(pipelinePayload("pipeline.completed"));
        return {
          error: status === "failed"
            ? { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false }
            : { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false },
          status,
        };
      };

      await harness.coordinator.start(TASK_ID, REQUEST);

      expect(completionCalls).toEqual([]);
      expect(harness.taskStore.saved.map(({ status: savedStatus }) => savedStatus))
        .toEqual(["running", "failed"]);
      expect(harness.published.map((record) =>
        record.kind === "pipeline" ? record.event.type : "trace"
      )).toEqual(["pipeline.failed"]);
      expect(harness.published[0]).toMatchObject({
        event: { sequence: 2, type: "pipeline.failed" },
      });
    },
  );

  test.each(["pipeline.failed", "pipeline.cancelled"] as const)(
    "keeps durable %s terminal state when subscriber publication rejects",
    async (terminalType) => {
      const effects: string[] = [];
      const taskStore = new FakeTaskStore(effects);
      const execution = new FakeExecution(effects);
      const journaled: TaskEventRecordV1[] = [];
      const attempted: TaskEventRecordV1[] = [];
      const coordinator = new DefaultTaskCoordinator({
        clock: { now: () => new Date(NOW) },
        eventJournal: {
          async append(taskId, payload) {
            effects.push(`append:${payload.kind}`);
            const record = persisted(taskId, payload, journaled.length);
            journaled.push(record);
            return record;
          },
          async read() { return journaled; },
        },
        execution,
        publisher: {
          async publish(record) {
            attempted.push(record);
            effects.push(`publish:${record.kind}`);
            throw new Error("subscriber unavailable");
          },
        },
        taskStore,
      });
      execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
        await observer.onEvent(pipelinePayload(terminalType));
        return {
          error: terminalType === "pipeline.failed"
            ? { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false }
            : { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false },
          status: terminalType === "pipeline.failed" ? "failed" : "cancelled",
        };
      };

      await coordinator.start(TASK_ID, REQUEST);

      expect(journaled.map((record) =>
        record.kind === "pipeline" ? record.event.type : "trace"
      )).toEqual([terminalType]);
      expect(attempted.map((record) =>
        record.kind === "pipeline" ? record.event.type : "trace"
      )).toEqual([terminalType]);
      expect(taskStore.saved.at(-1)?.status)
        .toBe(terminalType === "pipeline.failed" ? "failed" : "cancelled");
    },
  );

  test("persists failed when failed-terminal journal append itself rejects", async () => {
    const harness = createHarness();
    const coordinator = new DefaultTaskCoordinator({
      clock: { now: () => new Date(NOW) },
      eventJournal: {
        async append() { throw new Error("journal unavailable"); },
        async read() { return []; },
      },
      execution: harness.execution,
      publisher: { async publish() { throw new Error("must not publish"); } },
      taskStore: harness.taskStore,
    });
    harness.execution.startImplementation = async () => ({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      status: "failed",
    });

    await expect(coordinator.start(TASK_ID, REQUEST)).rejects.toThrow("journal unavailable");
    expect(harness.taskStore.saved.at(-1)?.status).toBe("failed");
  });

  test("rejects a duplicate active task ID without a second execution", async () => {
    const harness = createHarness();
    const outcome = deferred<PipelineExecutionOutcome>();
    harness.execution.startImplementation = () => outcome.promise;

    const first = harness.coordinator.start(TASK_ID, REQUEST);
    await Promise.resolve();
    await expect(harness.coordinator.start(TASK_ID, REQUEST)).rejects.toMatchObject({
      code: "INPUT_INVALID",
      retryable: false,
    });
    expect(harness.execution.starts).toHaveLength(1);
    outcome.resolve({ status: "completed", output: null });
    await first;
  });

  test("cancels only the requested task", async () => {
    const harness = createHarness();
    await harness.coordinator.cancel("task_alpha");
    expect(harness.execution.cancelled).toEqual(["task_alpha"]);
  });

  test("force-cancels an interrupted orphan with a durable terminal event", async () => {
    const harness = createHarness();
    harness.taskStore.runs.set(TASK_ID, {
      created_at: NOW,
      pipeline_id: REQUEST.pipeline_id,
      pipeline_version: REQUEST.pipeline_version,
      provider_invocation_scope: "agent-interactive",
      schema_version: 1,
      status: "interrupted",
      task_id: TASK_ID,
      updated_at: NOW,
    });

    await harness.coordinator.cancel(TASK_ID);

    expect(harness.execution.cancelled).toEqual([TASK_ID]);
    expect(harness.taskStore.saved.at(-1)).toMatchObject({
      error: { code: "TASK_CANCELLED", retryable: false },
      status: "cancelled",
      task_id: TASK_ID,
    });
    expect(harness.published.at(-1)).toMatchObject({
      event: {
        error: { code: "TASK_CANCELLED", retryable: false },
        type: "pipeline.cancelled",
      },
      kind: "pipeline",
      task_id: TASK_ID,
    });
  });

  test("keeps forced active cancellation terminal when completion arrives late", async () => {
    const harness = createHarness();
    const outcome = deferred<PipelineExecutionOutcome>();
    harness.execution.startImplementation = () => outcome.promise;
    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    await operation.accepted;
    const observer = harness.execution.starts[0]!.observer;

    await harness.coordinator.cancel(TASK_ID);

    expect(harness.taskStore.saved.at(-1)?.status).toBe("cancelled");
    expect(harness.published.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual(["pipeline.cancelled"]);

    await expect(observer.onEvent(pipelinePayload("pipeline.completed")))
      .resolves.toBeUndefined();
    outcome.resolve({ output: null, status: "completed" });
    await operation.completion;

    expect(harness.taskStore.saved.at(-1)?.status).toBe("cancelled");
    expect(harness.published.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual(["pipeline.cancelled"]);
  });

  test("force-cancels completion that was reported but is not yet durable", async () => {
    const harness = createHarness();
    const completionReported = deferred<void>();
    const outcome = deferred<PipelineExecutionOutcome>();
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerInvocationScope,
      observer,
    ) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      completionReported.resolve(undefined);
      return outcome.promise;
    };
    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    await operation.accepted;
    await completionReported.promise;

    await harness.coordinator.cancel(TASK_ID);

    expect(harness.taskStore.saved.at(-1)?.status).toBe("cancelled");
    expect(harness.published.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual(["pipeline.cancelled"]);
    outcome.resolve({ output: null, status: "completed" });
    await operation.completion;
    expect(harness.taskStore.saved.at(-1)?.status).toBe("cancelled");
  });

  test("keeps cancellation terminal when native completion is already in progress", async () => {
    const completionStarted = deferred<void>();
    const releaseCompletion = deferred<void>();
    const harness = createHarness({
      completion: {
        async complete() {
          completionStarted.resolve(undefined);
          await releaseCompletion.promise;
        },
      },
    });
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerInvocationScope,
      observer,
    ) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { output: null, status: "completed" };
    };
    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    await operation.accepted;
    await completionStarted.promise;

    await harness.coordinator.cancel(TASK_ID);
    releaseCompletion.resolve(undefined);

    await expect(operation.completion).resolves.toBeUndefined();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "cancelled",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.cancelled"]);
    expect(harness.publishedRunStatuses).toEqual(["cancelled"]);
  });

  test("retries cancellation when a concurrent completed terminal cannot be saved", async () => {
    const completedSaveStarted = deferred<void>();
    const releaseCompletedSave = deferred<void>();
    const saveFailure = new Error("completed terminal save failed");
    const harness = createHarness({
      beforeSaveRun: async (run) => {
        if (run.status !== "completed") return;
        completedSaveStarted.resolve(undefined);
        await releaseCompletedSave.promise;
        throw saveFailure;
      },
    });
    harness.execution.startImplementation = async (
      _taskId,
      _request,
      _providerInvocationScope,
      observer,
    ) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { output: null, status: "completed" };
    };

    const operation = harness.coordinator.startWithAcceptance(TASK_ID, REQUEST);
    const completion = operation.completion.catch((error: unknown) => error);
    await operation.accepted;
    await completedSaveStarted.promise;
    let cancellationSettled = false;
    const cancelling = harness.coordinator.cancel(TASK_ID).then(() => {
      cancellationSettled = true;
    });
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);

    releaseCompletedSave.resolve(undefined);

    await expect(completion).resolves.toBe(saveFailure);
    await expect(cancelling).resolves.toBeUndefined();
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "cancelled",
    ]);
    expect(harness.published.flatMap((record) =>
      record.kind === "pipeline" ? [record.event.type] : []
    )).toEqual(["pipeline.cancelled"]);
  });

  test("resumes only failed or interrupted persisted runs and saves terminal state", async () => {
    const harness = createHarness();
    harness.taskStore.runs.set(TASK_ID, {
      created_at: NOW,
      error: { code: "WORKFLOW_FAILED", message: "Pipeline execution failed", retryable: false },
      pipeline_id: REQUEST.pipeline_id,
      pipeline_version: REQUEST.pipeline_version,
      provider_invocation_scope: "agent-interactive",
      schema_version: 1,
      status: "failed",
      task_id: TASK_ID,
      updated_at: NOW,
    });
    harness.execution.resumeImplementation = async (_taskId, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: null };
    };

    await harness.coordinator.resume(TASK_ID);
    expect(harness.execution.resumes).toHaveLength(1);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "completed"]);
    expect(harness.taskStore.saved[0]).not.toHaveProperty("error");

    harness.taskStore.runs.set("task_complete", {
      created_at: NOW,
      pipeline_id: REQUEST.pipeline_id,
      pipeline_version: REQUEST.pipeline_version,
      provider_invocation_scope: "direct",
      schema_version: 1,
      status: "completed",
      task_id: "task_complete",
      updated_at: NOW,
    });
    await expect(harness.coordinator.resume("task_complete")).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
    expect(harness.execution.resumes).toHaveLength(1);
  });

  test("sanitizes unexpected execution failures into a persisted and published failed event", async () => {
    const harness = createHarness();
    harness.execution.startImplementation = async () => {
      throw new Error("raw provider response: secret-upstream-body");
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    const terminal = harness.taskStore.saved.at(-1);
    expect(terminal).toMatchObject({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      status: "failed",
    });
    expect(harness.published.at(-1)).toMatchObject({
      event: {
        error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
        type: "pipeline.failed",
      },
      kind: "pipeline",
    });
    expect(JSON.stringify({ published: harness.published, terminal })).not.toContain("secret-upstream-body");
  });

  test("does not reinterpret completed delivery failure as a second terminal state", async () => {
    const harness = createHarness();
    const attempted: TaskEventRecordV1[] = [];
    let deliveries = 0;
    const coordinator = new DefaultTaskCoordinator({
      clock: { now: () => new Date(NOW) },
      eventJournal: harness.eventJournal,
      execution: harness.execution,
      publisher: {
        publish: async (record) => {
          attempted.push(record);
          deliveries += 1;
          if (deliveries === 1) {
            throw new Error("task event transport failed");
          }
        },
      },
      taskStore: harness.taskStore,
    });
    harness.execution.startImplementation = async (_taskId, _request, _providerScope, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: null };
    };

    await expect(coordinator.start(TASK_ID, REQUEST))
      .rejects.toThrow("task event transport failed");
    expect(attempted.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual(["pipeline.completed"]);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual([
      "running",
      "completed",
    ]);
  });

  test("cancels active work before marking unfinished persisted tasks interrupted", async () => {
    const harness = createHarness();
    const outcome = deferred<PipelineExecutionOutcome>();
    harness.execution.startImplementation = () => outcome.promise;
    harness.taskStore.interrupted = [TASK_ID, "task_orphan"];

    const active = harness.coordinator.start(TASK_ID, REQUEST);
    await Promise.resolve();
    await expect(harness.coordinator.interruptAll()).resolves.toEqual([TASK_ID, "task_orphan"]);
    expect(harness.effects.slice(-2)).toEqual([`cancel:${TASK_ID}`, "interrupt-persisted"]);

    outcome.resolve({
      error: { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false },
      status: "cancelled",
    });
    await active;
  });
});
