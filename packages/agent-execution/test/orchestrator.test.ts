import { z } from "zod";
import { describe, expect, it } from "vitest";

import {
  AgentCommandRegistry,
  AgentExecutionOrchestrator,
  InMemoryAgentRunStore,
  noopAgentRunSettlement,
  agentArtifactSchema,
  type AgentCommandDefinition,
  type AgentRunRequestV1,
  type AgentRunV1,
  type AgentTaskRecordV1,
  type ManagerDecisionV1,
  type WorkerDecisionV1,
} from "../src/index.js";

const RUN_ID = `run_${"a".repeat(32)}`;
const FIRST_TASK_ID = `agtask_${"b".repeat(32)}`;
const SECOND_TASK_ID = `agtask_${"c".repeat(32)}`;

function artifact(taskId: string) {
  const suffix = taskId.slice(-8);
  return agentArtifactSchema.parse({
    artifact_id: `artifact_video-${suffix}`,
    digest: suffix.padStart(64, "0"),
    kind: "video",
    label: `video-${suffix}.mp4`,
  });
}

const produceArtifact: AgentCommandDefinition<{ readonly task_id: string }, unknown> = {
  approval: "never",
  description: "Produce a deterministic fixture artifact.",
  async execute(input) {
    return artifact(input.task_id);
  },
  id: "fixture.produce-artifact",
  idempotency: "safe",
  inputSchema: z.object({ task_id: z.string() }).strict(),
  outputSchema: agentArtifactSchema,
  sideEffect: "none",
  version: "1.0.0",
};

function request(maxToolCalls = 4): AgentRunRequestV1 {
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: maxToolCalls,
  };
  return {
    approval: {
      approval_id: "approval-orchestrator-test",
      approved_commands: [{ id: produceArtifact.id, version: produceArtifact.version }],
      budget,
      bundle_digest: "d".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 2,
    },
    budget,
    goal: "Produce two dependent video artifacts.",
    learning_context: {
      admitted_commands: [{ id: produceArtifact.id, version: produceArtifact.version }],
      configuration_facts: [],
      library_scope: { kind: "global" },
      render_styles: [],
      schema_version: 1,
      skills: [
        { id: "source-video", version: "1.0.0" },
        { id: "dependent-video", version: "1.0.0" },
      ],
      task_templates: [],
      template_bundles: [],
    },
    required_artifact_kinds: ["video"],
    run_id: RUN_ID,
    schema_version: 1,
    tasks: [
      {
        allocated_write_paths: [],
        allowed_commands: [{ id: produceArtifact.id, version: produceArtifact.version }],
        depends_on: [],
        goal: "Produce the source video.",
        id: FIRST_TASK_ID,
        max_retries: 1,
        max_turns: 3,
        required_artifact_kinds: ["video"],
        skill: { id: "source-video", version: "1.0.0" },
        worker_role: "source-video-worker",
      },
      {
        allocated_write_paths: [],
        allowed_commands: [{ id: produceArtifact.id, version: produceArtifact.version }],
        depends_on: [FIRST_TASK_ID],
        goal: "Produce the dependent video.",
        id: SECOND_TASK_ID,
        max_retries: 1,
        max_turns: 3,
        required_artifact_kinds: ["video"],
        skill: { id: "dependent-video", version: "1.0.0" },
        worker_role: "dependent-video-worker",
      },
    ],
  };
}

function manager(): { decide(input: { readonly run: AgentRunV1; readonly ready_task_ids: readonly string[] }): Promise<ManagerDecisionV1> } {
  return {
    async decide({ run, ready_task_ids }) {
      const next = ready_task_ids[0];
      if (next !== undefined) {
        return { reason: "Dependency-ready task", schema_version: 1, task_id: next, type: "delegate" };
      }
      return {
        artifacts: run.artifacts,
        schema_version: 1,
        summary: "All required artifacts are verified.",
        type: "finish",
      };
    },
  };
}

