import { createHash } from "node:crypto";

import type { AgentSessionV1 } from "@onepix/agent-contracts";
import { canonicalJson } from "@onepix/agent-planning";
import {
  batchAdmissionSchema,
  batchCreateOutputSchema,
  type BatchAdmissionV1,
  type BatchAdmissionStore,
  type BatchCreateOutputV1,
  type BatchItemV1,
  type BatchSummaryReader,
} from "@onepix/application/batch";
import {
  batchActivitySchema,
  utilityEventSchema,
  type BatchActivityItemV1,
  type BatchActivityV1,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  onePixErrorRecordSchema,
  taskIdSchema,
  type OnePixErrorRecord,
  type TaskId,
} from "@onepix/domain";

import type {
  UtilityBatchPreparedExecution,
  UtilityBatchProgressObserver,
  UtilityBatchService,
} from "../batch/service.js";
import type {
  DesktopAgentAcceptedExecution,
  DesktopAgentBatchStartRequest,
} from "./execution-start-port.js";

const batchInputFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "INPUT_INVALID",
  message: "Invalid batch request",
  retryable: false,
}));
const batchStorageFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "STORAGE_FAILED",
  message: "Batch summary storage failed",
  retryable: false,
}));
const batchWorkflowFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Batch execution failed",
  retryable: false,
}));

interface ActiveAgentBatch {
  readonly controller: AbortController;
  items: BatchActivityItemV1[];
  readonly removeOuterAbort: () => void;
  phase: "cancelling" | "running";
  readonly request: DesktopAgentBatchStartRequest;
  sequence: number;
  summary: BatchCreateOutputV1 | undefined;
}

export interface AgentBatchExecutionRuntimeDependencies {
  readonly admissions: BatchAdmissionStore;
  readonly authorizeRecovery: (
    admission: ReturnType<typeof batchAdmissionSchema.parse>,
  ) => Promise<AgentBatchRecoveryClassification>;
  readonly clock: { now(): Date };
  readonly publish: (event: UtilityEvent) => void;
  readonly service: UtilityBatchService;
  readonly summaries: BatchSummaryReader;
}

/**
 * Runs Agent-created batches through the same observable Batch event contract
 * as direct creation while retaining a cancellation owner inside Utility.
 */
export class AgentBatchExecutionRuntime {
  readonly #active = new Map<TaskId, ActiveAgentBatch>();
  readonly #dependencies: AgentBatchExecutionRuntimeDependencies;
  #initialization: Promise<readonly TaskId[]> | undefined;

  constructor(dependencies: AgentBatchExecutionRuntimeDependencies) {
    this.#dependencies = dependencies;
  }

  start(
    rawRequest: DesktopAgentBatchStartRequest,
    outerSignal: AbortSignal,
  ): DesktopAgentAcceptedExecution {
    const request = parseRequest(rawRequest);
    return this.#begin(request, outerSignal, true);
  }

  initialize(): Promise<readonly TaskId[]> {
    this.#initialization ??= this.#recover();
    return this.#initialization;
  }

  dispose(): void {
    for (const state of this.#active.values()) {
      state.controller.abort(new DOMException("Batch interrupted", "AbortError"));
    }
  }

