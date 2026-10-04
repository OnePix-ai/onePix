import {
  agentCommandObservationSchema,
  agentRunSchema,
  managerDecisionSchema,
  parseAgentRunRequest,
  workerDecisionSchema,
  type AgentArtifactV1,
  type AgentRunRequestV1,
  type AgentRunV1,
  type AgentTaskRecordV1,
  type AgentTaskV1,
  type ManagerDecisionV1,
  type WorkerDecisionV1,
} from "./contracts.js";
import { AgentCommandRegistry } from "./command-registry.js";
import {
  captureAgentRunStore,
  type AgentRunStorePort,
} from "./run-store.js";
import {
  captureAgentRunSettlement,
  type AgentRunSettlementPort,
} from "./sedimentation.js";

export interface AgentManagerTurnInput {
  readonly ready_task_ids: readonly string[];
  readonly run: AgentRunV1;
}

export interface AgentWorkerTurnInput {
  readonly run: AgentRunV1;
  readonly task: AgentTaskRecordV1;
}

export interface AgentManagerDecisionPort {
  decide(input: AgentManagerTurnInput, options: { readonly signal: AbortSignal }): Promise<ManagerDecisionV1>;
}

export interface AgentWorkerDecisionPort {
  decide(input: AgentWorkerTurnInput, options: { readonly signal: AbortSignal }): Promise<WorkerDecisionV1>;
}

export interface AgentArtifactVerifierPort {
  verify(artifact: AgentArtifactV1, signal: AbortSignal): Promise<boolean>;
}

export interface AgentExecutionClock {
  now(): string;
}

export interface AgentRunEventV1 {
  readonly command_id?: string;
  readonly run_id: string;
  readonly sequence: number;
  readonly task_id?: string;
  readonly type:
    | "command.completed"
    | "command.failed"
    | "command.started"
    | "run.cancelled"
    | "run.completed"
    | "run.failed"
    | "run.settlement-failed"
    | "run.started"
    | "task.completed"
    | "task.delegated"
    | "task.failed"
    | "task.retrying";
}

export interface AgentRunEventSink {
  emit(event: AgentRunEventV1): Promise<void> | void;
}

export interface AgentExecutionOrchestratorDependencies {
  readonly artifacts: AgentArtifactVerifierPort;
  readonly clock: AgentExecutionClock;
  readonly commands: AgentCommandRegistry;
  readonly events?: AgentRunEventSink;
  readonly manager: AgentManagerDecisionPort;
  readonly settlement: AgentRunSettlementPort;
  readonly store: AgentRunStorePort;
  readonly worker: AgentWorkerDecisionPort;
}

export class AgentExecutionOrchestrator {
  readonly #dependencies: AgentExecutionOrchestratorDependencies;

