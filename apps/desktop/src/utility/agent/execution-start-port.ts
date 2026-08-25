import { createHash } from "node:crypto";

import { budgetPolicySchema } from "@onepix/agent-contracts";
import {
  AgentExecutionStartRetryableError,
  parseAgentExecutionRequest,
  type AgentExecutionApprovalGrantV1,
  type AgentExecutionRequestV1,
  type AgentExecutionStartPort,
} from "@onepix/agent-planning";
import type { ManagedAgentExecutionDelegatePort } from "@onepix/agent-execution";
import type { DesktopBatchCreateInputV2 } from "@onepix/contracts/batch";
import {
  pipelineRequestSchema,
  taskIdSchema,
  type PipelineRequestV1,
  type TaskId,
} from "@onepix/domain";

export interface DesktopAgentBatchStartRequest {
  readonly batch_id: TaskId;
  readonly child_task_ids: readonly TaskId[];
  readonly input: DesktopBatchCreateInputV2;
}

export interface DesktopAgentExecutionStartDependencies {
  readonly batches: {
    start(request: DesktopAgentBatchStartRequest, signal: AbortSignal): Promise<void>;
  };
  readonly tasks: {
    cancel(taskId: TaskId): Promise<void>;
    start(
      taskId: TaskId,
      request: PipelineRequestV1,
      options: { readonly provider_invocation_scope: "agent-interactive" },
    ): Promise<void>;
  };
  readonly resourceUsage?: {
    bindBeforeStart(idempotencyKey: string, taskId: TaskId): Promise<void>;
  };
  readonly workspace: {
    bindBeforeStart(idempotencyKey: string, taskId: TaskId): Promise<void>;
    ownsRollback(value: unknown): value is object;
    retryRollback(rollback: object): Promise<void>;
  };
}

