import {z} from "zod";
import {
  utilityEventSchema,
  type BatchActivityV1,
  type TaskSessionDesktopErrorV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";

import type { CreationTaskSessionService as UtilityTaskSessionService } from "./creation-service.js";

type TaskSessionCommand = Extract<UtilityCommand, { type: `task-session.${string}` }>;

export interface TaskSessionReadFailureDiagnostic {
  readonly schema_version:1;readonly operation:"get"|"list";
  readonly code:TaskSessionDesktopErrorV1["code"];readonly retryable:boolean;
  readonly reason:"execution_busy"|"quality_snapshot_changed"|"phase_snapshot_changed"|"source_authority_changed"|"view_cursor_changed"|"journal_owner_mismatch"|"schema_invalid"|"unknown";
}
export interface UtilityTaskSessionHostDependencies {
  readonly recordReadFailure?:(record:TaskSessionReadFailureDiagnostic)=>void;
  readonly clock: { now(): Date };
  readonly post: (event: UtilityEvent) => void;
  readonly service: Pick<UtilityTaskSessionService,"creationPolicy"|"creationContinue"|"creationEdit"|"creationUndo"|"creationRedo"|"creationConfirmReview"|"creationAssessment"|"creationSeriesAdoption"|"creationBudgetExpand"|"creationNewIntent"|"initialize"|"subscribe"|"observeBatchActivity"|"observeRunOutcome"|"approve"|"cancel"|"createAgent"|"createManual"|"delete"|"generate"|"get"|"list"|"reject"|"send"|"update">;
}

export class UtilityTaskSessionHost {
  readonly #dependencies: UtilityTaskSessionHostDependencies;
  #disposeSubscription: (() => void) | undefined;
  #disposed = false;

  constructor(dependencies: UtilityTaskSessionHostDependencies) {
    this.#dependencies = dependencies;
  }

  async initialize(): Promise<void> {
    if (this.#disposed) throw new Error("task_session_host_disposed");
    await this.#dependencies.service.initialize();
    this.#disposeSubscription ??= this.#dependencies.service.subscribe((event) => {
      if (this.#disposed) return;
      this.#post({
        event,
        request_id: `task_session_changed_${event.task_session_id}_${event.sequence}`,
        schema_version: 1,
        timestamp: this.#dependencies.clock.now().toISOString(),
        type: "task-session.changed",
      });
    });
  }

  async observeRunOutcome(
    taskId: TaskId,
    outcome: "cancelled" | "completed" | "failed",
  ): Promise<void> {
    await this.#dependencies.service.observeRunOutcome(taskId, outcome);
  }

  async observeBatchActivity(activity: BatchActivityV1): Promise<void> {
    await this.#dependencies.service.observeBatchActivity(activity);
  }

  async handle(rawCommand: UtilityCommand): Promise<void> {
    if (!rawCommand.type.startsWith("task-session.")) {
      throw new Error("task_session_command_invalid");
    }
    const command = rawCommand as TaskSessionCommand;
    if (this.#disposed) {
      this.#postFailure(command.request_id, "unavailable", true);
      return;
    }
    try {
      switch (command.type) {
        case "task-session.creation-budget-expand":
          this.#postDetail(command, await this.#dependencies.service.creationBudgetExpand(command.request));
          return;
        case "task-session.creation-new-intent":
          this.#postDetail(command, await this.#dependencies.service.creationNewIntent(command.request));
          return;

        case "task-session.creation-policy":
          this.#postDetail(command, await this.#dependencies.service.creationPolicy(command.request));
          return;
        case "task-session.creation-continue":
          this.#postDetail(command, await this.#dependencies.service.creationContinue(command.request));
          return;
        case "task-session.creation-edit":
          this.#postDetail(command, await this.#dependencies.service.creationEdit(command.request));
          return;
        case "task-session.creation-undo":
          this.#postDetail(command, await this.#dependencies.service.creationUndo(command.request));
          return;
        case "task-session.creation-redo":
          this.#postDetail(command, await this.#dependencies.service.creationRedo(command.request));
          return;
        case "task-session.creation-assessment":
          this.#postDetail(command,await this.#dependencies.service.creationAssessment(command.request));
          return;
        case "task-session.creation-series-adoption":
          this.#postDetail(command, await this.#dependencies.service.creationSeriesAdoption(command.request));
          return;
        case "task-session.creation-confirm-review":
          this.#postDetail(command, await this.#dependencies.service.creationConfirmReview(command.request));
          return;

        case "task-session.approve":
          this.#postDetail(command, await this.#dependencies.service.approve(command.request));
          return;
        case "task-session.cancel":
          this.#postDetail(command, await this.#dependencies.service.cancel(command.request));
          return;
        case "task-session.create-agent":
          this.#postDetail(command, await this.#dependencies.service.createAgent(command.request));
          return;
        case "task-session.create-manual":
          this.#postDetail(command, await this.#dependencies.service.createManual(command.request));
          return;
        case "task-session.delete":
          this.#post({
            request_id: command.request_id,
            result: await this.#dependencies.service.delete(command.request),
            schema_version: 1,
            timestamp: this.#dependencies.clock.now().toISOString(),
            type: "task-session.deleted",
          });
          return;
        case "task-session.generate":
          this.#postDetail(command, await this.#dependencies.service.generate(command.request));
          return;
        case "task-session.get":
          this.#postDetail(command, await this.#dependencies.service.get(command.request));
          return;
        case "task-session.list":
          this.#post({
            page: await this.#dependencies.service.list(command.request),
            request_id: command.request_id,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now().toISOString(),
            type: "task-session.listed",
          });
          return;
        case "task-session.reject":
          this.#postDetail(command, await this.#dependencies.service.reject(command.request));
          return;
        case "task-session.send":
          this.#postDetail(command, await this.#dependencies.service.send(command.request));
          return;
        case "task-session.update":
          this.#postDetail(command, await this.#dependencies.service.update(command.request));
          return;
      }
    } catch (error) {
      const normalized = normalizeFailure(error);
      if(this.#dependencies.recordReadFailure&&(command.type==="task-session.get"||command.type==="task-session.list")){
        try{
          const reasons=new Map<string,TaskSessionReadFailureDiagnostic["reason"]>([["quality_view_publication_mismatch","quality_snapshot_changed"],["phase_preview_projection_mismatch","phase_snapshot_changed"],["source_view_authority_changed","source_authority_changed"],["Creation view cursor revision mismatch","view_cursor_changed"],["Creation journal ownership mismatch","journal_owner_mismatch"]]);
          const reason=error!==null&&typeof error==="object"&&"code" in error&&error.code==="EXECUTION_BUSY"?"execution_busy":error instanceof z.ZodError?"schema_invalid":error instanceof Error?reasons.get(error.message)??"unknown":"unknown";
          this.#dependencies.recordReadFailure({schema_version:1,operation:command.type==="task-session.get"?"get":"list",code:normalized.code,retryable:normalized.retryable,reason});
        }catch{/* Classification and observation never change the original failure. */}
      }
      this.#postFailure(command.request_id, normalized.code, normalized.retryable);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeSubscription?.();
    this.#disposeSubscription = undefined;
  }

  #postDetail(
    command: TaskSessionCommand,
    detail: Awaited<ReturnType<UtilityTaskSessionService["get"]>>,
  ): void {
    this.#post({
      detail,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
      type: "task-session.detail",
    });
  }

  #postFailure(
    requestId: string,
    code: TaskSessionDesktopErrorV1["code"],
    retryable: boolean,
  ): void {
    this.#post({
      error: { code, retryable },
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
      type: "task-session.failed",
    });
  }

  #post(event: unknown): void {
    this.#dependencies.post(utilityEventSchema.parse(event));
  }
}

function normalizeFailure(error: unknown): TaskSessionDesktopErrorV1 {
  const code = error !== null && typeof error === "object" && "code" in error
    ? Reflect.get(error, "code")
    : undefined;
  if (typeof code === "string") {
    if (code === "EXECUTION_BUSY") return { code: "conflict", retryable: true };
    if (code === "TASK_CANCELLED") return { code: "cancelled", retryable: true };
    if (code.includes("CONFLICT")) return { code: "conflict", retryable: true };
    if (code.includes("NOT_FOUND")) return { code: "not_found", retryable: false };
    if (code.includes("storage") || code.includes("record")) {
      return { code: "storage_error", retryable: true };
    }
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return { code: "cancelled", retryable: true };
  }
  return { code: "internal_error", retryable: true };
}
