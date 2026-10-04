import { createHash } from "node:crypto";

import type { AgentSessionV1 } from "@onepix/agent-contracts";
import {
  batchAdmissionSchema,
  batchCreateInputSchema,
  batchCreateOutputSchema,
  type BatchAdmissionStore,
  type BatchAdmissionV1,
  type BatchCreateOutputV1,
  type BatchSummaryReader,
} from "@onepix/application/batch";
import { utilityEventSchema, type UtilityEvent } from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  AgentBatchExecutionRuntime,
  classifyAgentBatchAdmissionRecovery,
} from "../../src/utility/agent/batch-execution-runtime.js";
import type {
  UtilityBatchProgressObserver,
  UtilityBatchService,
} from "../../src/utility/batch/service.js";

const NOW = "2026-08-25T10:00:00.000Z";
const BATCH_ID = "task_agent_batch_runtime" as TaskId;
const CHILD_ID = "task_agent_batch_child" as TaskId;
const SOURCE = Object.freeze({
  agent_session_id: `agt_${"a".repeat(32)}`,
  approval_id: "approval-agent-batch",
  bundle_digest: "b".repeat(64),
  context_digest: "c".repeat(64),
  plan_id: `pln_${"d".repeat(32)}`,
});
const INPUT = batchCreateInputSchema.parse({
  configuration: {
    n_scenes: 3,
    speech: {
      mode: "direct",
      selection: {
        model_id: "speech-model",
        profile_id: "provider_profile_01k00000000000000000000002",
        provider_id: "shared-provider",
      },
    },
    text_selection: {
      model_id: "text-model",
      profile_id: "provider_profile_01k00000000000000000000001",
      provider_id: "shared-provider",
    },
    visual: {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: "visual-model",
      profile_id: "provider_profile_01k00000000000000000000003",
      provider_id: "shared-provider",
    },
  },
  schema_version: 2,
  topics: ["first"],
});

const ADMISSION = batchAdmissionSchema.parse({
  batch_id: BATCH_ID,
  child_task_ids: [CHILD_ID],
  input: INPUT,
  schema_version: 1,
  source: SOURCE,
});

function successfulResult(): BatchCreateOutputV1 {
  return batchCreateOutputSchema.parse({
    batch_id: BATCH_ID,
    counts: { cancelled: 0, failed: 0, not_started: 0, succeeded: 1, total: 1 },
    items: [{
      index: 0,
      output: { task_id: CHILD_ID },
      status: "succeeded",
      task_id: CHILD_ID,
      topic: "first",
    }],
    schema_version: 1,
  });
}

function emptyAdmissionStore(
  overrides: Partial<BatchAdmissionStore> = {},
): BatchAdmissionStore {
  return {
    complete: async () => undefined,
    list: async () => [],
    save: async () => undefined,
    ...overrides,
  };
}

const emptySummaryReader: BatchSummaryReader = {
  load: async () => undefined,
};