  #begin(
    request: DesktopAgentBatchStartRequest,
    outerSignal: AbortSignal,
    persistAdmission: boolean,
    recoverySnapshot?: unknown,
  ): DesktopAgentAcceptedExecution {
    if (outerSignal.aborted) throw new DOMException("Batch interrupted", "AbortError");
    if (this.#active.has(request.batch_id)) throw batchInputFailure;
    const controller = new AbortController();
    const abort = () => controller.abort(outerSignal.reason);
    outerSignal.addEventListener("abort", abort, { once: true });
    const state: ActiveAgentBatch = {
      controller,
      items: pendingItems(request.input.topics.length),
      removeOuterAbort: () => outerSignal.removeEventListener("abort", abort),
      phase: "running",
      request,
      sequence: 0,
      summary: undefined,
    };
    this.#active.set(request.batch_id, state);
    const executionRequest = {
      batchId: request.batch_id,
      childTaskIds: request.child_task_ids,
      input: request.input,
      providerInvocationScope: "agent-interactive" as const,
    };
    const prepared: Promise<UtilityBatchPreparedExecution> =
      this.#dependencies.service.prepare === undefined
      ? Promise.resolve({
          async activate() {},
          execute: (signal: AbortSignal, observer: UtilityBatchProgressObserver) =>
            this.#dependencies.service.execute(executionRequest, signal, observer),
          async release() {},
        })
      : this.#dependencies.service.prepare(
          executionRequest,
          persistAdmission ? undefined : { recoverySnapshot },
        );
    const accepted = persistAdmission
      ? prepared.then(async (operation) => {
          await this.#dependencies.admissions.save(batchAdmissionSchema.parse({
            batch_id: request.batch_id,
            child_task_ids: request.child_task_ids,
            input: request.input,
            ...(operation.snapshot_id === undefined
              ? {}
              : {
                  provider_snapshot: operation.snapshot,
                  provider_snapshot_id: operation.snapshot_id,
                }),
            schema_version: 1,
            source: request.source,
          }));
          await operation.activate();
        })
      : prepared.then((operation) => operation.activate());
    void accepted.catch(async () => {
      try {
        await (await prepared).release();
      } catch {
        // Admission failure remains the primary error.
      }
    });
    const completion = accepted.then(async () => {
      this.#tryPost(state, activity(state, "running"));
      const observer: UtilityBatchProgressObserver = {
        itemStarted: (index, taskId) => this.#itemStarted(state, index, taskId),
        itemSettled: (item) => this.#itemSettled(state, item),
        summaryReady: (result) => this.#summaryReady(state, result),
      };
      try {
        const result = await (await prepared).execute(controller.signal, observer);
        if (!this.#isLive(state)) return;
        state.summary = result;
        state.items = projectSummary(state, result);
        await this.#dependencies.admissions.complete(request.batch_id);
        const phase = result.counts.cancelled > 0 || result.counts.not_started > 0
          ? "cancelled" as const
          : "completed" as const;
        this.#tryPost(state, activity(state, phase));
      } catch (error) {
        if (!this.#isLive(state)) return;
        this.#tryPost(state, failedActivity(state, normalizeFailure(error)), "batch.failed");
      }
    }).finally(() => {
      state.removeOuterAbort();
      if (this.#active.get(request.batch_id) === state) {
        this.#active.delete(request.batch_id);
      }
    });
    return Object.freeze({ accepted, completion });
  }

  cancel(rawBatchId: TaskId): boolean {
    const batchId = taskIdSchema.parse(rawBatchId);
    const state = this.#active.get(batchId);
    if (state === undefined || state.controller.signal.aborted) return false;
    state.phase = "cancelling";
    this.#tryPost(state, activity(state, "cancelling"));
    state.controller.abort(new DOMException("Batch cancelled", "AbortError"));
    return true;
  }

  #isLive(state: ActiveAgentBatch): boolean {
    return this.#active.get(state.request.batch_id) === state;
  }

  async #recover(): Promise<readonly TaskId[]> {
    const recovered: TaskId[] = [];
    const admissions = await this.#dependencies.admissions.list();
    for (const admission of admissions) {
      const classification = await this.#dependencies.authorizeRecovery(admission);
      if (classification === "invalid") throw batchStorageFailure;
      const summary = await this.#dependencies.summaries.load(admission.batch_id);
      if (summary !== undefined) {
        assertSummaryOwnership(admission, summary);
        await this.#discardRecovery(admission);
        await this.#dependencies.admissions.complete(admission.batch_id);
        continue;
      }
      if (classification === "rejected") {
        await this.#discardRecovery(admission);
        await this.#dependencies.admissions.complete(admission.batch_id);
        continue;
      }
      const request = parseRequest({
        batch_id: admission.batch_id,
        child_task_ids: admission.child_task_ids,
        input: admission.input,
        source: admission.source,
      });
      const operation = this.#begin(
        request,
        new AbortController().signal,
        false,
        admission.provider_snapshot,
      );
      void operation.completion.catch(() => undefined);
      await operation.accepted;
      recovered.push(request.batch_id);
    }
    return Object.freeze(recovered);
  }

  async #discardRecovery(admission: BatchAdmissionV1): Promise<void> {
    const discard = this.#dependencies.service.discardRecovery;
    if (discard === undefined) {
      if (admission.provider_snapshot_id !== undefined) throw batchStorageFailure;
      return;
    }
    await discard({
      batchId: admission.batch_id,
      childTaskIds: admission.child_task_ids,
      input: admission.input,
      providerInvocationScope: "agent-interactive",
    }, admission.provider_snapshot_id);
  }

  #itemStarted(state: ActiveAgentBatch, index: number, taskId: TaskId): void {
    if (
      !this.#isLive(state) ||
      state.controller.signal.aborted ||
      state.request.child_task_ids[index] !== taskId ||
      state.items[index]?.status !== "pending"
    ) return;
    const items = [...state.items];
    items[index] = { index, status: "running", task_id: taskId };
    state.items = items;
    this.#tryPost(state, activity(state, state.phase));
  }

  #itemSettled(state: ActiveAgentBatch, item: BatchItemV1): void {
    if (!this.#isLive(state)) return;
    const current = state.items[item.index];
    if (
      current?.status !== "running" ||
      item.task_id === null ||
      current.task_id !== item.task_id ||
      state.request.child_task_ids[item.index] !== item.task_id
    ) return;
    const items = [...state.items];
    items[item.index] = projectItem(item);
    state.items = items;
    this.#tryPost(state, activity(state, state.phase));
  }

  #summaryReady(state: ActiveAgentBatch, result: BatchCreateOutputV1): void {
    if (!this.#isLive(state)) return;
    state.items = projectSummary(state, result);
    state.summary = result;
  }

  #post(
    state: ActiveAgentBatch,
    value: BatchActivityV1,
    type: "batch.event" | "batch.failed" = "batch.event",
  ): void {
    const sequence = state.sequence;
    state.sequence += 1;
    this.#dependencies.publish(utilityEventSchema.parse({
      activity: value,
      batch_id: state.request.batch_id,
      request_id: `agent_batch_${state.request.batch_id}_${sequence}`,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
      type,
    }));
  }

  #tryPost(
    state: ActiveAgentBatch,
    value: BatchActivityV1,
    type: "batch.event" | "batch.failed" = "batch.event",
  ): void {
    try {
      this.#post(state, value, type);
    } catch {
      // Durable admission and execution must not depend on observational IPC delivery.
    }
  }
}