function worker(options: { failFirst?: boolean } = {}) {
  let failed = false;
  return {
    async decide(input: { readonly task: AgentTaskRecordV1 }): Promise<WorkerDecisionV1> {
      if (options.failFirst === true && !failed) {
        failed = true;
        return { code: "command_failed", retryable: true, schema_version: 1, type: "fail" };
      }
      if (input.task.observations.length === 0) {
        return {
          request: {
            command: { id: produceArtifact.id, version: produceArtifact.version },
            command_id: `cmd_${input.task.specification.id.slice(-32)}`,
            input: { task_id: input.task.specification.id },
            schema_version: 1,
            task_id: input.task.specification.id,
          },
          schema_version: 1,
          type: "command",
        };
      }
      return {
        artifacts: [artifact(input.task.specification.id)],
        schema_version: 1,
        summary: "Worker verified the artifact.",
        type: "complete",
      };
    },
  };
}

function recordingStore() {
  const memory = new InMemoryAgentRunStore();
  const snapshots: AgentRunV1[] = [];
  return {
    port: {
      get: memory.get,
      async put(run: AgentRunV1) {
        snapshots.push(structuredClone(run));
        await memory.put(run);
      },
    },
    snapshots,
  };
}

describe("Agent manager/worker orchestration", () => {
  it("isolates post-completion settlement failure after the completed event commits", async () => {
    const order: string[] = [];
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: { emit(event) { order.push(event.type); } },
      manager: manager(),
      settlement: {
        async recordCompletedRun(run, signal) {
          expect(run.status).toBe("completed");
          expect(signal.aborted).toBe(false);
          order.push("settlement.attempted");
          throw new Error("private storage detail");
        },
      },
      store: new InMemoryAgentRunStore(),
      worker: worker(),
    });

    const run = await orchestrator.run(request(), { signal: new AbortController().signal });

    expect(run.status).toBe("completed");
    expect(order.slice(-3)).toEqual([
      "run.completed",
      "settlement.attempted",
      "run.settlement-failed",
    ]);
  });

  it("delegates dependency-ordered workers and completes from verified artifacts", async () => {
    const events: string[] = [];
    const persistedRevisions: number[] = [];
    const store = new InMemoryAgentRunStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: { emit: async (event) => {
        events.push(event.type);
        const persisted = await store.get(event.run_id);
        if (persisted === undefined) throw new Error("event preceded durable state");
        persistedRevisions.push(persisted.revision);
      } },
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store,
      worker: worker(),
    });

    const run = await orchestrator.run(request(), { signal: new AbortController().signal });

    expect(run.status).toBe("completed");
    expect(run.tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    expect(run.artifacts.map((entry) => entry.artifact_id)).toEqual([
      "artifact_video-bbbbbbbb",
      "artifact_video-cccccccc",
    ]);
    expect(events).toEqual([
      "run.started",
      "task.delegated",
      "command.started",
      "command.completed",
      "task.completed",
      "task.delegated",
      "command.started",
      "command.completed",
      "task.completed",
      "run.completed",
    ]);
    expect(persistedRevisions).toEqual([1, 2, 2, 3, 4, 5, 5, 6, 7, 8]);
  });

  it("retries a retryable worker failure within the task ceiling", async () => {
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: worker({ failFirst: true }),
    });

    const run = await orchestrator.run(request(), { signal: new AbortController().signal });

    expect(run.status).toBe("completed");
    expect(run.tasks[0]?.attempts).toBe(2);
  });

  it("fails closed when the global command budget is exhausted", async () => {
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: worker(),
    });

    const run = await orchestrator.run(request(1), { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.tasks[1]?.status).toBe("failed");
    expect(run.summary).toContain("budget");
  });

  it("cancels without invoking the manager when the run signal is already aborted", async () => {
    let managerCalls = 0;
    const controller = new AbortController();
    controller.abort();
    const store = new InMemoryAgentRunStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: { async decide() { managerCalls += 1; throw new Error("unexpected"); } },
      settlement: noopAgentRunSettlement,
      store,
      worker: worker(),
    });

    const run = await orchestrator.run(request(), { signal: controller.signal });

    expect(run.status).toBe("cancelled");
    expect(managerCalls).toBe(0);
    await expect(store.get(RUN_ID)).resolves.toEqual(run);
  });

  it("fails the run when a worker exhausts the total time budget", async () => {
    const bounded = request();
    bounded.budget.max_time_ms = 10;
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: {
        async decide(_input, options) {
          await new Promise<void>((_resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
          });
          throw new Error("unreachable");
        },
      },
    });

    const run = await orchestrator.run(bounded, { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toContain("time budget");
  });

  it("uses one timeout finalizer between worker turns without ever storing cancelled", async () => {
    const bounded = request();
    bounded.budget.max_time_ms = 50;
    bounded.approval.budget.max_time_ms = 50;
    const recorded = recordingStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: {
        async emit(event) {
          if (event.type === "command.completed") {
            await new Promise((resolve) => setTimeout(resolve, 75));
          }
        },
      },
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: recorded.port,
      worker: worker(),
    });

    const run = await orchestrator.run(bounded, { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toContain("time budget");
    expect(recorded.snapshots.some(({ tasks }) => tasks[0]?.observations[0]?.status === "completed")).toBe(true);
    expect(recorded.snapshots.map(({ status }) => status)).not.toContain("cancelled");
    expect(recorded.snapshots.at(-1)).toEqual(run);
  });

  it("persists caller cancellation when artifact verification rejects on abort", async () => {
    const controller = new AbortController();
    const recorded = recordingStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: {
        async verify() {
          controller.abort();
          throw new DOMException("verification aborted", "AbortError");
        },
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: recorded.port,
      worker: worker(),
    });

    const run = await orchestrator.run(request(), { signal: controller.signal });

    expect(run.status).toBe("cancelled");
    expect(recorded.snapshots.at(-1)).toEqual(run);
  });

  it("persists time-budget failure when artifact verification rejects on timeout", async () => {
    const bounded = request();
    bounded.budget.max_time_ms = 50;
    bounded.approval.budget.max_time_ms = 50;
    const recorded = recordingStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: {
        async verify(_artifact, signal) {
          await new Promise<void>((_resolve, reject) => {
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
          return false;
        },
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: recorded.port,
      worker: worker(),
    });

    const run = await orchestrator.run(bounded, { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toContain("time budget");
    expect(recorded.snapshots.map(({ status }) => status)).not.toContain("cancelled");
    expect(recorded.snapshots.at(-1)).toEqual(run);
  });

  it("persists a bounded failed task and run when artifact verification rejects without abort", async () => {
    const recorded = recordingStore();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { async verify() { throw new Error("private verifier detail"); } },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: recorded.port,
      worker: worker(),
    });

    const run = await orchestrator.run(request(), { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toBe("The worker Agent artifact verification failed.");
    expect(recorded.snapshots.some(({ tasks }) => tasks[0]?.status === "failed")).toBe(true);
    expect(recorded.snapshots.at(-1)).toEqual(run);
    expect(JSON.stringify(run)).not.toContain("private verifier detail");
  });

  it("refuses an approval pause outside the run approval budget", async () => {
    const noApprovals = request();
    noApprovals.budget.max_approval_points = 0;
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: {
        async decide({ ready_task_ids }) {
          return {
            reason: "Expand external authority.",
            schema_version: 1,
            task_id: ready_task_ids[0]!,
            type: "request_approval" as const,
          };
        },
      },
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: worker(),
    });

    const run = await orchestrator.run(noApprovals, { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toContain("approval budget");
  });

  it("rejects a manager that relabels a verified artifact to satisfy completion", async () => {
    const relabeled = request();
    relabeled.required_artifact_kinds = ["audio"];
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-15T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: {
        async decide({ ready_task_ids, run }) {
          const next = ready_task_ids[0];
          if (next !== undefined) {
            return { reason: "Dependency-ready task", schema_version: 1, task_id: next, type: "delegate" as const };
          }
          return {
            artifacts: run.artifacts.map((entry) => ({
              ...entry,
              kind: "audio",
              label: "forged-audio.wav",
            })),
            schema_version: 1,
            summary: "Relabeled output.",
            type: "finish" as const,
          };
        },
      },
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: worker(),
    });

    const run = await orchestrator.run(relabeled, { signal: new AbortController().signal });

    expect(run.status).toBe("failed");
    expect(run.summary).toContain("unverified artifact");
  });

  it("stores every transition before its public event and persists approval pauses without an event", async () => {
    const snapshots: AgentRunV1[] = [];
    const byRun = new Map<string, AgentRunV1>();
    const store = {
      async get(runId: string) { return byRun.get(runId); },
      async put(run: AgentRunV1) { byRun.set(run.request.run_id, structuredClone(run)); },
    };
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: { async emit(event) {
        const stored = await store.get(event.run_id);
        if (stored === undefined) throw new Error("event preceded durable state");
        snapshots.push(stored);
      } },
      manager: {
        async decide({ ready_task_ids }) {
          return {
            reason: "Request the remaining approved authority.",
            schema_version: 1,
            task_id: ready_task_ids[0]!,
            type: "request_approval" as const,
          };
        },
      },
      settlement: noopAgentRunSettlement,
      store,
      worker: worker(),
    });
    const withApproval = request();
    withApproval.budget.max_approval_points = 1;
    withApproval.approval.budget.max_approval_points = 1;

    const run = await orchestrator.run(withApproval, { signal: new AbortController().signal });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ revision: 1, status: "running" });
    expect(run.status).toBe("awaiting_approval");
    await expect(store.get(RUN_ID)).resolves.toEqual(run);
  });

  it("does not emit the transition whose persistence fails", async () => {
    const events: string[] = [];
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: { emit(event) { events.push(event.type); } },
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: {
        async get() { return undefined; },
        async put(run) {
          if (run.revision >= 2) throw new Error("fixture persistence rejected");
        },
      },
      worker: worker(),
    });

    await expect(orchestrator.run(request(), { signal: new AbortController().signal }))
      .rejects.toThrow("fixture persistence rejected");
    expect(events).toEqual(["run.started"]);
  });

  it("does not reinterpret a post-effect persistence rejection as a command failure", async () => {
    const events: string[] = [];
    let effects = 0;
    const effectful = { ...produceArtifact, async execute(input: { readonly task_id: string }) {
      effects += 1;
      return artifact(input.task_id);
    } };
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([effectful]),
      events: { emit(event) { events.push(event.type); } },
      manager: manager(),
      settlement: noopAgentRunSettlement,
      store: {
        async get() { return undefined; },
        async put(run) {
          if (run.revision >= 3) throw new Error("fixture post-effect persistence rejected");
        },
      },
      worker: worker(),
    });

    await expect(orchestrator.run(request(), { signal: new AbortController().signal }))
      .rejects.toThrow("fixture post-effect persistence rejected");
    expect(effects).toBe(1);
    expect(events).toEqual(["run.started", "task.delegated", "command.started"]);
  });

  it("keeps event sequences run-local when one orchestrator is reused concurrently", async () => {
    const sequences = new Map<string, number[]>();
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      events: { emit(event) {
        const observed = sequences.get(event.run_id) ?? [];
        observed.push(event.sequence);
        sequences.set(event.run_id, observed);
      } },
      manager: { async decide() { return { code: "quality_failed", retryable: false, schema_version: 1, type: "fail" as const }; } },
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      worker: worker(),
    });
    const first = request();
    const second = structuredClone(first);
    second.run_id = `run_${"e".repeat(32)}`;

    await Promise.all([
      orchestrator.run(first, { signal: new AbortController().signal }),
      orchestrator.run(second, { signal: new AbortController().signal }),
    ]);

    expect(sequences.get(first.run_id)).toEqual([0, 1]);
    expect(sequences.get(second.run_id)).toEqual([0, 1]);
  });

  it("requires a closed own-method run store", () => {
    const common = {
      artifacts: { verify: async () => true },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry([produceArtifact]),
      manager: manager(),
      settlement: noopAgentRunSettlement,
      worker: worker(),
    };
    expect(() => new AgentExecutionOrchestrator({
      ...common,
      store: { async get() { return undefined; }, async put() {}, clear() {} },
    } as never)).toThrow("Agent run store port is invalid");
    const inherited = Object.create({ async get() { return undefined; }, async put() {} });
    expect(() => new AgentExecutionOrchestrator({ ...common, store: inherited } as never))
      .toThrow("Agent run store port is invalid");
    const accessor = {
      get get() { return async () => undefined; },
      async put() {},
    };
    expect(() => new AgentExecutionOrchestrator({ ...common, store: accessor } as never))
      .toThrow("Agent run store port is invalid");
  });
});