  constructor(dependencies: AgentExecutionOrchestratorDependencies) {
    this.#dependencies = Object.freeze({
      ...dependencies,
      settlement: captureAgentRunSettlement(dependencies.settlement),
      store: captureAgentRunStore(dependencies.store),
    });
  }

  async run(
    rawRequest: AgentRunRequestV1,
    options: { readonly signal: AbortSignal },
  ): Promise<AgentRunV1> {
    const transitions = createRunTransitions(
      this.#dependencies.store,
      this.#dependencies.events,
    );
    const request = parseAgentRunRequest(rawRequest);
    let run = initialRun(request, this.#dependencies.clock.now());
    if (options.signal.aborted) {
      run = updateRun(run, { status: "cancelled", summary: "Agent run was cancelled." }, this.#dependencies.clock.now());
      await transitions.emit(run, "run.cancelled");
      return run;
    }
    const signal = AbortSignal.any([
      options.signal,
      AbortSignal.timeout(request.budget.max_time_ms),
    ]);
    run = updateRun(run, { status: "running" }, this.#dependencies.clock.now());
    await transitions.emit(run, "run.started");
    let commandCalls = 0;
    const maxManagerTurns = request.tasks.reduce(
      (sum, task) => sum + (task.max_retries + 1) * (task.max_turns + 1),
      4,
    );

    for (let managerTurn = 0; managerTurn < maxManagerTurns; managerTurn += 1) {
      if (signal.aborted) return this.#finishAbortedRun(run, options.signal, transitions);
      const failed = run.tasks.find((task) => task.status === "failed");
      if (failed !== undefined) {
        run = updateRun(run, {
          status: "failed",
          summary: failed.summary ?? "A worker task failed.",
        }, this.#dependencies.clock.now());
        await transitions.emit(run, "run.failed", failed.specification.id);
        return run;
      }
      const readyTaskIds = readyTasks(run).map((task) => task.specification.id);
      let decision: ManagerDecisionV1;
      try {
        decision = managerDecisionSchema.parse(await this.#dependencies.manager.decide({
          ready_task_ids: readyTaskIds,
          run,
        }, { signal }));
      } catch {
        if (signal.aborted) return this.#finishAbortedRun(run, options.signal, transitions);
        run = updateRun(run, {
          status: "failed",
          summary: "The manager Agent returned an invalid decision.",
        }, this.#dependencies.clock.now());
        await transitions.emit(run, "run.failed");
        return run;
      }
      if (signal.aborted) return this.#finishAbortedRun(run, options.signal, transitions);

      if (decision.type === "delegate") {
        if (!readyTaskIds.includes(decision.task_id)) {
          run = updateRun(run, {
            status: "failed",
            summary: "The manager Agent delegated a task before its dependencies were ready.",
          }, this.#dependencies.clock.now());
          await transitions.emit(run, "run.failed", decision.task_id);
          return run;
        }
        const execution = await this.#executeWorker(
          run,
          decision.task_id,
          commandCalls,
          signal,
          options.signal,
          transitions,
        );
        run = execution.run;
        commandCalls = execution.commandCalls;
        if (execution.terminal) return run;
        continue;
      }
      if (decision.type === "request_approval") {
        if (!readyTaskIds.includes(decision.task_id)) {
          run = updateRun(run, {
            status: "failed",
            summary: "The manager Agent requested approval for an unavailable task.",
          }, this.#dependencies.clock.now());
          await transitions.emit(run, "run.failed", decision.task_id);
          return run;
        }
        if (run.request.budget.max_approval_points < 1) {
          run = updateRun(run, {
            status: "failed",
            summary: "The Agent run approval budget was exhausted.",
          }, this.#dependencies.clock.now());
          await transitions.emit(run, "run.failed", decision.task_id);
          return run;
        }
        run = updateRun(run, {
          status: "awaiting_approval",
          summary: decision.reason,
        }, this.#dependencies.clock.now());
        await transitions.persist(run);
        return run;
      }
      if (decision.type === "fail") {
        run = updateRun(run, {
          status: "failed",
          summary: `The manager Agent stopped the run: ${decision.code}.`,
        }, this.#dependencies.clock.now());
        await transitions.emit(run, "run.failed");
        return run;
      }
      const completionFailure = validateCompletion(run, decision.artifacts);
      if (completionFailure !== undefined) {
        run = updateRun(run, { status: "failed", summary: completionFailure }, this.#dependencies.clock.now());
        await transitions.emit(run, "run.failed");
        return run;
      }
      run = updateRun(run, {
        artifacts: decision.artifacts,
        status: "completed",
        summary: decision.summary,
      }, this.#dependencies.clock.now());
      await transitions.emit(run, "run.completed");
      await this.#settleCompletedRun(run, transitions);
      return run;
    }

    run = updateRun(run, {
      status: "failed",
      summary: "The manager Agent exceeded its bounded turn limit.",
    }, this.#dependencies.clock.now());
    await transitions.emit(run, "run.failed");
    return run;
  }

  async #executeWorker(
    startingRun: AgentRunV1,
    taskId: string,
    initialCommandCalls: number,
    signal: AbortSignal,
    callerSignal: AbortSignal,
    transitions: AgentRunTransitions,
  ): Promise<AgentWorkerExecutionResult> {
    if (signal.aborted) {
      return this.#finalizeWorkerAbort(startingRun, initialCommandCalls, callerSignal, transitions);
    }
    let run = replaceTask(startingRun, taskId, (task) => ({
      ...task,
      attempts: task.attempts + 1,
      status: "running",
      summary: undefined,
    }), this.#dependencies.clock.now());
    await transitions.emit(run, "task.delegated", taskId);
    let commandCalls = initialCommandCalls;

    for (let turn = 0; turn < taskById(run, taskId).specification.max_turns; turn += 1) {
      if (signal.aborted) {
        return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
      }
      const task = taskById(run, taskId);
      let decision: WorkerDecisionV1;
      try {
        decision = workerDecisionSchema.parse(await this.#dependencies.worker.decide(
          { run, task },
          { signal },
        ));
      } catch {
        if (signal.aborted) {
          return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
        }
        run = failTask(run, taskId, "The worker Agent returned an invalid decision.", this.#dependencies.clock.now());
        await transitions.emit(run, "task.failed", taskId);
        return { commandCalls, run, terminal: false };
      }
      if (signal.aborted) {
        return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
      }

      if (decision.type === "command") {
        if (commandCalls >= run.request.budget.max_tool_calls) {
          run = failTask(run, taskId, "The Agent command budget was exhausted.", this.#dependencies.clock.now());
          await transitions.emit(run, "task.failed", taskId);
          return { commandCalls, run, terminal: false };
        }
        await transitions.emit(run, "command.started", taskId, decision.request.command_id);
        if (signal.aborted) {
          return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
        }
        let outcome: { readonly ok: true; readonly output: unknown } | { readonly ok: false };
        try {
          outcome = { ok: true, output: await this.#dependencies.commands.execute(decision.request, {
            approval: run.request.approval,
            autonomy: run.request.autonomy,
            signal,
            task: task.specification,
          }) };
        } catch {
          outcome = { ok: false };
        }
        commandCalls += 1;
        if (!outcome.ok && signal.aborted) {
          return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
        }
        if (outcome.ok) {
          run = replaceTask(run, taskId, (current) => ({
            ...current,
            observations: [...current.observations, agentCommandObservationSchema.parse({
              attempt: current.attempts,
              command_id: decision.request.command_id,
              output: outcome.output,
              schema_version: 1,
              status: "completed",
              task_id: taskId,
            })],
          }), this.#dependencies.clock.now());
          await transitions.emit(run, "command.completed", taskId, decision.request.command_id);
        } else {
          run = replaceTask(run, taskId, (current) => ({
            ...current,
            observations: [...current.observations, agentCommandObservationSchema.parse({
              attempt: current.attempts,
              command_id: decision.request.command_id,
              output: { code: "command_failed", retryable: false },
              schema_version: 1,
              status: "failed",
              task_id: taskId,
            })],
          }), this.#dependencies.clock.now());
          await transitions.emit(run, "command.failed", taskId, decision.request.command_id);
        }
        continue;
      }

      if (decision.type === "fail") {
        const current = taskById(run, taskId);
        if (decision.retryable && current.attempts <= current.specification.max_retries) {
          run = replaceTask(run, taskId, (value) => ({
            ...value,
            status: "pending",
            summary: undefined,
          }), this.#dependencies.clock.now());
          await transitions.emit(run, "task.retrying", taskId);
          return { commandCalls, run, terminal: false };
        }
        run = failTask(run, taskId, `The worker Agent stopped: ${decision.code}.`, this.#dependencies.clock.now());
        await transitions.emit(run, "task.failed", taskId);
        return { commandCalls, run, terminal: false };
      }

      let completionFailure: string | undefined;
      try {
        completionFailure = await this.#validateWorkerCompletion(
          task.specification,
          decision.artifacts,
          signal,
        );
      } catch {
        if (signal.aborted) {
          return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
        }
        completionFailure = "The worker Agent artifact verification failed.";
      }
      if (signal.aborted) {
        return this.#finalizeWorkerAbort(run, commandCalls, callerSignal, transitions);
      }
      if (completionFailure !== undefined) {
        run = failTask(run, taskId, completionFailure, this.#dependencies.clock.now());
        await transitions.emit(run, "task.failed", taskId);
        return { commandCalls, run, terminal: false };
      }
      const completedTasks = run.tasks.map((current) => current.specification.id === taskId
        ? {
            ...current,
            artifacts: [...decision.artifacts],
            status: "completed" as const,
            summary: decision.summary,
          }
        : current);
      run = updateRun(run, {
        artifacts: [...mergeArtifacts(completedTasks.flatMap((entry) => entry.artifacts))],
        tasks: completedTasks,
      }, this.#dependencies.clock.now());
      await transitions.emit(run, "task.completed", taskId);
      return { commandCalls, run, terminal: false };
    }

    run = failTask(run, taskId, "The worker Agent exceeded its bounded turn limit.", this.#dependencies.clock.now());
    await transitions.emit(run, "task.failed", taskId);
    return { commandCalls, run, terminal: false };
  }

  async #validateWorkerCompletion(
    task: AgentTaskV1,
    artifacts: readonly AgentArtifactV1[],
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const kinds = new Set(artifacts.map((artifact) => artifact.kind));
    if (task.required_artifact_kinds.some((kind) => !kinds.has(kind))) {
      return "The worker Agent did not produce every required artifact kind.";
    }
    for (const artifact of artifacts) {
      if (!await this.#dependencies.artifacts.verify(artifact, signal)) {
        return "The worker Agent returned an artifact that could not be verified.";
      }
    }
    return undefined;
  }

  async #finishAbortedRun(
    run: AgentRunV1,
    callerSignal: AbortSignal,
    transitions: AgentRunTransitions,
  ): Promise<AgentRunV1> {
    if (callerSignal.aborted) {
      const cancelled = cancelRun(run, this.#dependencies.clock.now());
      await transitions.emit(cancelled, "run.cancelled");
      return cancelled;
    }
    const failed = exhaustTimeBudget(run, this.#dependencies.clock.now());
    await transitions.emit(failed, "run.failed");
    return failed;
  }

  async #settleCompletedRun(
    run: AgentRunV1,
    transitions: AgentRunTransitions,
  ): Promise<void> {
    const signal = AbortSignal.timeout(5_000);
    try {
      await Promise.race([
        this.#dependencies.settlement.recordCompletedRun(run, signal),
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("Agent settlement timed out")), { once: true });
        }),
      ]);
    } catch {
      try {
        await transitions.emit(run, "run.settlement-failed");
      } catch {
        // The completed run is already authoritative; settlement diagnostics are best effort.
      }
    }
  }

  async #finalizeWorkerAbort(
    run: AgentRunV1,
    commandCalls: number,
    callerSignal: AbortSignal,
    transitions: AgentRunTransitions,
  ): Promise<AgentWorkerExecutionResult> {
    return {
      commandCalls,
      run: await this.#finishAbortedRun(run, callerSignal, transitions),
      terminal: true,
    };
  }
}

interface AgentWorkerExecutionResult {
  readonly commandCalls: number;
  readonly run: AgentRunV1;
  readonly terminal: boolean;
}

interface AgentRunTransitions {
  emit(
    run: AgentRunV1,
    type: AgentRunEventV1["type"],
    taskId?: string,
    commandId?: string,
  ): Promise<void>;
  persist(run: AgentRunV1): Promise<void>;
}

function createRunTransitions(
  store: AgentRunStorePort,
  events: AgentRunEventSink | undefined,
): AgentRunTransitions {
  let sequence = 0;
  return Object.freeze({
    async emit(
      run: AgentRunV1,
      type: AgentRunEventV1["type"],
      taskId?: string,
      commandId?: string,
    ) {
      await store.put(run);
      if (events === undefined) return;
      const event: AgentRunEventV1 = {
        ...(commandId === undefined ? {} : { command_id: commandId }),
        run_id: run.request.run_id,
        sequence,
        ...(taskId === undefined ? {} : { task_id: taskId }),
        type,
      };
      sequence += 1;
      await events.emit(Object.freeze(event));
    },
    async persist(run: AgentRunV1) {
      await store.put(run);
    },
  });
}

function initialRun(request: AgentRunRequestV1, timestamp: string): AgentRunV1 {
  return agentRunSchema.parse({
    artifacts: [],
    created_at: timestamp,
    request,
    revision: 0,
    schema_version: 1,
    status: "created",
    tasks: request.tasks.map((specification) => ({
      artifacts: [],
      attempts: 0,
      observations: [],
      specification,
      status: "pending",
    })),
    updated_at: timestamp,
  });
}

function updateRun(
  run: AgentRunV1,
  update: Partial<Pick<AgentRunV1, "artifacts" | "status" | "summary" | "tasks">>,
  timestamp: string,
): AgentRunV1 {
  return agentRunSchema.parse({
    ...run,
    ...update,
    revision: run.revision + 1,
    updated_at: timestamp,
  });
}

function replaceTask(
  run: AgentRunV1,
  taskId: string,
  update: (task: AgentTaskRecordV1) => AgentTaskRecordV1,
  timestamp: string,
): AgentRunV1 {
  return updateRun(run, {
    tasks: run.tasks.map((task) => task.specification.id === taskId ? update(task) : task),
  }, timestamp);
}

function failTask(run: AgentRunV1, taskId: string, summary: string, timestamp: string): AgentRunV1 {
  return replaceTask(run, taskId, (task) => ({ ...task, status: "failed", summary }), timestamp);
}

function cancelRun(run: AgentRunV1, timestamp: string): AgentRunV1 {
  return updateRun(run, {
    status: "cancelled",
    summary: "Agent run was cancelled.",
    tasks: run.tasks.map((task) =>
      task.status === "pending" || task.status === "running"
        ? { ...task, status: "cancelled" as const }
        : task
    ),
  }, timestamp);
}

function exhaustTimeBudget(run: AgentRunV1, timestamp: string): AgentRunV1 {
  const summary = "The Agent run time budget was exhausted.";
  return updateRun(run, {
    status: "failed",
    summary,
    tasks: run.tasks.map((task) =>
      task.status === "pending" || task.status === "running"
        ? { ...task, status: "failed" as const, summary }
        : task
    ),
  }, timestamp);
}

function taskById(run: AgentRunV1, taskId: string): AgentTaskRecordV1 {
  const task = run.tasks.find((entry) => entry.specification.id === taskId);
  if (task === undefined) throw new Error("Agent task was not found");
  return task;
}

function readyTasks(run: AgentRunV1): readonly AgentTaskRecordV1[] {
  const completed = new Set(run.tasks
    .filter((task) => task.status === "completed")
    .map((task) => task.specification.id));
  return run.tasks.filter((task) =>
    task.status === "pending" && task.specification.depends_on.every((dependency) => completed.has(dependency))
  );
}

function mergeArtifacts(artifacts: readonly AgentArtifactV1[]): readonly AgentArtifactV1[] {
  const seen = new Set<string>();
  return artifacts.filter((artifact) => {
    if (seen.has(artifact.artifact_id)) return false;
    seen.add(artifact.artifact_id);
    return true;
  });
}

function validateCompletion(run: AgentRunV1, artifacts: readonly AgentArtifactV1[]): string | undefined {
  if (run.tasks.some((task) => task.status !== "completed")) {
    return "The manager Agent attempted to finish before every task completed.";
  }
  if (new Set(artifacts.map((artifact) => artifact.artifact_id)).size !== artifacts.length) {
    return "The manager Agent attempted to finish with duplicate artifact identities.";
  }
  const persisted = new Map(run.artifacts.map((artifact) => [artifact.artifact_id, artifact]));
  if (artifacts.some((artifact) => {
    const stored = persisted.get(artifact.artifact_id);
    return stored === undefined ||
      stored.digest !== artifact.digest ||
      stored.kind !== artifact.kind ||
      stored.label !== artifact.label;
  })) {
    return "The manager Agent attempted to finish with an unverified artifact.";
  }
  const kinds = new Set(artifacts.map((artifact) => artifact.kind));
  if (run.request.required_artifact_kinds.some((kind) => !kinds.has(kind))) {
    return "The manager Agent attempted to finish without every required artifact kind.";
  }
  return undefined;
}