function parseRequest(request: DesktopAgentBatchStartRequest): DesktopAgentBatchStartRequest {
  const parsed = batchAdmissionSchema.safeParse({
    batch_id: taskIdSchema.safeParse(request.batch_id).success ? request.batch_id : undefined,
    child_task_ids: request.child_task_ids,
    input: request.input,
    schema_version: 1,
    source: request.source,
  });
  if (!parsed.success || parsed.data.source === undefined) throw batchInputFailure;
  return Object.freeze({
    batch_id: parsed.data.batch_id,
    child_task_ids: Object.freeze(parsed.data.child_task_ids),
    input: parsed.data.input,
    source: parsed.data.source,
  });
}

function pendingItems(total: number): BatchActivityItemV1[] {
  return Array.from({ length: total }, (_, index) => ({ index, status: "pending" as const }));
}

function projectItem(item: BatchItemV1): BatchActivityItemV1 {
  switch (item.status) {
    case "not_started": return { index: item.index, status: item.status };
    case "succeeded": return { index: item.index, status: item.status, task_id: item.task_id };
    case "failed":
    case "cancelled":
      return { error: item.error, index: item.index, status: item.status, task_id: item.task_id };
  }
}

function projectSummary(
  state: ActiveAgentBatch,
  result: BatchCreateOutputV1,
): BatchActivityItemV1[] {
  if (
    result.batch_id !== state.request.batch_id ||
    result.items.length !== state.request.input.topics.length
  ) throw batchWorkflowFailure;
  return result.items.map(projectItem);
}

