import type {
  EventJournalPort,
  PipelineExecutionObserver,
  PipelineExecutionOutcome,
  PipelineExecutionPort,
  TaskEventPublisherPort,
  TaskStore,
} from "@onepix/application";
import { DefaultTaskCoordinator } from "@onepix/application";
import type {
  PipelineRequestV1,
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

function pipelinePayload(type: "pipeline.started" | "pipeline.completed"): TaskEventPayloadV1 {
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
  interrupted: readonly TaskId[] = [];

  constructor(effects: string[]) {
    this.effects = effects;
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
  readonly starts: Array<{ observer: PipelineExecutionObserver; request: PipelineRequestV1; taskId: TaskId }> = [];
  readonly resumes: Array<{ observer: PipelineExecutionObserver; taskId: TaskId }> = [];
  readonly effects: string[];
  startImplementation: (
    taskId: TaskId,
    request: PipelineRequestV1,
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
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    this.effects.push("execute:start");
    this.starts.push({ observer, request, taskId });
    return this.startImplementation(taskId, request, observer);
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

function createHarness() {
  const effects: string[] = [];
  const taskStore = new FakeTaskStore(effects);
  const execution = new FakeExecution(effects);
  const published: TaskEventRecordV1[] = [];
  let nextSequence = 0;
  const eventJournal: EventJournalPort = {
    append: async (taskId, payload) => {
      effects.push(`append:${payload.kind}`);
      return persisted(taskId, payload, nextSequence++);
    },
    read: async () => [],
  };
  const publisher: TaskEventPublisherPort = {
    publish: async (record) => {
      effects.push(`publish:${record.kind}`);
      published.push(record);
    },
  };
  const coordinator = new DefaultTaskCoordinator({
    clock: { now: () => new Date(NOW) },
    eventJournal,
    execution,
    publisher,
    taskStore,
  });
  return { coordinator, effects, eventJournal, execution, published, taskStore };
}

describe("DefaultTaskCoordinator", () => {
  test("persists running before execution and journals every event before publishing", async () => {
    const harness = createHarness();
    harness.execution.startImplementation = async (_taskId, _request, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.started"));
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: { artifact: "done" } };
    };

    await harness.coordinator.start(TASK_ID, REQUEST);

    expect(harness.execution.starts[0]).toMatchObject({ request: REQUEST, taskId: TASK_ID });
    expect(harness.effects).toEqual([
      "save:running",
      "execute:start",
      "append:pipeline",
      "publish:pipeline",
      "append:pipeline",
      "publish:pipeline",
      "save:completed",
    ]);
    expect(harness.published.map(({ journal_sequence }) => journal_sequence)).toEqual([0, 1]);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "completed"]);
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

  test("resumes only failed or interrupted persisted runs and saves terminal state", async () => {
    const harness = createHarness();
    harness.taskStore.runs.set(TASK_ID, {
      created_at: NOW,
      error: { code: "WORKFLOW_FAILED", message: "Pipeline execution failed", retryable: false },
      pipeline_id: REQUEST.pipeline_id,
      pipeline_version: REQUEST.pipeline_version,
      schema_version: 1,
      status: "failed",
      task_id: TASK_ID,
      updated_at: NOW,
    });

    await harness.coordinator.resume(TASK_ID);
    expect(harness.execution.resumes).toHaveLength(1);
    expect(harness.taskStore.saved.map(({ status }) => status)).toEqual(["running", "completed"]);
    expect(harness.taskStore.saved[0]).not.toHaveProperty("error");

    harness.taskStore.runs.set("task_complete", {
      created_at: NOW,
      pipeline_id: REQUEST.pipeline_id,
      pipeline_version: REQUEST.pipeline_version,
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

  test("publishes a fallback failure when terminal event publication rejects", async () => {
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
    harness.execution.startImplementation = async (_taskId, _request, observer) => {
      await observer.onEvent(pipelinePayload("pipeline.completed"));
      return { status: "completed", output: null };
    };

    await coordinator.start(TASK_ID, REQUEST);
    expect(attempted.map((record) =>
      record.kind === "pipeline" ? record.event.type : "trace"
    )).toEqual([
      "pipeline.completed",
      "pipeline.failed",
    ]);
    expect(attempted[1]).toMatchObject({ event: { sequence: 2 } });
    expect(harness.taskStore.saved.at(-1)?.status).toBe("failed");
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