export class DesktopAgentExecutionStartPort
implements AgentExecutionStartPort, ManagedAgentExecutionDelegatePort {
  readonly #activeBatches = new Map<TaskId, AbortController>();
  readonly #activeTasks = new Set<TaskId>();
  readonly #dependencies: DesktopAgentExecutionStartDependencies;
  readonly #disposedRollbackRetries = new Map<
    string,
    Promise<{ readonly pipeline_task_id: string }>
  >();
  readonly #rollbackRetries = new Map<string, Promise<void>>();
  readonly #rollbacks = new Map<string, object>();
  readonly #starts = new Map<string, Promise<{ readonly pipeline_task_id: string }>>();
  #disposed = false;

  constructor(dependencies: DesktopAgentExecutionStartDependencies) {
    this.#dependencies = dependencies;
  }

  retryPending(options: { readonly idempotency_key: string }): Promise<void> {
    const key = parseIdempotencyKey(options.idempotency_key);
    const rollback = this.#rollbacks.get(key);
    if (rollback === undefined) return Promise.resolve();
    const current = this.#rollbackRetries.get(key);
    if (current !== undefined) return current;
    const retry = this.#retryRetained(key, rollback).finally(() => {
      this.#rollbackRetries.delete(key);
    });
    this.#rollbackRetries.set(key, retry);
    return retry;
  }

  start(
    rawRequest: AgentExecutionRequestV1,
    options: {
      readonly approval: AgentExecutionApprovalGrantV1;
      readonly idempotency_key: string;
      readonly provider_invocation_scope?: "agent-interactive";
    },
  ): Promise<{ readonly pipeline_task_id: string }> {
    if (this.#disposed) {
      let key: string;
      try {
        key = parseIdempotencyKey(options.idempotency_key);
      } catch {
        return Promise.reject(new Error("agent_start_disposed"));
      }
      const rollback = this.#rollbacks.get(key);
      if (rollback === undefined) {
        return Promise.reject(new Error("agent_start_disposed"));
      }
      const current = this.#disposedRollbackRetries.get(key);
      if (current !== undefined) return current;
      const retry = this.#retryAfterDispose(key).finally(() => {
        this.#disposedRollbackRetries.delete(key);
      });
      this.#disposedRollbackRetries.set(key, retry);
      return retry;
    }
    const request = parseAgentExecutionRequest(rawRequest);
    const key = parseIdempotencyKey(options.idempotency_key);
    parseApprovalGrant(options.approval, key);
    if (options.provider_invocation_scope !== "agent-interactive") {
      return Promise.reject(new Error("agent_start_provider_scope_invalid"));
    }
    const current = this.#starts.get(key);
    if (current !== undefined) return current;
    const started = this.#start(request, key).catch((error) => {
      this.#starts.delete(key);
      if (this.#dependencies.workspace.ownsRollback(error)) {
        this.#rollbacks.set(key, error);
        throw new AgentExecutionStartRetryableError();
      }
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
    if (this.#rollbacks.has(idempotencyKey)) {
      await this.retryPending({ idempotency_key: idempotencyKey });
      if (this.#disposed) throw new Error("agent_start_disposed");
    }
    await this.#dependencies.workspace.bindBeforeStart(idempotencyKey, taskId);
    if (this.#disposed) throw new Error("agent_start_disposed");
    if (this.#dependencies.resourceUsage !== undefined) {
      await this.#dependencies.resourceUsage.bindBeforeStart(idempotencyKey, taskId);
      if (this.#disposed) throw new Error("agent_start_disposed");
    }
    if (request.kind === "batch") {
      const childTaskIds = Object.freeze(request.input.topics.map((_, index) =>
        stableTaskId(idempotencyKey, `child-${index}`)
      ));
      const controller = new AbortController();
      this.#activeBatches.set(taskId, controller);
      let completion: Promise<void>;
      try {
        completion = this.#dependencies.batches.start(Object.freeze({
          batch_id: taskId,
          child_task_ids: childTaskIds,
          input: request.input,
        }), controller.signal);
      } catch (error) {
        this.#activeBatches.delete(taskId);
        throw error;
      }
      void completion.catch(() => undefined).finally(() => {
        if (this.#activeBatches.get(taskId) === controller) {
          this.#activeBatches.delete(taskId);
        }
      });
    } else {
      const pipelineRequest = pipelineRequestSchema.parse({
        input: request.input,
        pipeline_id: request.kind,
        pipeline_version: "1.0.0",
        schema_version: 1,
      });
      this.#activeTasks.add(taskId);
      let completion: Promise<void>;
      try {
        completion = this.#dependencies.tasks.start(taskId, pipelineRequest, {
          provider_invocation_scope: "agent-interactive",
        });
      } catch (error) {
        this.#activeTasks.delete(taskId);
        throw error;
      }
      void completion.catch(() => undefined).finally(() => {
        this.#activeTasks.delete(taskId);
      });
    }
    return Object.freeze({ pipeline_task_id: taskId });
  }

  async #retryAfterDispose(
    idempotencyKey: string,
  ): Promise<{ readonly pipeline_task_id: string }> {
    await this.retryPending({ idempotency_key: idempotencyKey });
    throw new Error("agent_start_disposed");
  }

  async #retryRetained(
    idempotencyKey: string,
    rollback: object,
  ): Promise<void> {
    try {
      await this.#dependencies.workspace.retryRollback(rollback);
    } catch (error) {
      if (this.#dependencies.workspace.ownsRollback(rollback)) {
        throw new AgentExecutionStartRetryableError();
      }
      this.#rollbacks.delete(idempotencyKey);
      throw createExecutionRollbackFailure();
    }
    this.#rollbacks.delete(idempotencyKey);
  }
}

function createExecutionRollbackFailure(): Error {
  const error = new Error("agent_execution_start_rollback_failed");
  error.stack = "Error: agent_execution_start_rollback_failed";
  return Object.freeze(error);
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
