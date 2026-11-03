import { utilityEventSchema, type UtilityEvent } from "@onepix/contracts";

export interface ActivityGate {
  isActive(): boolean;
}

export interface WorkflowActivitySource {
  isReady(): boolean;
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  subscribe(listener: (value: unknown) => void): () => void;
}

const terminalPipelineEvents = new Set([
  "pipeline.cancelled",
  "pipeline.completed",
  "pipeline.failed",
]);
const terminalBatchPhases = new Set(["cancelled", "completed", "failed"]);

export class WorkflowActivityGate implements ActivityGate {
  readonly #activeBatches = new Set<string>();
  readonly #activeTasks = new Set<string>();
  readonly #disposers: Array<() => void> = [];
  readonly #terminalBatches = new Set<string>();
  readonly #terminalTasks = new Set<string>();
  readonly #activeSessions = new Map<string, boolean>();
  readonly #sessionSequences = new Map<string, number>();
  readonly #activeAgents = new Set<string>();
  readonly #agentSequences = new Map<string, number>();
  #nativeActivity: boolean | undefined;
  #disposed = false;
  #reconciled = false;

  constructor(source: WorkflowActivitySource) {
    try {
      this.#disposers.push(
        source.subscribe((value) => this.#onEvent(value)),
        source.onGenerationDisposed(() => this.#onGenerationDisposed()),
        source.onGenerationReady(() => this.#onGenerationReady()),
      );
      this.#reconciled = source.isReady();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  isActive(): boolean {
    if (this.#disposed) return false;
    return !this.#reconciled ||
      this.#activeTasks.size > 0 ||
      this.#activeBatches.size > 0 ||
      (this.#nativeActivity ?? ([...this.#activeSessions.values()].some(Boolean) || this.#activeAgents.size > 0));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#clearGeneration();
    for (const dispose of this.#disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // Local ownership is already cleared; source cleanup is best effort.
      }
    }
  }

  #clearGeneration(): void {
    this.#nativeActivity = undefined;
    this.#activeSessions.clear(); this.#sessionSequences.clear();
    this.#activeAgents.clear(); this.#agentSequences.clear();
    this.#activeBatches.clear();
    this.#activeTasks.clear();
    this.#terminalBatches.clear();
    this.#terminalTasks.clear();
  }

  #onGenerationDisposed(): void {
    if (this.#disposed) return;
    this.#clearGeneration();
    this.#reconciled = false;
  }

  #onGenerationReady(): void {
    if (this.#disposed) return;
    this.#reconciled = true;
  }

  #onEvent(value: unknown): void {
    if (this.#disposed) return;
    let parsed: ReturnType<typeof utilityEventSchema.safeParse>;
    try {
      parsed = utilityEventSchema.safeParse(value);
    } catch {
      return;
    }
    if (!parsed.success) return;
    this.#projectEvent(parsed.data);
  }

  #projectEvent(event: UtilityEvent): void {
    if (event.type === "execution.activity") {
      this.#nativeActivity = event.active;
      return;
    }
    if (event.type === "task-session.changed" && "detail" in event.event) {
      const { detail, sequence, task_session_id } = event.event;
      if (sequence <= (this.#sessionSequences.get(task_session_id) ?? -1)) return;
      this.#sessionSequences.set(task_session_id, sequence);
      this.#activeSessions.set(task_session_id, detail.phase === "running" ||
        (detail.phase === "planning" && detail.planning_status !== "recovery_required") ||
        detail.creation?.recoverable_status.code === "working");
      return;
    }
    if (event.type === "task-session.deleted") {
      this.#activeSessions.delete(event.result.task_session_id);
      return;
    }
    if (event.type === "agent.status") {
      const { session, sequence } = event.event;
      if (sequence <= (this.#agentSequences.get(session.agent_session_id) ?? -1)) return;
      this.#agentSequences.set(session.agent_session_id, sequence);
      if (["assembling", "planning", "starting"].includes(session.status)) {
        this.#activeAgents.add(session.agent_session_id);
      } else {
        this.#activeAgents.delete(session.agent_session_id);
        if (session.pipeline_task_id && !this.#terminalTasks.has(session.pipeline_task_id)) this.#activeTasks.add(session.pipeline_task_id);
      }
      return;
    }
    if (event.type === "task.failed" || event.type === "task.interrupted") {
      this.#finishTask(event.task_id);
      return;
    }
    if (event.type === "task.event" && event.event.kind === "pipeline") {
      const pipelineType = event.event.event.type;
      if (pipelineType === "pipeline.started" || pipelineType === "pipeline.resumed") {
        this.#terminalTasks.delete(event.task_id);
        this.#activeTasks.add(event.task_id);
      } else if (terminalPipelineEvents.has(pipelineType)) {
        this.#finishTask(event.task_id);
      } else if (!this.#terminalTasks.has(event.task_id)) {
        this.#activeTasks.add(event.task_id);
      }
      return;
    }
    if (event.type === "batch.event" || event.type === "batch.failed") {
      if (terminalBatchPhases.has(event.activity.phase)) {
        this.#finishBatch(event.batch_id);
      } else if (!this.#terminalBatches.has(event.batch_id)) {
        this.#activeBatches.add(event.batch_id);
      }
    }
  }

  #finishTask(taskId: string): void {
    this.#activeTasks.delete(taskId);
    this.#terminalTasks.add(taskId);
  }

  #finishBatch(batchId: string): void {
    this.#activeBatches.delete(batchId);
    this.#terminalBatches.add(batchId);
  }
}