describe("AgentBatchExecutionRuntime", () => {
  it("authorizes only the exact durable approval and deterministic child identities", () => {
    const stableId = (scope: string) => `task_${createHash("sha256")
      .update(`${SOURCE.bundle_digest}:${scope}`)
      .digest("hex")
      .slice(0, 26)}` as TaskId;
    const admission = batchAdmissionSchema.parse({
      ...ADMISSION,
      batch_id: stableId("root"),
      child_task_ids: [stableId("child-0")],
    });
    const session = {
      agent_session_id: SOURCE.agent_session_id,
      approval_id: SOURCE.approval_id,
      bundle: {
        agent_session_id: SOURCE.agent_session_id,
        bundle_digest: SOURCE.bundle_digest,
        context_digest: SOURCE.context_digest,
        execution_request: { input: INPUT, kind: "batch" },
        plan_id: SOURCE.plan_id,
      },
      pipeline_task_id: stableId("root"),
      status: "started",
    } as unknown as AgentSessionV1;

    expect(classifyAgentBatchAdmissionRecovery(session, admission)).toBe("authorized");
    expect(classifyAgentBatchAdmissionRecovery(
      { ...session, approval_id: "approval-other" } as AgentSessionV1,
      admission,
    )).toBe("invalid");
    expect(classifyAgentBatchAdmissionRecovery(session, batchAdmissionSchema.parse({
      ...admission,
      child_task_ids: ["task_wrong_child"],
    }))).toBe("invalid");
    expect(classifyAgentBatchAdmissionRecovery({
      ...session,
      pipeline_task_id: undefined,
      status: "interrupted",
    } as AgentSessionV1, admission)).toBe("rejected");
  });

  it("accepts a registered Batch before completion and publishes its full progress", async () => {
    const events: UtilityEvent[] = [];
    const completion = Promise.withResolvers<BatchCreateOutputV1>();
    let observer: UtilityBatchProgressObserver | undefined;
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore(),
      clock: { now: () => new Date(NOW) },
      publish: (event) => events.push(utilityEventSchema.parse(event)),
      service: {
        execute(_request, _signal, candidate) {
          observer = candidate;
          return completion.promise;
        },
      },
      summaries: emptySummaryReader,
      authorizeRecovery: async () => "authorized",
    });

    const operation = runtime.start({
      batch_id: BATCH_ID,
      child_task_ids: [CHILD_ID],
      input: INPUT,
      source: SOURCE,
    }, new AbortController().signal);

    await expect(operation.accepted).resolves.toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(["batch.event"]);
    expect(events[0]).toMatchObject({
      activity: { phase: "running", total: 1 },
      batch_id: BATCH_ID,
    });

    await Promise.resolve();
    observer?.itemStarted(0, CHILD_ID);
    expect(events.at(-1)).toMatchObject({
      activity: { active_index: 0, items: [{ index: 0, status: "running", task_id: CHILD_ID }] },
    });
    const result = successfulResult();
    observer?.itemSettled(result.items[0]!);
    observer?.summaryReady(result);
    completion.resolve(result);

    await expect(operation.completion).resolves.toBeUndefined();
    expect(events.at(-1)).toMatchObject({
      activity: { completed: 1, phase: "completed" },
      type: "batch.event",
    });
  });

  it("routes Batch cancellation to the owned Agent execution", async () => {
    const events: UtilityEvent[] = [];
    let executionSignal: AbortSignal | undefined;
    const service: UtilityBatchService = {
      execute(_request, signal) {
        executionSignal = signal;
        return new Promise<BatchCreateOutputV1>(() => undefined);
      },
    };
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore(),
      clock: { now: () => new Date(NOW) },
      publish: (event) => events.push(utilityEventSchema.parse(event)),
      service,
      summaries: emptySummaryReader,
      authorizeRecovery: async () => "authorized",
    });
    const operation = runtime.start({
      batch_id: BATCH_ID,
      child_task_ids: [CHILD_ID],
      input: INPUT,
      source: SOURCE,
    }, new AbortController().signal);
    await operation.accepted;
    await Promise.resolve();

    expect(runtime.cancel(BATCH_ID)).toBe(true);
    expect(executionSignal?.aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ activity: { phase: "cancelling" } });
    expect(runtime.cancel(BATCH_ID)).toBe(false);
  });

  it("does not accept or execute a Batch when durable admission fails", async () => {
    const events: UtilityEvent[] = [];
    let executions = 0;
    const failure = { code: "STORAGE_FAILED", message: "Storage operation failed", retryable: false };
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        save: async () => { throw failure; },
      }),
      clock: { now: () => new Date(NOW) },
      publish: (event) => events.push(utilityEventSchema.parse(event)),
      service: {
        async execute() {
          executions += 1;
          return successfulResult();
        },
      },
      summaries: emptySummaryReader,
      authorizeRecovery: async () => "authorized",
    });

    const operation = runtime.start({ ...ADMISSION, source: SOURCE }, new AbortController().signal);
    await Promise.all([
      expect(operation.accepted).rejects.toMatchObject({ code: "STORAGE_FAILED" }),
      expect(operation.completion).rejects.toMatchObject({ code: "STORAGE_FAILED" }),
    ]);

    expect(executions).toBe(0);
    expect(events).toEqual([]);
  });

  it("persists admission before activating child provider snapshots", async () => {
    const timeline: string[] = [];
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        save: async () => { timeline.push("admission"); },
      }),
      authorizeRecovery: async () => "authorized",
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async execute() { throw new TypeError("Prepared execution required"); },
        async prepare() {
          timeline.push("retain");
          return {
            async activate() { timeline.push("snapshots"); },
            async execute() { return successfulResult(); },
            async release() {},
          };
        },
      },
      summaries: emptySummaryReader,
    });

    const operation = runtime.start({ ...ADMISSION, source: SOURCE }, new AbortController().signal);
    await operation.accepted;

    expect(timeline.slice(0, 3)).toEqual(["retain", "admission", "snapshots"]);
    await operation.completion;
  });

  it("accepts and completes a durable Batch when progress publication fails", async () => {
    let completed = 0;
    let executions = 0;
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async () => { completed += 1; },
      }),
      clock: { now: () => new Date(NOW) },
      publish: () => { throw new Error("transport unavailable"); },
      service: {
        async execute() {
          executions += 1;
          return successfulResult();
        },
      },
      summaries: emptySummaryReader,
      authorizeRecovery: async () => "authorized",
    });

    const operation = runtime.start({ ...ADMISSION, source: SOURCE }, new AbortController().signal);

    await expect(operation.accepted).resolves.toBeUndefined();
    await expect(operation.completion).resolves.toBeUndefined();
    expect(executions).toBe(1);
    expect(completed).toBe(1);
  });

  it("recovers an admitted Batch after restart and completes its checkpoint", async () => {
    const completed: TaskId[] = [];
    const calls: BatchAdmissionV1[] = [];
    const result = successfulResult();
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async (batchId) => { completed.push(batchId); },
        list: async () => [ADMISSION],
      }),
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async execute(request) {
          calls.push(batchAdmissionSchema.parse({
            batch_id: request.batchId,
            child_task_ids: request.childTaskIds,
            input: request.input,
            schema_version: 1,
            source: SOURCE,
          }));
          return result;
        },
      },
      summaries: emptySummaryReader,
      authorizeRecovery: async () => "authorized",
    });

    await runtime.initialize();
    await vi.waitFor(() => expect(completed).toEqual([BATCH_ID]));

    expect(calls).toEqual([ADMISSION]);
  });

  it("terminates an unauthorized admission without executing it", async () => {
    const completed: TaskId[] = [];
    const discarded: unknown[] = [];
    let executions = 0;
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async (batchId) => { completed.push(batchId); },
        list: async () => [ADMISSION],
      }),
      authorizeRecovery: async () => "rejected",
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async discardRecovery(request) {
          discarded.push(request.batchId);
        },
        async execute() {
          executions += 1;
          return successfulResult();
        },
      },
      summaries: emptySummaryReader,
    });

    await expect(runtime.initialize()).resolves.toEqual([]);

    expect(discarded).toEqual([BATCH_ID]);
    expect(completed).toEqual([BATCH_ID]);
    expect(executions).toBe(0);
  });

  it("preserves admission and snapshots when recovery authorization cannot be read", async () => {
    let completed = 0;
    let discarded = 0;
    let executions = 0;
    const failure = new Error("session store temporarily unavailable");
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async () => { completed += 1; },
        list: async () => [ADMISSION],
      }),
      authorizeRecovery: async () => { throw failure; },
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async discardRecovery() { discarded += 1; },
        async execute() {
          executions += 1;
          return successfulResult();
        },
      },
      summaries: emptySummaryReader,
    });

    await expect(runtime.initialize()).rejects.toBe(failure);
    expect({ completed, discarded, executions }).toEqual({
      completed: 0,
      discarded: 0,
      executions: 0,
    });
  });

  it("restores the exact admitted provider snapshot during recovery", async () => {
    const snapshotId = `provider_snapshot_${"e".repeat(64)}`;
    const preparedSnapshots: Array<string | undefined> = [];
    const admission = batchAdmissionSchema.parse({
      ...ADMISSION,
      provider_snapshot: { snapshot_id: snapshotId },
      provider_snapshot_id: snapshotId,
    });
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({ list: async () => [admission] }),
      authorizeRecovery: async () => "authorized",
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async execute() { throw new TypeError("Prepared execution required"); },
        async prepare(_request, options) {
          preparedSnapshots.push(
            (options?.recoverySnapshot as { snapshot_id?: string } | undefined)?.snapshot_id,
          );
          return {
            async activate() {},
            async execute() { return successfulResult(); },
            async release() {},
            snapshot_id: snapshotId,
          };
        },
      },
      summaries: emptySummaryReader,
    });

    await expect(runtime.initialize()).resolves.toEqual([BATCH_ID]);
    await vi.waitFor(() => expect(preparedSnapshots).toEqual([snapshotId]));
  });

  it("completes a stale admission without replay when its summary is durable", async () => {
    const completed: TaskId[] = [];
    const discarded: TaskId[] = [];
    let executions = 0;
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async (batchId) => { completed.push(batchId); },
        list: async () => [ADMISSION],
      }),
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async discardRecovery(request) { discarded.push(request.batchId); },
        async execute() {
          executions += 1;
          return successfulResult();
        },
      },
      summaries: { load: async () => successfulResult() },
      authorizeRecovery: async () => "authorized",
    });

    await runtime.initialize();

    expect(completed).toEqual([BATCH_ID]);
    expect(discarded).toEqual([BATCH_ID]);
    expect(executions).toBe(0);
  });

  it("validates recovery identity before inspecting or cleaning a durable summary", async () => {
    let summaryReads = 0;
    let completed = 0;
    let discarded = 0;
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async () => { completed += 1; },
        list: async () => [ADMISSION],
      }),
      authorizeRecovery: async () => "invalid",
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async discardRecovery() { discarded += 1; },
        async execute() { return successfulResult(); },
      },
      summaries: {
        async load() {
          summaryReads += 1;
          return successfulResult();
        },
      },
    });

    await expect(runtime.initialize()).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect({ completed, discarded, summaryReads }).toEqual({
      completed: 0,
      discarded: 0,
      summaryReads: 0,
    });
  });

  it("preserves recovery state when a durable summary belongs to other child tasks", async () => {
    let completed = 0;
    let discarded = 0;
    const mismatched = batchCreateOutputSchema.parse({
      ...successfulResult(),
      items: [{
        ...successfulResult().items[0],
        output: { task_id: "task_other_child" },
        task_id: "task_other_child",
      }],
    });
    const runtime = new AgentBatchExecutionRuntime({
      admissions: emptyAdmissionStore({
        complete: async () => { completed += 1; },
        list: async () => [ADMISSION],
      }),
      authorizeRecovery: async () => "authorized",
      clock: { now: () => new Date(NOW) },
      publish: () => undefined,
      service: {
        async discardRecovery() { discarded += 1; },
        async execute() { return successfulResult(); },
      },
      summaries: { load: async () => mismatched },
    });

    await expect(runtime.initialize()).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect({ completed, discarded }).toEqual({ completed: 0, discarded: 0 });
  });
});