function activity(
  state: ActiveAgentBatch,
  phase: BatchActivityV1["phase"],
  error?: OnePixErrorRecord,
): BatchActivityV1 {
  const running = state.items.find((item) => item.status === "running");
  const completed = state.items.filter((item) => [
    "succeeded", "failed", "cancelled", "not_started",
  ].includes(item.status)).length;
  return batchActivitySchema.parse({
    active_index: running?.index ?? null,
    batch_id: state.request.batch_id,
    completed,
    ...(error === undefined ? {} : { error }),
    items: state.items,
    phase,
    schema_version: 1,
    total: state.request.input.topics.length,
  });
}

function failedActivity(
  state: ActiveAgentBatch,
  error: OnePixErrorRecord,
): BatchActivityV1 {
  if (state.summary !== undefined) {
    state.items = projectSummary(state, state.summary);
  } else {
    state.items = state.items.map((item) => item.status === "running"
      ? {
          error: batchWorkflowFailure,
          index: item.index,
          status: "failed" as const,
          task_id: item.task_id,
        }
      : item);
  }
  return activity(state, "failed", error);
}

function normalizeFailure(error: unknown): OnePixErrorRecord {
  const parsed = onePixErrorRecordSchema.safeParse(error);
  if (!parsed.success) return batchWorkflowFailure;
  if (parsed.data.code === "INPUT_INVALID") return batchInputFailure;
  if (parsed.data.code === "STORAGE_FAILED") return batchStorageFailure;
  return batchWorkflowFailure;
}

export type AgentBatchRecoveryClassification = "authorized" | "invalid" | "rejected";

export function classifyAgentBatchAdmissionRecovery(
  session: AgentSessionV1 | undefined,
  admission: BatchAdmissionV1,
): AgentBatchRecoveryClassification {
  const source = admission.source;
  const bundle = session?.bundle;
  const executionRequest = bundle?.execution_request;
  const identityMatches = session !== undefined &&
    session.approval_id === source.approval_id &&
    bundle !== undefined &&
    session.agent_session_id === source.agent_session_id &&
    bundle.agent_session_id === source.agent_session_id &&
    bundle.bundle_digest === source.bundle_digest &&
    bundle.context_digest === source.context_digest &&
    bundle.plan_id === source.plan_id &&
    stableAgentTaskId(source.bundle_digest, "root") === admission.batch_id &&
    admission.child_task_ids.every((taskId, index) =>
      taskId === stableAgentTaskId(source.bundle_digest, `child-${index}`)
    ) &&
    executionRequest?.kind === "batch" &&
    canonicalJson(executionRequest.input) === canonicalJson(admission.input);
  if (!identityMatches) return "invalid";
  if (session.status === "started") {
    return session.pipeline_task_id === admission.batch_id ? "authorized" : "invalid";
  }
  return ["cancelled", "failed", "interrupted"].includes(session.status)
    ? "rejected"
    : "invalid";
}

function assertSummaryOwnership(
  admission: BatchAdmissionV1,
  rawSummary: BatchCreateOutputV1,
): void {
  const parsed = batchCreateOutputSchema.safeParse(rawSummary);
  if (!parsed.success) throw batchStorageFailure;
  const summary = parsed.data;
  if (
    summary.batch_id !== admission.batch_id ||
    summary.items.length !== admission.child_task_ids.length ||
    summary.items.some((item, index) =>
      item.topic !== admission.input.topics[index] ||
      (item.task_id !== null && item.task_id !== admission.child_task_ids[index])
    )
  ) throw batchStorageFailure;
}

function stableAgentTaskId(bundleDigest: string, scope: string): string {
  const digest = createHash("sha256")
    .update(`${bundleDigest}:${scope}`, "utf8")
    .digest("hex");
  return `task_${digest.slice(0, 26)}`;
}
