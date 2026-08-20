import { createHash } from "node:crypto";

import { budgetPolicySchema } from "@onepix/agent-contracts";
import {
  parseAgentExecutionRequest,
  type AgentExecutionApprovalGrantV1,
  type AgentExecutionRequestV1,
  type AgentExecutionStartPort,
} from "@onepix/agent-planning";
import type { DesktopBatchCreateInputV1 } from "@onepix/contracts";
import {
  pipelineRequestSchema,
  taskIdSchema,
  type PipelineRequestV1,
  type TaskId,
} from "@onepix/domain";

export interface DesktopAgentBatchStartRequest {
  readonly batch_id: TaskId;
  readonly child_task_ids: readonly TaskId[];
  readonly input: DesktopBatchCreateInputV1;
}

export interface DesktopAgentExecutionStartDependencies {
  readonly batches: {
    start(request: DesktopAgentBatchStartRequest, signal: AbortSignal): Promise<void>;
  };
  readonly tasks: {
    cancel(taskId: TaskId): Promise<void>;
    start(taskId: TaskId, request: PipelineRequestV1): Promise<void>;
  };
}

export class DesktopAgentExecutionStartPort implements AgentExecutionStartPort {
  readonly #activeBatches = new Map<TaskId, AbortController>();
  readonly #activeTasks = new Set<TaskId>();
  readonly #dependencies: DesktopAgentExecutionStartDependencies;
  readonly #starts = new Map<string, Promise<{ readonly pipeline_task_id: string }>>();
  #disposed = false;

  constructor(dependencies: DesktopAgentExecutionStartDependencies) {
    this.#dependencies = dependencies;
  }

  start(
    rawRequest: AgentExecutionRequestV1,
    options: {
      readonly approval: AgentExecutionApprovalGrantV1;
      readonly idempotency_key: string;
    },
  ): Promise<{ readonly pipeline_task_id: string }> {
    if (this.#disposed) return Promise.reject(new Error("agent_start_disposed"));
    const request = parseAgentExecutionRequest(rawRequest);
    const key = parseIdempotencyKey(options.idempotency_key);
    parseApprovalGrant(options.approval, key);
    const current = this.#starts.get(key);
    if (current !== undefined) return current;
    const started = this.#start(request, key).catch((error) => {
      this.#starts.delete(key);
      throw error;
    });
    this.#starts.set(key, started);
    return started;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const controller of this.#activeBatches.values()) controller.abort();
    this.#activeBatches.clear();
    const taskIds = [...this.#activeTasks];
    this.#activeTasks.clear();
    for (const taskId of taskIds) {
      void this.#dependencies.tasks.cancel(taskId).catch(() => undefined);
    }
  }

  async #start(
    request: AgentExecutionRequestV1,
    idempotencyKey: string,
  ): Promise<{ readonly pipeline_task_id: string }> {
    const taskId = stableTaskId(idempotencyKey, "root");
    if (request.kind === "batch") {
      const childTaskIds = Object.freeze(request.input.topics.map((_, index) =>
        stableTaskId(idempotencyKey, `child-${index}`)
      ));
      const controller = new AbortController();
      this.#activeBatches.set(taskId, controller);
      try {
        await this.#dependencies.batches.start(Object.freeze({
          batch_id: taskId,
          child_task_ids: childTaskIds,
          input: request.input,
        }), controller.signal);
      } finally {
        if (this.#activeBatches.get(taskId) === controller) {
          this.#activeBatches.delete(taskId);
        }
      }
    } else {
      const pipelineRequest = pipelineRequestSchema.parse({
        input: request.input,
        pipeline_id: request.kind,
        pipeline_version: "1.0.0",
        schema_version: 1,
      });
      this.#activeTasks.add(taskId);
      try {
        await this.#dependencies.tasks.start(taskId, pipelineRequest);
      } finally {
        this.#activeTasks.delete(taskId);
      }
    }
    return Object.freeze({ pipeline_task_id: taskId });
  }
}

function parseApprovalGrant(value: AgentExecutionApprovalGrantV1, key: string): void {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.approval_id !== "string" ||
    value.approval_id.length < 1 ||
    value.approval_id.length > 128 ||
    value.bundle_digest !== key
  ) {
    throw new Error("agent_start_approval_invalid");
  }
  budgetPolicySchema.parse(value.budget);
}

function parseIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error("agent_start_idempotency_key_invalid");
  }
  return value;
}

function stableTaskId(key: string, scope: string): TaskId {
  const digest = createHash("sha256").update(`${key}:${scope}`, "utf8").digest("hex");
  return taskIdSchema.parse(`task_${digest.slice(0, 26)}`);
}
