import { batchActivitySchema, utilityEventSchema } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  WorkflowActivityGate,
  type WorkflowActivitySource,
} from "../src/main/workflow-activity-gate.js";

type Listener = (value: unknown) => void;

class FakeWorkflowSource implements WorkflowActivitySource {
  readonly eventListeners = new Set<Listener>();
  readonly disposedListeners = new Set<() => void>();
  readonly readyListeners = new Set<() => void>();
  ready = false;

  isReady(): boolean {
    return this.ready;
  }

  onGenerationDisposed(listener: () => void): () => void {
    this.disposedListeners.add(listener);
    return () => this.disposedListeners.delete(listener);
  }

  onGenerationReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  subscribe(listener: Listener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  emit(value: unknown): void {
    for (const listener of [...this.eventListeners]) listener(value);
  }

  generationDisposed(): void {
    this.ready = false;
    for (const listener of [...this.disposedListeners]) listener();
  }

  generationReady(): void {
    this.ready = true;
    for (const listener of [...this.readyListeners]) listener();
  }
}

function taskEvent(
  taskId: string,
  type:
    | "pipeline.started"
    | "pipeline.resumed"
    | "pipeline.completed"
    | "pipeline.failed"
    | "pipeline.cancelled",
): unknown {
  const terminal = type === "pipeline.failed" || type === "pipeline.cancelled";
  return {
    event: {
      event: {
        ...(type === "pipeline.started" || type === "pipeline.resumed"
          ? { pipeline_id: "standard", pipeline_version: "1.0.0" }
          : {}),
        ...(type === "pipeline.completed" ? { output: { artifact: "done" } } : {}),
        ...(terminal
          ? { error: { code: "WORKFLOW_FAILED", message: "Failed", retryable: false } }
          : {}),
        schema_version: 1,
        sequence: type.includes("started") ? 0 : 10,
        timestamp: "2026-08-04T08:00:00.000Z",
        type,
      },
      journal_sequence: 10,
      kind: "pipeline",
      schema_version: 1,
      task_id: taskId,
    },
    request_id: `request_${taskId}`,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-08-04T08:00:00.000Z",
    type: "task.event",
  };
}

function interrupted(taskId: string): unknown {
  return {
    request_id: `request_${taskId}`,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-08-04T08:00:00.000Z",
    type: "task.interrupted",
  };
}

function progressEvent(taskId: string): unknown {
  return {
    event: {
      event: {
        progress: 0.5,
        schema_version: 1,
        sequence: 4,
        stage: "generate_script",
        timestamp: "2026-08-04T08:00:00.000Z",
        type: "stage.progress",
      },
      journal_sequence: 4,
      kind: "pipeline",
      schema_version: 1,
      task_id: taskId,
    },
    request_id: `request_${taskId}`,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-08-04T08:00:00.000Z",
    type: "task.event",
  };
}

function batchEvent(
  batchId: string,
  phase: "running" | "completed" | "cancelled" | "failed",
): unknown {
  const terminal = phase !== "running";
  const activity = batchActivitySchema.parse(terminal
    ? {
        active_index: null,
        batch_id: batchId,
        completed: 1,
        ...(phase === "failed"
          ? { error: { code: "WORKFLOW_FAILED", message: "Failed", retryable: false } }
          : {}),
        items: [phase === "completed"
          ? { index: 0, status: "succeeded", task_id: `${batchId}_child` }
          : phase === "cancelled"
          ? {
              error: { code: "TASK_CANCELLED", message: "Cancelled", retryable: false },
              index: 0,
              status: "cancelled",
              task_id: `${batchId}_child`,
            }
          : {
              error: { code: "WORKFLOW_FAILED", message: "Failed", retryable: false },
              index: 0,
              status: "failed",
              task_id: `${batchId}_child`,
            }],
        phase,
        schema_version: 1,
        total: 1,
      }
    : {
        active_index: 0,
        batch_id: batchId,
        completed: 0,
        items: [{ index: 0, status: "running", task_id: `${batchId}_child` }],
        phase,
        schema_version: 1,
        total: 1,
      });
  return {
    activity,
    batch_id: batchId,
    request_id: `request_${batchId}`,
    schema_version: 1,
    timestamp: "2026-08-04T08:00:00.000Z",
    type: phase === "failed" ? "batch.failed" : "batch.event",
  };
}

describe("WorkflowActivityGate", () => {
  it("uses native lifetime activity to release a stale planning projection after background failure", () => {
    const source = new FakeWorkflowSource(); source.ready = true;
    const gate = new WorkflowActivityGate(source);
    const emit = (active: boolean) => source.emit(utilityEventSchema.parse({ schema_version: 1, request_id: "execution_activity",
      timestamp: "2026-10-29T00:00:00.000Z", type: "execution.activity", active }));
    const task_session_id = `task_session_${"z".repeat(26)}`;
    source.emit(utilityEventSchema.parse({ schema_version: 1, request_id: "stale_planning", timestamp: "2026-10-29T00:00:00.000Z", type: "task-session.changed",
      event: { schema_version: 1, sequence: 0, task_session_id, timestamp: "2026-10-29T00:00:00.000Z", detail: {
        schema_version: 1, task_session_id, kind: "agent", display_title: "Stale planning", phase: "planning", output_policy: "global", revision: 0,
        created_at: "2026-10-29T00:00:00.000Z", updated_at: "2026-10-29T00:00:00.000Z", agent_attempt_ids: [], runs: [], conversation: [],
      } } }));
    emit(true); expect(gate.isActive()).toBe(true);
    emit(false); expect(gate.isActive()).toBe(false);
    source.generationDisposed(); expect(gate.isActive()).toBe(true);
    source.generationReady(); expect(gate.isActive()).toBe(false);
    gate.dispose();
  });
  it("blocks installation during current task-session planning and execution, then releases recovery and idle states", () => {
    const source = new FakeWorkflowSource(); source.ready = true;
    const gate = new WorkflowActivityGate(source);
    const task_session_id = `task_session_${"a".repeat(26)}`;
    const event = (phase: "planning" | "running" | "idle", sequence: number, planning_status?: "running" | "recovery_required") => utilityEventSchema.parse({
      schema_version: 1, request_id: "activity_request", timestamp: "2026-10-29T00:00:00.000Z", type: "task-session.changed",
      event: { schema_version: 1, timestamp: "2026-10-29T00:00:00.000Z", task_session_id, sequence,
        detail: { schema_version: 1, task_session_id, kind: "agent", display_title: "Update protection", output_policy: "global",
          phase, revision: 0, created_at: "2026-10-29T00:00:00.000Z", updated_at: "2026-10-29T00:00:00.000Z",
          agent_attempt_ids: [], conversation: [], runs: [],
          ...(planning_status ? { planning_status, planning_request: { schema_version: 1, task_session_id,
            expected_revision: 0, idempotency_key: `task_session_operation_${"b".repeat(26)}` } } : {}) },
      },
    });
    source.emit(event("planning", 0, "running")); expect(gate.isActive()).toBe(true);
    source.emit(event("planning", 1, "recovery_required")); expect(gate.isActive()).toBe(false);
    source.emit(event("running", 2)); expect(gate.isActive()).toBe(true);
    source.emit(event("idle", 3)); expect(gate.isActive()).toBe(false);
    source.emit(event("running", 2)); expect(gate.isActive()).toBe(false);
    gate.dispose();
  });

  it("protects standalone Agent planning and clears its activity on generation loss", () => {
    const source = new FakeWorkflowSource(); source.ready = true;
    const gate = new WorkflowActivityGate(source);
    const emit = (status: "planning" | "cancelled", sequence: number) => source.emit(utilityEventSchema.parse({
      schema_version: 1, request_id: "agent_request", timestamp: "2026-10-29T00:00:00.000Z", type: "agent.status",
      event: { schema_version: 1, sequence, timestamp: "2026-10-29T00:00:00.000Z", session: {
        schema_version: 1, agent_session_id: `agt_${"a".repeat(32)}`, owner_token: `agt_owner_${"b".repeat(64)}`,
        revision: sequence, status, created_at: "2026-10-29T00:00:00.000Z", updated_at: "2026-10-29T00:00:00.000Z",
      } },
    }));
    emit("planning", 0); expect(gate.isActive()).toBe(true);
    emit("cancelled", 1); expect(gate.isActive()).toBe(false);
    emit("planning", 0); expect(gate.isActive()).toBe(false);
    emit("planning", 2); source.generationDisposed(); expect(gate.isActive()).toBe(true);
    source.generationReady(); expect(gate.isActive()).toBe(false);
    gate.dispose();
  });
  it("stays conservative until Utility startup reconciliation is ready", () => {
    const source = new FakeWorkflowSource();
    const gate = new WorkflowActivityGate(source);

    expect(gate.isActive()).toBe(true);
    source.emit(interrupted("task_persisted_unfinished"));
    expect(gate.isActive()).toBe(true);
    source.generationReady();
    expect(gate.isActive()).toBe(false);
  });

  it("tracks Standard and advanced task identities through one terminal event", () => {
    const source = new FakeWorkflowSource();
    source.ready = true;
    const gate = new WorkflowActivityGate(source);

    source.emit(taskEvent("task_standard", "pipeline.started"));
    source.emit(taskEvent("task_advanced", "pipeline.resumed"));
    expect(gate.isActive()).toBe(true);
    source.emit(taskEvent("task_standard", "pipeline.completed"));
    expect(gate.isActive()).toBe(true);
    source.emit(taskEvent("task_advanced", "pipeline.failed"));
    expect(gate.isActive()).toBe(false);

    source.emit(taskEvent("task_advanced", "pipeline.failed"));
    source.emit(progressEvent("task_advanced"));
    expect(gate.isActive()).toBe(false);
    source.emit(taskEvent("task_advanced", "pipeline.resumed"));
    expect(gate.isActive()).toBe(true);
    source.emit(taskEvent("task_advanced", "pipeline.completed"));
    expect(gate.isActive()).toBe(false);
  });

  it("tracks active Batches independently of child task ownership", () => {
    const source = new FakeWorkflowSource();
    source.ready = true;
    const gate = new WorkflowActivityGate(source);

    source.emit(batchEvent("task_batch", "running"));
    expect(gate.isActive()).toBe(true);
    source.emit(taskEvent("task_batch_child", "pipeline.completed"));
    expect(gate.isActive()).toBe(true);
    source.emit(batchEvent("task_batch", "completed"));
    source.emit(batchEvent("task_batch", "completed"));
    expect(gate.isActive()).toBe(false);
  });

  it("clears stale generation ownership and waits for recovery before inactive", () => {
    const source = new FakeWorkflowSource();
    source.ready = true;
    const gate = new WorkflowActivityGate(source);
    source.emit(taskEvent("task_crashed", "pipeline.started"));
    expect(gate.isActive()).toBe(true);

    source.generationDisposed();
    expect(gate.isActive()).toBe(true);
    source.emit(interrupted("task_crashed"));
    expect(gate.isActive()).toBe(true);
    source.generationReady();
    expect(gate.isActive()).toBe(false);
    source.emit(taskEvent("task_crashed", "pipeline.resumed"));
    expect(gate.isActive()).toBe(true);
    source.emit(taskEvent("task_crashed", "pipeline.completed"));
    expect(gate.isActive()).toBe(false);
  });

  it("ignores malformed events and releases all source ownership", () => {
    const source = new FakeWorkflowSource();
    source.ready = true;
    const gate = new WorkflowActivityGate(source);
    source.emit({ task_id: "/private/task", type: "task.event" });
    expect(gate.isActive()).toBe(false);

    gate.dispose();
    expect(source.eventListeners.size).toBe(0);
    expect(source.readyListeners.size).toBe(0);
    expect(source.disposedListeners.size).toBe(0);
    expect(gate.isActive()).toBe(false);
  });
});
