import type {UtilitySeriesProductionTaskServiceFactory} from "./series/services.js";
import type {UtilityShortDramaTaskServiceFactory} from "./short-drama/services.js";
import {createHash,randomUUID} from "node:crypto";
import type {UtilityAssetPreparationTaskServiceFactory} from "./assets/preparation-services.js";
import {canonicalCreationValue} from "@onepix/application";
import type {UtilityAssetAnalysisTaskServiceFactory} from "./task-session/creation-asset-analysis.js";
import {
  batchActivitySchema,
  utilityCommandSchema,
  providerModelCapabilityProbeResultV1Schema,
  utilityEventSchema,
  utilityStartupRequestId,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryUtilityDetailV1,
  type HistoryUtilityErrorV1,
  type HistoryVideoSaveGrantV1,
  type CloudDownloadRequestV1,
  type CloudDownloadResultV1,
  type HistoryVideoSaveResultV1,
  type ProviderUtilityControl,
  type UtilityCommand,
  type UtilityEvent,
  type BatchActivityItemV1,
  type BatchActivityV1,
} from "@onepix/contracts";

import type {
  CheckpointStore,
  BatchCreateOutputV1,
  BatchItemV1,
  JsonValue,
  MediaRecoveryService,
  PipelineExecutionObserver,
  PipelineExecutionOutcome,
  PipelineExecutionPort,
  RenderUseCaseRequest,
  TaskCoordinator,
  TaskEventPublisherPort,
} from "@onepix/application";
import {
  pipelineCheckpointSchema,pipelineRequestSchema,
  onePixErrorCodeSchema,
  onePixErrorRecordSchema,
  providerInvocationScopeSchema,
  pipelineReviewSchema,
  type PipelineReviewV1,
  type ContractVersion,
  type OnePixErrorRecord,
  type PipelineRequestV1,
  type PipelineEventV1,
  type ProviderInvocationScope,
  type PreviewRef,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import {
  ProviderOperationError,
  providerConfigSnapshotSchema,
  providerFailureToTaskError,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import { mediaLimits } from "@onepix/media";
import type { TaskUsageExecutionScope } from "./task-resource-usage.js";

import type { UtilityBridgeMessagePort } from "./media/preview-service.js";
import type {
  UtilityStandardTaskServiceFactory,
} from "./standard/services.js";
import type {
  UtilityAssetBasedTaskServiceFactory,
} from "./asset-based/services.js";
import type {
  UtilityDigitalHumanTaskServiceFactory,
} from "./digital-human/services.js";
import type {
  UtilityImageToVideoTaskServiceFactory,
} from "./image-to-video/services.js";
import type {
  UtilityActionTransferTaskServiceFactory,
} from "./action-transfer/services.js";
import type {
  UtilityAudioTranscriptionTaskServiceFactory,
} from "./transcription/services.js";
import type { CredentialBridgeMessagePort } from "../shared/provider-credential-bridge.js";
import type { BrowserResearchMessagePort } from "../shared/browser-research-bridge.js";
import type { ExternalSearchMessagePort } from "../shared/external-search-bridge.js";
import type {
  UtilityBatchProgressObserver,
  UtilityBatchService,
} from "./batch/service.js";
import type {
  ProviderRemovalReservationBarrier,
  ProviderRetainedReferenceQueries,
} from "./provider/profile-references.js";

export interface UtilityClock {
  now(): Date;
}

export interface UtilityPort {
  postMessage(message: UtilityEvent): void;
  onMessage(
    listener: (
      value: unknown,
      ports?: readonly UtilityBridgeMessagePort[],
    ) => void,
  ): () => void;
}

export interface UtilityRuntime {
  dispose(): void;
}

export interface UtilityRuntimeOptions {
  agentBatches?: {
    cancel(batchId: TaskId): boolean;
    dispose?(): void;
    initialize?(): Promise<readonly TaskId[] | void>;
  };
  agentService?: {
    dispose(): void;
    handle(command: UtilityCommand): Promise<void>;
    initialize(): Promise<unknown>;
  };
  batchService?: UtilityBatchService;
  workspace?: {
    attach(command: UtilityCommand, port: BrowserResearchMessagePort): void;
    dispose(): void;
  };
  browserResearch?: {
    attach(command: UtilityCommand, port: BrowserResearchMessagePort): void;
    dispose(): void;
  };
  coordinator?: TaskCoordinator;
  creation?: { start(taskId: TaskId, input: PipelineRequestV1, taskSessionId?: string, options?:{creation_authorization?:import("@onepix/domain").CreationAuthorizationV1}): Promise<void>; cancel?(taskId:TaskId):Promise<void>; resume?(taskId:TaskId):Promise<void> };
  credentialBridge?: {
    attach(command: UtilityCommand, port: CredentialBridgeMessagePort): void;
    dispose(): void;
  };
  externalSearch?: {
    attach(command: UtilityCommand, port: ExternalSearchMessagePort): void;
    dispose(): void;
  };
  mediaRecovery?: MediaRecoveryService;
  historyService?: UtilityHistoryService;
  taskResources?: {handle(command:UtilityCommand):Promise<void>;dispose():void};
  settleOwnedWork?(): Promise<void>;
  beginShutdown?(): void;
  onShutdown?(originalDrain?: Promise<PromiseSettledResult<void>[]>): void;
  previewService?: {
    render(
      input: RenderUseCaseRequest,
      signal: AbortSignal,
    ): Promise<PreviewRef>;
  };
  providerHost?: ProviderUtilityControl & {
    dispose?(): void;
  };
  providerReferences?: ProviderRetainedReferenceQueries;
  providerRemovals?: Pick<
    ProviderRemovalReservationBarrier,
    "assertProtected" | "dispose" | "protect" | "release" | "renew" | "reserveCredential" | "reserveProfile"
  >;
  renderBridge?: {
    attach(command: UtilityCommand, port: UtilityBridgeMessagePort): void;
    dispose(): void;
  };
  taskSessionService?: {
    dispose(): void;
    handle(command: UtilityCommand): Promise<void>;
    initialize(): Promise<void>;
    observeBatchActivity?(activity: BatchActivityV1): Promise<void>;
    observeRunOutcome?(
      taskId: TaskId,
      outcome: "cancelled" | "completed" | "failed",
    ): Promise<void>;
  };
}


export interface UtilityHistoryService {
  deleteTask?(
    taskId: TaskId,
    signal: AbortSignal,
  ): Promise<HistoryDeleteResultV1>;
  exportTask?(
    grant: HistoryExportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryExportResultV1>;
  get(taskId: TaskId, signal: AbortSignal): Promise<HistoryUtilityDetailV1>;
  list(
    query: HistoryListQueryV1,
    signal: AbortSignal,
  ): Promise<HistoryPageV1>;
  recoverDownload?(input: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1>;
  saveVideo?(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
  reconcile(signal: AbortSignal): Promise<unknown>;
}

interface ProviderRequestState {
  readonly type: Extract<UtilityCommand, { type: `provider.${string}` }>["type"];
  controller: AbortController | undefined;
  terminal: boolean;
}

interface HistoryRequestState {
  readonly controller: AbortController;
  readonly operation: "delete" | "export" | "get" | "list" |
    "recover-download" | "save-video";
  terminal: boolean;
}

export interface UtilityPipelineRunnerRequest {
  readonly definition: unknown;
  readonly input?: unknown;
  readonly services: object;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export type UtilityPipelineRunnerResult =
  | { readonly status?: "completed"; readonly output: JsonValue }
  | { readonly status: "awaiting_review"; readonly review: PipelineReviewV1 };

export interface UtilityPipelineRunnerPort {
  run(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
  resume(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
}

export interface UtilityLocalPipelineTask {
 readonly definition: unknown;
 readonly services: object;
 /** Actual original owner classifies checkpoint/terminal recovery; never a catch-and-run fallback. */
 readonly recover?: (run: TaskRunV1, request: PipelineRequestV1 | undefined, signal: AbortSignal) => Promise<{ readonly mode: "run" | "resume"; readonly input: unknown }>;
}
type SelectedUtilityTask = { readonly kind: "local"; readonly task: UtilityLocalPipelineTask } | { readonly kind: "provider"; readonly factory: NonNullable<ReturnType<typeof providerTaskFactory>> };
export interface UtilityPipelineExecutionDependencies {
  readonly checkpoints?:Pick<CheckpointStore,"load">;
  readonly clock: UtilityClock;
  readonly createRunner: (observer: PipelineExecutionObserver) => UtilityPipelineRunnerPort;
  readonly localTasks?: {
    create(
      id: string,
      version: ContractVersion,
      input?: unknown,
    ): UtilityLocalPipelineTask | undefined;
  } | undefined;
  readonly registry: {
    get(id: string, version: ContractVersion): unknown;
  };
  readonly resourceUsage?: {
    observePipelineEvent(taskId: TaskId, event: PipelineEventV1, scope?: TaskUsageExecutionScope): Promise<void>;
    pauseInterruptedExecution?(taskId: TaskId, scope: TaskUsageExecutionScope): Promise<void>;
  };
  readonly providerTasks?: UtilityProviderTaskExecutionDependencies | undefined;
  readonly services: object;
  readonly taskRuns: {
    loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  };
}

export interface UtilityProviderTaskExecutionDependencies {
  readonly assetAnalysisTaskServices?:UtilityAssetAnalysisTaskServiceFactory;
  readonly assetPreparationTaskServices?:UtilityAssetPreparationTaskServiceFactory;
  readonly seriesProductionTaskServices?:UtilitySeriesProductionTaskServiceFactory;
  readonly shortDramaTaskServices?:UtilityShortDramaTaskServiceFactory;
  readonly audioTranscriptionTaskServices?:
    UtilityAudioTranscriptionTaskServiceFactory | undefined;
  readonly actionTransferTaskServices?: UtilityActionTransferTaskServiceFactory | undefined;
  readonly bindings: {
    completeTask(taskId: TaskId): Promise<void>;
    hasRecoverableTask?(
      taskId: TaskId,
      snapshot: ProviderConfigSnapshot,
    ): Promise<boolean>;
  };
  readonly providers: {
    retainAgentCurrent?(): ProviderRegistryLease;
    retainCurrent(): ProviderRegistryLease;
    restore(
      snapshot: ProviderConfigSnapshot,
      taskId: TaskId,
      scope?: ProviderInvocationScope,
    ): Promise<ProviderRegistryLease>;
  };
  readonly snapshots: {
    loadForTask(taskId: TaskId): Promise<ProviderConfigSnapshot | undefined>;
    removeForTask(taskId: TaskId): Promise<void>;
    saveForTask(
      taskId: TaskId,
      snapshot: ProviderConfigSnapshot,
    ): Promise<void>;
  };
  readonly assetBasedTaskServices?: UtilityAssetBasedTaskServiceFactory | undefined;
  readonly digitalHumanTaskServices?: UtilityDigitalHumanTaskServiceFactory | undefined;
  readonly imageToVideoTaskServices?: UtilityImageToVideoTaskServiceFactory | undefined;
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
}

const INVALID_REQUEST_ID = "invalid_command";
const taskFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Task execution failed",
  retryable: false,
});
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
const pipelineFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Pipeline execution failed",
  retryable: false,
}));
const pipelineUsageFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Pipeline resource usage could not be recorded",
  retryable: false,
}));
const pipelineNotFound = Object.freeze(onePixErrorRecordSchema.parse({
  code: "PIPELINE_NOT_FOUND",
  message: "Pipeline not found",
  retryable: false,
}));
const taskCancelled = Object.freeze(onePixErrorRecordSchema.parse({
  code: "TASK_CANCELLED",
  message: "Task cancelled",
  retryable: false,
}));
const taskInterrupted = Object.freeze(onePixErrorRecordSchema.parse({
  code: "TASK_INTERRUPTED", message: "Task execution interrupted", retryable: true,
}));
const previewFailure = Object.freeze({
  code: "PREVIEW_FAILED",
  message: "Template preview failed",
});

interface ActivePreview {
  readonly controller: AbortController;
  readonly taskId: TaskId;
}

interface ActiveBatch {
  readonly command: Extract<UtilityCommand, { type: "batch.start" }>;
  readonly controller: AbortController;
  items: BatchActivityItemV1[];
  phase: "cancelling" | "running";
  sequence: number;
  summary: BatchCreateOutputV1 | undefined;
  terminal: boolean;
}

interface ExecutionObserverState {
  nextPipelineSequence: number;
  terminalSeen: boolean;
  usageActive: boolean;
  usageFailed: boolean;
}

interface PinnedProviderLease {
  readonly lease: ProviderRegistryLease;
  readonly scope: ProviderInvocationScope;
}

export class UtilityPipelineExecutionAdapter implements PipelineExecutionPort {
  readonly #active = new Map<TaskId, AbortController>();
  readonly #drains = new Map<TaskId, Promise<void>>();
  readonly #dependencies: UtilityPipelineExecutionDependencies;
  readonly #pinnedProviderLeases = new Map<TaskId, PinnedProviderLease>();
  readonly #retainedProviderSnapshots = new Set<TaskId>();

  constructor(dependencies: UtilityPipelineExecutionDependencies) {
    this.#dependencies = dependencies;
  }

  async retainForTasks(
    taskIds: readonly TaskId[],
    scopeValue: ProviderInvocationScope = "direct",
    options?: { readonly recoverySnapshot?: unknown },
  ): Promise<{
    activate(): Promise<void>;
    readonly snapshot?: ProviderConfigSnapshot;
    release(options?: { readonly preserveSnapshots?: boolean }): Promise<void>;
  }> {
    const scope = providerInvocationScopeSchema.parse(scopeValue);
    const providerTasks = this.#dependencies.providerTasks;
    const uniqueTaskIds = new Set(taskIds);
    if (
      uniqueTaskIds.size !== taskIds.length ||
      taskIds.some((taskId) =>
        this.#active.has(taskId) || this.#pinnedProviderLeases.has(taskId)
      )
    ) {
      throw pipelineFailure;
    }
    if (providerTasks === undefined) {
      if (options?.recoverySnapshot !== undefined) throw pipelineFailure;
      return Object.freeze({ async activate() {}, async release() {} });
    }
    let lease: ProviderRegistryLease | undefined;
    if (options !== undefined) {
      const snapshot = providerConfigSnapshotSchema.parse(options.recoverySnapshot);
      lease = await providerTasks.providers.restore(snapshot, taskIds[0]!, scope);
      if (lease.snapshot_id !== snapshot.snapshot_id) {
        lease.release();
        throw pipelineFailure;
      }
    } else {
      lease = scope === "agent-interactive"
        ? providerTasks.providers.retainAgentCurrent?.()
        : providerTasks.providers.retainCurrent();
    }
    if (lease === undefined) throw pipelineFailure;
    for (const taskId of taskIds) {
      this.#pinnedProviderLeases.set(taskId, { lease, scope });
      this.#retainedProviderSnapshots.add(taskId);
    }
    let activated = false;
    let released = false;
    return Object.freeze({
      activate: async () => {
        if (activated) return;
        for (const taskId of taskIds) {
          await providerTasks.snapshots.saveForTask(taskId, lease.snapshot);
        }
        activated = true;
      },
      snapshot: lease.snapshot,
      release: async (releaseOptions?: { readonly preserveSnapshots?: boolean }) => {
        if (released) return;
        released = true;
        for (const taskId of taskIds) {
          if (this.#pinnedProviderLeases.get(taskId)?.lease === lease) {
            this.#pinnedProviderLeases.delete(taskId);
          }
          this.#retainedProviderSnapshots.delete(taskId);
        }
        try {
          if (releaseOptions?.preserveSnapshots !== true) {
            await Promise.all(taskIds.map((taskId) =>
              providerTasks.snapshots.removeForTask(taskId)
            ));
          }
        } finally {
          lease.release();
        }
      },
    });
  }

  async removeForTasks(
    taskIds: readonly TaskId[],
    expectedSnapshotId: string | undefined,
  ): Promise<void> {
    const providerTasks = this.#dependencies.providerTasks;
    if (
      new Set(taskIds).size !== taskIds.length ||
      taskIds.some((taskId) =>
        this.#active.has(taskId) ||
        this.#pinnedProviderLeases.has(taskId) ||
        this.#retainedProviderSnapshots.has(taskId)
      )
    ) throw pipelineFailure;
    if (providerTasks === undefined) return;
    if (expectedSnapshotId === undefined) throw pipelineFailure;
    const snapshots = await Promise.all(taskIds.map((taskId) =>
      providerTasks.snapshots.loadForTask(taskId)
    ));
    if (snapshots.some((snapshot) =>
      snapshot !== undefined && snapshot.snapshot_id !== expectedSnapshotId
    )) throw pipelineFailure;
    await Promise.all(taskIds.map((taskId) =>
      providerTasks.snapshots.removeForTask(taskId)
    ));
  }

  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome>;
  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome>;
  async start(
    taskId: TaskId,
    request: PipelineRequestV1,
    scopeOrObserver: ProviderInvocationScope | PipelineExecutionObserver,
    scopedObserver?: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    const observer = typeof scopeOrObserver === "string"
      ? scopedObserver
      : scopeOrObserver;
    if (observer === undefined) throw pipelineFailure;
    const parsedScope = providerInvocationScopeSchema.safeParse(
      typeof scopeOrObserver === "string" ? scopeOrObserver : "direct",
    );
    if (!parsedScope.success) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const providerInvocationScope = parsedScope.data;
    const selected = this.#select(request.pipeline_id, request.pipeline_version, request.input);
    if (!selected) return this.#missingPipeline(observer);
    return this.#execute(taskId, selected, request.input, providerInvocationScope, observer, false);
  }

  #select(id: string, version: ContractVersion, input?: unknown): SelectedUtilityTask | undefined {
    const local = this.#dependencies.localTasks?.create(id, version, input);
    if (local) return { kind: "local", task: local };
    if (this.#dependencies.providerTasks) {
      const factory = providerTaskFactory(this.#dependencies.providerTasks, id, version);
      return factory ? { kind: "provider", factory } : undefined;
    }
    const definition = this.#dependencies.registry.get(id, version);
    return definition === undefined ? undefined : { kind: "local", task: { definition, services: this.#dependencies.services } };
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.#active.get(taskId)?.abort();
  }

  async interrupt(taskId: TaskId): Promise<void> {
    this.#active.get(taskId)?.abort(taskInterrupted);
    await this.#drains.get(taskId);
  }

  async resume(
    taskId: TaskId,
    observer: PipelineExecutionObserver,
    originalRequest?: PipelineRequestV1,
  ): Promise<PipelineExecutionOutcome> {
    let run: TaskRunV1 | undefined;
    try {
      run = await this.#dependencies.taskRuns.loadRun(taskId);
    } catch {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    if (run === undefined) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const parsedScope = providerInvocationScopeSchema.safeParse(
      run.provider_invocation_scope,
    );
    if (!parsedScope.success) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const selected = this.#select(run.pipeline_id, run.pipeline_version, originalRequest?.input);
    if (!selected) return this.#missingPipeline(observer);
    return this.#execute(taskId, selected, originalRequest?.input, parsedScope.data, observer, true, run, originalRequest);
  }

  async #execute(
    taskId: TaskId,
    selected: SelectedUtilityTask,
    input: unknown,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
    resume: boolean,
    originalRun?: TaskRunV1,
    originalRequest?: PipelineRequestV1,
  ): Promise<PipelineExecutionOutcome> {
    if (this.#active.has(taskId)) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const controller = new AbortController();
    const drained = Promise.withResolvers<void>();
    this.#drains.set(taskId, drained.promise);
    this.#active.set(taskId, controller);
    const state: ExecutionObserverState = { nextPipelineSequence: 0, terminalSeen: false, usageActive: false, usageFailed: false };
    const usageScope: TaskUsageExecutionScope = { id: randomUUID(), resume };
    const tracked = trackExecutionObserver(
      observer,
      state,
      taskId,
      this.#dependencies.resourceUsage,
      usageScope,
    );
    const trackingObserver: PipelineExecutionObserver = {onEvent: async payload => {
      if(controller.signal.reason !== taskInterrupted) await tracked.onEvent(payload);
    }};
    const providerTasks = selected.kind === "provider" ? this.#dependencies.providerTasks : undefined;
    let lease: ProviderRegistryLease | undefined;
    let leasedSnapshot: ProviderConfigSnapshot | undefined;
    let cleanupRecovery = !resume;
    let runnerStarted=false,failedAfterRunner=false;

    try {
      let taskDefinition = selected.kind === "local" ? selected.task.definition : undefined;
      let taskServices = selected.kind === "local" ? selected.task.services : this.#dependencies.services;
      let resumeRunner = resume;
      if (resume && selected.kind === "local" && selected.task.recover) {
        if (!originalRun) throw pipelineFailure;
        const recovery = await selected.task.recover(originalRun, originalRequest, controller.signal);
        input = recovery.input;
        resumeRunner = recovery.mode === "resume";
      }
      if (providerTasks !== undefined) {
        if (resume) {
          const snapshot = await providerTasks.snapshots.loadForTask(taskId);
          throwIfExecutionCancelled(controller.signal);
          if (snapshot === undefined) {
            cleanupRecovery = true;
            throw pipelineFailure;
          }
          lease = await providerTasks.providers.restore(
            snapshot,
            taskId,
            providerInvocationScope,
          );
          leasedSnapshot = lease.snapshot;
        } else {
          const pinned = this.#pinnedProviderLeases.get(taskId);
          if (pinned === undefined) {
            if (providerInvocationScope === "agent-interactive") {
              const retainAgentCurrent =
                providerTasks.providers.retainAgentCurrent;
              if (retainAgentCurrent === undefined) throw pipelineFailure;
              lease = retainAgentCurrent.call(providerTasks.providers);
            } else {
              lease = providerTasks.providers.retainCurrent();
            }
          } else {
            if (pinned.scope !== providerInvocationScope) throw pipelineFailure;
            this.#pinnedProviderLeases.delete(taskId);
            lease = pinned.lease.retain();
          }
          leasedSnapshot = lease.snapshot;
          throwIfExecutionCancelled(controller.signal);
          if (!this.#retainedProviderSnapshots.has(taskId)) {
            await providerTasks.snapshots.saveForTask(taskId, lease.snapshot);
          }
        }
        throwIfExecutionCancelled(controller.signal);
        if (selected.kind !== "provider") throw pipelineFailure;
        const factory = selected.factory;
        const task = factory.create(lease);
        if (
          task.lease !== lease ||
          task.snapshot.snapshot_id !== lease.snapshot_id
        ) {
          throw pipelineFailure;
        }
        taskDefinition = task.definition;
        taskServices = task.services;
      }
      const runner = this.#dependencies.createRunner(trackingObserver);
      throwIfExecutionCancelled(controller.signal);
      const request: UtilityPipelineRunnerRequest = {
        definition: taskDefinition,
        ...(input === undefined ? {} : { input }),
        services: taskServices,
        signal: controller.signal,
        taskId,
      };
      cleanupRecovery = true;
      runnerStarted=true;
      const result = resumeRunner
        ? await runner.resume(request)
        : await runner.run(request);
      throwIfExecutionCancelled(controller.signal);
      if (result.status === "awaiting_review") {
        const review = pipelineReviewSchema.parse(result.review);
        cleanupRecovery = false;
        return Object.freeze({ status: "awaiting_review", review });
      }
      return Object.freeze({ output: result.output, status: "completed" });
    } catch (error) {
      if (controller.signal.reason === taskInterrupted) {
        cleanupRecovery = false;
        if (state.usageActive) try {
          await this.#dependencies.resourceUsage?.pauseInterruptedExecution?.(taskId, usageScope);
        } catch {
          // A later verified resume can supersede this execution's open interval.
        }
        return Object.freeze({status: "interrupted", error: taskInterrupted});
      }
      const normalized = state.usageFailed && !controller.signal.aborted
        ? pipelineUsageFailure
        : normalizePipelineFailure(error, controller.signal);
      failedAfterRunner=runnerStarted&&normalized.code!=="TASK_CANCELLED";
      if (!state.terminalSeen) {
        const failure: TaskEventPayloadV1 = {
          event: {
            error: normalized,
            schema_version: 1,
            sequence: state.nextPipelineSequence,
            timestamp: this.#dependencies.clock.now().toISOString(),
            type: normalized.code === "TASK_CANCELLED"
              ? "pipeline.cancelled"
              : "pipeline.failed",
          },
          kind: "pipeline",
        };
        // The journal can still record a terminal result when the usage store is unavailable.
        await (state.usageFailed ? observer : trackingObserver).onEvent(failure);
      }
      return Object.freeze({
        error: normalized,
        status: normalized.code === "TASK_CANCELLED" ? "cancelled" : "failed",
      });
    } finally {
      try {
        lease?.release();
      } finally {
        try {
          if (providerTasks !== undefined && cleanupRecovery && controller.signal.reason !== taskInterrupted) {
            await providerTasks.bindings.completeTask(taskId);
            const preserveSnapshot = leasedSnapshot === undefined
              ? false
              : await hasRecoverableProviderTask(
                  providerTasks.bindings,
                  taskId,
                  leasedSnapshot,
                );
            const preserveCheckpoint=failedAfterRunner&&leasedSnapshot!==undefined&&await hasRecoverableCreationCheckpoint(this.#dependencies,taskId,leasedSnapshot);
            if (!preserveSnapshot && !preserveCheckpoint && !this.#retainedProviderSnapshots.has(taskId)) {
              await providerTasks.snapshots.removeForTask(taskId);
            }
          }
        } finally {
          if (this.#active.get(taskId) === controller) {
            this.#active.delete(taskId);
          }
          if (this.#drains.get(taskId) === drained.promise) this.#drains.delete(taskId);
          drained.resolve();
        }
      }
    }
  }

  async #failedBeforeRunner(
    observer: PipelineExecutionObserver,
    error: OnePixErrorRecord,
  ): Promise<PipelineExecutionOutcome> {
    await observer.onEvent(failurePayload(error, this.#dependencies.clock));
    return Object.freeze({ error, status: "failed" });
  }

  async #missingPipeline(
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    return this.#failedBeforeRunner(observer, pipelineNotFound);
  }
}

/** A failed local remainder still needs its exact original registry lease on restart. */
async function hasRecoverableCreationCheckpoint(dependencies:UtilityPipelineExecutionDependencies,taskId:TaskId,snapshot:ProviderConfigSnapshot):Promise<boolean>{
 if(!dependencies.checkpoints)return false;
 try{
  const run=await dependencies.taskRuns.loadRun(taskId);
  if(!run||run.task_id!==taskId||run.origin?.kind!=="creation"||!["standard","asset-based","asset-preparation","short-drama","series-production"].includes(run.pipeline_id)||["cancelled","completed"].includes(run.status))return false;
  const parsed=pipelineCheckpointSchema.safeParse(await dependencies.checkpoints.load(taskId));if(!parsed.success)return false;
  const checkpoint=parsed.data,request=pipelineRequestSchema.safeParse(checkpoint.original_request),trace=checkpoint.context.provider_snapshot;
  if(!request.success||checkpoint.task_id!==taskId||checkpoint.pipeline_id!==run.pipeline_id||checkpoint.pipeline_version!==run.pipeline_version||request.data.pipeline_id!==run.pipeline_id||request.data.pipeline_version!==run.pipeline_version||checkpoint.next_stage===null&&checkpoint.completed_stage!=="finalize"||checkpoint.completed_stage===null||checkpoint.context.task_id!==taskId||checkpoint.context.input===undefined||canonicalCreationValue(checkpoint.context.input)!==canonicalCreationValue(request.data.input)||checkpoint.request_sha256!==createHash("sha256").update(canonicalCreationValue(request.data)).digest("hex")||!trace||typeof trace!=="object"||Array.isArray(trace))return false;
  return trace.provider_snapshot_id===snapshot.snapshot_id&&trace.provider_snapshot_sha256===snapshot.snapshot_id.slice("provider_snapshot_".length);
 }catch{
  // An unreadable original checkpoint must not destroy its only retained configuration.
  return true;
 }
}

async function hasRecoverableProviderTask(
  bindings: UtilityProviderTaskExecutionDependencies["bindings"],
  taskId: TaskId,
  snapshot: ProviderConfigSnapshot,
): Promise<boolean> {
  if (bindings.hasRecoverableTask === undefined) return false;
  try {
    return await bindings.hasRecoverableTask(taskId, snapshot);
  } catch {
    // Recovery cleanup is fail-closed: an unreadable binding keeps its snapshot.
    return true;
  }
}

function isStandardPipeline(id: string, version: ContractVersion): boolean {
  return id === "standard" && version === "1.0.0";
}

function providerTaskFactory(
  providerTasks: UtilityProviderTaskExecutionDependencies,
  id: string,
  version: ContractVersion,
):
  | UtilityStandardTaskServiceFactory
  | UtilityAssetBasedTaskServiceFactory
  | UtilityDigitalHumanTaskServiceFactory
  | UtilityImageToVideoTaskServiceFactory
  | UtilityActionTransferTaskServiceFactory
  | UtilityAssetAnalysisTaskServiceFactory
  | UtilityAssetPreparationTaskServiceFactory
  | UtilitySeriesProductionTaskServiceFactory
  | UtilityShortDramaTaskServiceFactory
  | UtilityAudioTranscriptionTaskServiceFactory
  | undefined {
  if(id==="series-production"&&version==="1.0.0")return providerTasks.seriesProductionTaskServices;
  if(id==="short-drama"&&version==="1.0.0")return providerTasks.shortDramaTaskServices;
  if(id==="asset-preparation"&&version==="1.0.0")return providerTasks.assetPreparationTaskServices;
  if(id==="asset.analysis"&&version==="1.0.0")return providerTasks.assetAnalysisTaskServices;
  if (isStandardPipeline(id, version)) return providerTasks.standardTaskServices;
  if (id === "action-transfer" && version === "1.0.0") {
    return providerTasks.actionTransferTaskServices;
  }
  if (id === "audio-transcription" && version === "1.0.0") {
    return providerTasks.audioTranscriptionTaskServices;
  }
  if (id === "asset-based" && version === "1.0.0") {
    return providerTasks.assetBasedTaskServices;
  }
  if (id === "digital-human" && version === "1.0.0") {
    return providerTasks.digitalHumanTaskServices;
  }
  if (id === "image-to-video" && version === "1.0.0") {
    return providerTasks.imageToVideoTaskServices;
  }
  return undefined;
}

function throwIfExecutionCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason === taskInterrupted ? taskInterrupted : taskCancelled;
}

function failurePayload(
  error: OnePixErrorRecord,
  clock: UtilityClock,
): TaskEventPayloadV1 {
  return {
    event: {
      error,
      schema_version: 1,
      sequence: 0,
      timestamp: clock.now().toISOString(),
      type: "pipeline.failed",
    },
    kind: "pipeline",
  };
}

function normalizePipelineFailure(error: unknown, signal: AbortSignal): OnePixErrorRecord {
  if (signal.aborted) {
    return taskCancelled;
  }
  if (error instanceof ProviderOperationError) return providerFailureToTaskError(error.failure);
  try {
    const parsed = onePixErrorRecordSchema.safeParse(error);
    if (parsed.success) {
      return Object.freeze(parsed.data);
    }
  } catch {
    // Fixed generic failure below.
  }
  return pipelineFailure;
}

function trackExecutionObserver(
  observer: PipelineExecutionObserver,
  state: ExecutionObserverState,
  taskId: TaskId,
  resourceUsage: UtilityPipelineExecutionDependencies["resourceUsage"],
  scope: TaskUsageExecutionScope,
): PipelineExecutionObserver {
  return {
    onEvent: async (payload) => {
      if (payload.kind === "pipeline") {
        const type = payload.event.type;
        const starts = type === "pipeline.started" || type === "pipeline.resumed";
        const stops = type === "pipeline.awaiting_review" || type === "pipeline.completed" ||
          type === "pipeline.failed" || type === "pipeline.cancelled";
        if (resourceUsage && (!stops || state.usageActive)) {
          try {
            await resourceUsage.observePipelineEvent(taskId, payload.event, scope);
          } catch (error) {
            state.usageFailed = true;
            throw error;
          }
          if (starts) state.usageActive = true;
          if (stops) state.usageActive = false;
        }
        state.nextPipelineSequence = Math.max(
          state.nextPipelineSequence,
          payload.event.sequence + 1,
        );
      }
      await observer.onEvent(payload);
      if (payload.kind === "pipeline") {
        state.terminalSeen = [
          "pipeline.cancelled",
          "pipeline.completed",
          "pipeline.failed",
        ].includes(payload.event.type);
      }
    },
  };
}

export function createUtilityTaskEventPublisher(
  port: Pick<UtilityPort, "postMessage">,
  clock: UtilityClock,
): TaskEventPublisherPort {
  return Object.freeze({
    publish: async (record: TaskEventRecordV1): Promise<void> => {
      port.postMessage(utilityEventSchema.parse({
        event: record,
        request_id: `task_event_${record.task_id}_${record.journal_sequence}`,
        schema_version: 1,
        task_id: record.task_id,
        timestamp: clock.now().toISOString(),
        type: "task.event",
      }));
    },
  });
}

function pendingBatchItems(total: number): BatchActivityItemV1[] {
  return Array.from({ length: total }, (_, index) => ({
    index,
    status: "pending" as const,
  }));
}

function projectBatchItem(item: BatchItemV1): BatchActivityItemV1 {
  switch (item.status) {
    case "not_started":
      return { index: item.index, status: item.status };
    case "succeeded":
      return {
        index: item.index,
        status: item.status,
        task_id: item.task_id,
      };
    case "failed":
    case "cancelled":
      return {
        error: item.error,
        index: item.index,
        status: item.status,
        task_id: item.task_id,
      };
  }
}

function projectBatchSummary(
  state: ActiveBatch,
  result: BatchCreateOutputV1,
): BatchActivityItemV1[] {
  if (
    result.batch_id !== state.command.batch_id ||
    result.items.length !== state.command.input.topics.length
  ) {
    throw batchWorkflowFailure;
  }
  return result.items.map(projectBatchItem);
}

function createBatchActivity(
  state: ActiveBatch,
  phase: BatchActivityV1["phase"],
  error?: OnePixErrorRecord,
): BatchActivityV1 {
  const running = state.items.find((item) => item.status === "running");
  const completed = state.items.filter((item) =>
    item.status === "succeeded" ||
    item.status === "failed" ||
    item.status === "cancelled" ||
    item.status === "not_started"
  ).length;
  return batchActivitySchema.parse({
    active_index: running?.index ?? null,
    batch_id: state.command.batch_id,
    completed,
    ...(error === undefined ? {} : { error }),
    items: state.items,
    phase,
    schema_version: 1,
    total: state.command.input.topics.length,
  });
}

function failedBatchActivity(
  state: ActiveBatch,
  error: OnePixErrorRecord,
): BatchActivityV1 {
  if (state.summary !== undefined) {
    state.items = projectBatchSummary(state, state.summary);
  } else {
    state.items = state.items.map((item) => item.status === "running"
      ? {
          error: batchWorkflowFailure,
          index: item.index,
          status: "failed",
          task_id: item.task_id,
        }
      : item);
  }
  return createBatchActivity(state, "failed", error);
}

function normalizeBatchRuntimeFailure(error: unknown): OnePixErrorRecord {
  const parsed = onePixErrorRecordSchema.safeParse(error);
  if (!parsed.success) return batchWorkflowFailure;
  if (parsed.data.code === "INPUT_INVALID") return batchInputFailure;
  if (parsed.data.code === "STORAGE_FAILED") return batchStorageFailure;
  return batchWorkflowFailure;
}

export function createUtilityRuntime(
  port: UtilityPort,
  clock: UtilityClock,
  options: UtilityRuntimeOptions = {},
): UtilityRuntime {
  let activeBatch: ActiveBatch | undefined;
  const activePreviews = new Map<string, ActivePreview>();
  const activeTasks = new Map<TaskId, Promise<void>>();
  const historyRequests = new Map<string, HistoryRequestState>();
  const usedHistoryGrants = new Set<string>();
  const providerRequests = new Map<string, ProviderRequestState>();
  const startupController = new AbortController();
  const taskSessionOperations = new Set<Promise<void>>();
  const originalWork = new Set<Promise<void>>();
  let shutdownDrain: Promise<PromiseSettledResult<void>[]> | undefined;
  const retain = <T>(original: Promise<T>): Promise<T> => {
    const joined = original.then(() => undefined);
    originalWork.add(joined);
    void joined.then(() => originalWork.delete(joined), () => originalWork.delete(joined));
    return original;
  };
  let adaptersDisposed = false;
  const removeListener = (): void => {
    if (removeMessageListener !== undefined && !listenerRemoved) {
      listenerRemoved = true; removeMessageListener();
    }
  };
  const disposeAdapters = (): void => {
    if (adaptersDisposed) return;
    adaptersDisposed = true; removeListener();
    options.agentBatches?.dispose?.();
    options.browserResearch?.dispose(); options.workspace?.dispose();
    options.credentialBridge?.dispose(); options.externalSearch?.dispose();
    options.agentService?.dispose(); options.taskSessionService?.dispose();
    options.taskResources?.dispose(); options.providerRemovals?.dispose();
    options.providerHost?.dispose?.(); options.renderBridge?.dispose();
  };
  let disposed = false;
  let initialized = options.agentBatches?.initialize === undefined &&
    options.agentService === undefined &&
    options.coordinator === undefined &&
    options.batchService === undefined &&
    options.historyService === undefined &&
    options.mediaRecovery === undefined &&
    options.taskSessionService === undefined;
  let listenerRemoved = false;
  let removeMessageListener: (() => void) | undefined;

  const post = (event: unknown): void => {
    port.postMessage(utilityEventSchema.parse(event));
  };

  const dispose = (): void => {
    const firstDispose = !disposed;
    disposed = true;
    if (firstDispose) {
      options.beginShutdown?.();
      startupController.abort();
      for (const request of historyRequests.values()) {
        if (!request.terminal) request.controller.abort();
      }
      historyRequests.clear();
      for (const request of providerRequests.values()) {
        request.controller?.abort();
      }
      providerRequests.clear();
      for (const preview of activePreviews.values()) {
        preview.controller.abort();
      }
      activePreviews.clear();
      const originals = [...taskSessionOperations, ...originalWork];
      if (originals.length === 0 && options.settleOwnedWork === undefined) disposeAdapters();
      else {
        shutdownDrain = Promise.allSettled(originals).then(async outcomes => {
          const owned = await Promise.allSettled([options.settleOwnedWork?.()]);
          return [...outcomes, ...owned.filter(result => result.status === "rejected")];
        }).finally(disposeAdapters);
        void shutdownDrain.catch(() => undefined);
      }
    }
  };

  const postTaskFailure = (requestId: string, taskId: TaskId): void => {
    if (disposed) return;
    post({
      error: taskFailure,
      request_id: requestId,
      schema_version: 1,
      task_id: taskId,
      timestamp: clock.now().toISOString(),
      type: "task.failed",
    });
  };

  const runTaskOperation = (
    requestId: string,
    taskId: TaskId,
    operation: () => Promise<void>,
    waitForActive = false,
  ): void => {
    const prior = waitForActive ? activeTasks.get(taskId) : undefined;
    const running = (prior ?? Promise.resolve())
      .then(operation)
      .catch(() => {
        postTaskFailure(requestId, taskId);
      })
      .finally(() => {
        if (activeTasks.get(taskId) === running) {
          activeTasks.delete(taskId);
        }
      });
    activeTasks.set(taskId, running);
    retain(running);
  };

  const isLiveBatch = (state: ActiveBatch): boolean =>
    !disposed && !state.terminal && activeBatch === state;

  const observeBatchOutcome = async (
    taskId: TaskId,
    outcome: "cancelled" | "completed" | "failed",
  ): Promise<void> => {
    try {
      await options.taskSessionService?.observeRunOutcome?.(taskId, outcome);
    } catch {
      // A task-session projection must not suppress the authoritative Batch terminal event.
    }
  };

  const postBatchActivity = (
    state: ActiveBatch,
    activity: BatchActivityV1,
    type: "batch.event" | "batch.failed" = "batch.event",
  ): void => {
    if (disposed) return;
    const sequence = state.sequence;
    state.sequence += 1;
    post({
      activity,
      batch_id: state.command.batch_id,
      request_id: `${state.command.request_id}_${sequence}`,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type,
    });
    try {
      void options.taskSessionService?.observeBatchActivity?.(activity).catch(() => {
        // Projection failures cannot suppress the original Batch event or execution.
      });
    } catch {
      // A synchronous projection failure has the same non-authoritative boundary.
    }
  };

  const runBatch = (
    command: Extract<UtilityCommand, { type: "batch.start" }>,
  ): void => {
    const batchService = options.batchService;
    if (!initialized || batchService === undefined) return;
    if (activeBatch !== undefined) {
      const rejected: ActiveBatch = {
        command,
        controller: new AbortController(),
        items: pendingBatchItems(command.input.topics.length),
        phase: "running",
        sequence: 0,
        summary: undefined,
        terminal: true,
      };
      postBatchActivity(
        rejected,
        createBatchActivity(rejected, "failed", batchInputFailure),
        "batch.failed",
      );
      return;
    }

    const state: ActiveBatch = {
      command,
      controller: new AbortController(),
      items: pendingBatchItems(command.input.topics.length),
      phase: "running",
      sequence: 0,
      summary: undefined,
      terminal: false,
    };
    activeBatch = state;
    postBatchActivity(state, createBatchActivity(state, "running"));

    const observer: UtilityBatchProgressObserver = {
      itemStarted(index, taskId) {
        if (
          !isLiveBatch(state) ||
          state.controller.signal.aborted ||
          state.command.child_task_ids[index] !== taskId ||
          state.items[index]?.status !== "pending"
        ) {
          return;
        }
        const items = [...state.items];
        items[index] = { index, status: "running", task_id: taskId };
        state.items = items;
        postBatchActivity(state, createBatchActivity(state, state.phase));
      },
      itemSettled(item) {
        if (!isLiveBatch(state)) return;
        const current = state.items[item.index];
        if (
          current?.status !== "running" ||
          item.task_id === null ||
          current.task_id !== item.task_id ||
          state.command.child_task_ids[item.index] !== item.task_id
        ) {
          return;
        }
        const items = [...state.items];
        items[item.index] = projectBatchItem(item);
        state.items = items;
        postBatchActivity(state, createBatchActivity(state, state.phase));
      },
      summaryReady(result) {
        if (!isLiveBatch(state)) return;
        const items = projectBatchSummary(state, result);
        state.summary = result;
        state.items = items;
      },
    };

    const running = batchService.execute({
      ...(command.task_session_id?{taskSessionId:command.task_session_id}:{}),
      ...(command.creation_authorization?{creationAuthorization:command.creation_authorization}:{}),
      batchId: command.batch_id,
      childTaskIds: command.child_task_ids,
      input: command.input,
    }, state.controller.signal, observer).then(
      async (result) => {
        if (!isLiveBatch(state)) return;
        state.summary = result;
        state.items = projectBatchSummary(state, result);
        const phase = result.counts.cancelled > 0 || result.counts.not_started > 0
          ? "cancelled" as const
          : "completed" as const;
        state.terminal = true;
        await observeBatchOutcome(state.command.batch_id, phase);
        postBatchActivity(state, createBatchActivity(state, phase));
      },
      async (error: unknown) => {
        if (!isLiveBatch(state)) return;
        const normalized = normalizeBatchRuntimeFailure(error);
        state.terminal = true;
        await observeBatchOutcome(state.command.batch_id, "failed");
        postBatchActivity(
          state,
          failedBatchActivity(state, normalized),
          "batch.failed",
        );
      },
    ).finally(() => {
      if (activeBatch === state) activeBatch = undefined;
    });
    retain(running);
  };

  const postInvalidCommand = (): void => {
    if (disposed) return;
    post({
      error: {
        code: "INVALID_COMMAND",
        message: "Malformed utility command",
      },
      request_id: INVALID_REQUEST_ID,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type: "utility.error",
    });
  };

  const postProviderFailure = (requestId: string, error: unknown): void => {
    if (disposed) return;
    post({
      error: {
        code: providerFailureCode(error),
        message: "Provider operation failed",
      },
      request_id: requestId,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type: "provider.failed",
    });
  };

  const postHistoryFailure = (
    requestId: string,
    operation: HistoryRequestState["operation"],
    error: unknown,
  ): void => {
    if (disposed) return;
    const normalized = normalizeHistoryFailure(error);
    post({
      error: normalized,
      operation,
      request_id: requestId,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type: "history.failed",
    });
  };

  const finishHistoryRequest = (
    state: HistoryRequestState,
    finish: () => void,
  ): void => {
    if (disposed || state.terminal) return;
    state.terminal = true;
    finish();
  };

  const runHistoryOperation = (
    command: Extract<
      UtilityCommand,
      {
        type: "history.delete" | "history.export" | "history.get" |
          "history.list" | "history.recover-download" | "history.save-video";
      }
    >,
  ): void => {
    const operation = command.type === "history.list"
      ? "list"
      : command.type === "history.export"
      ? "export"
      : command.type === "history.recover-download"
      ? "recover-download"
      : command.type === "history.save-video"
      ? "save-video"
      : command.type === "history.delete"
      ? "delete"
      : "get";
    if (!initialized || options.historyService === undefined) {
      postHistoryFailure(command.request_id, operation, {
        code: "TASK_INTERRUPTED",
        retryable: true,
      });
      return;
    }
    const prior = historyRequests.get(command.request_id);
    if (prior !== undefined) {
      if (!prior.terminal) {
        prior.controller.abort();
        finishHistoryRequest(prior, () => {
          postHistoryFailure(command.request_id, prior.operation, {
            code: "TASK_CANCELLED",
            retryable: true,
          });
        });
      }
      return;
    }
    if (historyRequests.size >= 4_096) {
      postHistoryFailure(command.request_id, operation, {
        code: "STORAGE_FAILED",
        retryable: false,
      });
      return;
    }
    if (
      command.type === "history.export" ||
      command.type === "history.save-video"
    ) {
      const operationAvailable = command.type === "history.export"
        ? options.historyService.exportTask !== undefined
        : options.historyService.saveVideo !== undefined;
      if (
        !operationAvailable ||
        usedHistoryGrants.size >= 4_096 ||
        usedHistoryGrants.has(command.grant.grant_id) ||
        Date.parse(command.grant.expires_at) <= clock.now().getTime()
      ) {
        postHistoryFailure(command.request_id, operation, {
          code: "INPUT_INVALID",
          retryable: false,
        });
        return;
      }
      usedHistoryGrants.add(command.grant.grant_id);
    }

    const state: HistoryRequestState = {
      controller: new AbortController(),
      operation,
      terminal: false,
    };
    historyRequests.set(command.request_id, state);
    let pending: Promise<
      HistoryDeleteResultV1 | HistoryExportResultV1 |
        HistoryPageV1 | HistoryUtilityDetailV1 | HistoryVideoSaveResultV1 | CloudDownloadResultV1
    >;
    try {
      pending = command.type === "history.list"
        ? options.historyService.list(command.query, state.controller.signal)
        : command.type === "history.export"
        ? options.historyService.exportTask!(command.grant, state.controller.signal)
        : command.type === "history.recover-download"
        ? options.historyService.recoverDownload?.(command.input, state.controller.signal)
          ?? Promise.reject({ code: "CONFIG_MISSING", retryable: false })
        : command.type === "history.save-video"
        ? options.historyService.saveVideo!(command.grant, state.controller.signal)
        : command.type === "history.delete"
        ? options.historyService.deleteTask === undefined
          ? Promise.reject({ code: "STORAGE_FAILED", retryable: false })
          : options.historyService.deleteTask(command.task_id, state.controller.signal)
        : options.historyService.get(command.task_id, state.controller.signal);
    } catch (error) {
      finishHistoryRequest(state, () => {
        postHistoryFailure(command.request_id, operation, error);
      });
      return;
    }
    void retain(pending).then((result) => {
      finishHistoryRequest(state, () => {
        if (command.type === "history.list") {
          post({
            page: result as HistoryPageV1,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.listed",
          });
        } else if (command.type === "history.get") {
          post({
            detail: result as HistoryUtilityDetailV1,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.got",
          });
        } else if (command.type === "history.export") {
          post({
            request_id: command.request_id,
            result: result as HistoryExportResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.exported",
          });
        } else if (command.type === "history.recover-download") {
          post({
            request_id: command.request_id,
            result: result as CloudDownloadResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.download-recovered",
          });
        } else if (command.type === "history.save-video") {
          post({
            request_id: command.request_id,
            result: result as HistoryVideoSaveResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.video-saved",
          });
        } else {
          post({
            request_id: command.request_id,
            result: result as HistoryDeleteResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.deleted",
          });
        }
      });
    }).catch((error: unknown) => {
      finishHistoryRequest(state, () => {
        postHistoryFailure(command.request_id, operation, error);
      });
    });
  };

  const finishProviderRequest = (
    state: ProviderRequestState,
    finish: () => void,
  ): void => {
    if (disposed || state.terminal) return;
    state.terminal = true;
    finish();
  };

  const runProviderOperation = (
    command: Extract<UtilityCommand, { type: `provider.${string}` }>,
  ): void => {
    if (command.type === "provider.model-capability-probe-cancel") {
      const pending = providerRequests.get(command.request_id);
      if (pending?.type === "provider.model-capability-probe" && !pending.terminal) {
        pending.controller?.abort();
        finishProviderRequest(pending, () => {
          postProviderFailure(command.request_id, { code: "CANCELLED" });
        });
      }
      return;
    }
    const prior = providerRequests.get(command.request_id);
    if (prior !== undefined) {
      if (!prior.terminal) {
        prior.controller?.abort();
        finishProviderRequest(prior, () => {
          postProviderFailure(command.request_id, { code: "DUPLICATE_REQUEST" });
        });
      }
      return;
    }
    if (providerRequests.size >= 4_096) {
      postProviderFailure(command.request_id, { code: "PROVIDER_REQUEST_LIMIT" });
      return;
    }
    const state: ProviderRequestState = {
      type: command.type,
      controller:
        command.type === "provider.test" ||
          command.type === "provider.model-capability-probe" ||
          command.type === "provider.model-refresh" ||
          command.type === "provider.voice-refresh" ||
          command.type === "provider.workflow-refresh"
          ? new AbortController()
          : undefined,
      terminal: false,
    };
    providerRequests.set(command.request_id, state);
    if (
      command.type === "provider.profile-removal-reserve" ||
      command.type === "provider.credential-removal-reserve" ||
      command.type === "provider.removal-protect" ||
      command.type === "provider.removal-release" ||
      command.type === "provider.removal-renew"
    ) {
      const removals = options.providerRemovals;
      if (removals === undefined) {
        finishProviderRequest(state, () => {
          postProviderFailure(command.request_id, {
            code: "PROVIDER_REMOVAL_UNAVAILABLE",
          });
        });
        return;
      }
      if (command.type === "provider.removal-release") {
        try {
          removals.release(command.reservation_id);
          finishProviderRequest(state, () => {
            post({
              request_id: command.request_id,
              reservation_id: command.reservation_id,
              schema_version: 1,
              timestamp: clock.now().toISOString(),
              type: "provider.removal-released",
            });
          });
        } catch (error) {
          finishProviderRequest(state, () =>
            postProviderFailure(command.request_id, error)
          );
        }
        return;
      }
      if (command.type === "provider.removal-protect") {
        try {
          removals.protect(command.reservation_id);
          finishProviderRequest(state, () => {
            post({
              request_id: command.request_id,
              reservation_id: command.reservation_id,
              schema_version: 1,
              timestamp: clock.now().toISOString(),
              type: "provider.removal-protected",
            });
          });
        } catch (error) {
          finishProviderRequest(state, () =>
            postProviderFailure(command.request_id, error)
          );
        }
        return;
      }
      if (command.type === "provider.removal-renew") {
        try {
          removals.renew(command.reservation_id);
          finishProviderRequest(state, () => {
            post({
              request_id: command.request_id,
              reservation_id: command.reservation_id,
              schema_version: 1,
              timestamp: clock.now().toISOString(),
              type: "provider.removal-renewed",
            });
          });
        } catch (error) {
          finishProviderRequest(state, () =>
            postProviderFailure(command.request_id, error)
          );
        }
        return;
      }
      const activeTaskIds = Object.freeze([...activeTasks.keys()].sort());
      const providerOriginal=Promise.resolve().then(async () => {
        const result = command.type === "provider.profile-removal-reserve"
          ? await removals.reserveProfile(command.profile_id, activeTaskIds)
          : await removals.reserveCredential(
              command.credential_ref,
              activeTaskIds,
            );
        if (result.referenced || result.reservation_id === undefined) {
          throw {
            code: command.type === "provider.profile-removal-reserve"
              ? "PROVIDER_PROFILE_REFERENCED"
              : "PROVIDER_CREDENTIAL_REFERENCED",
          };
        }
        finishProviderRequest(state, () => {
          post({
            request_id: command.request_id,
            reservation_id: result.reservation_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "provider.removal-reserved",
          });
        });
      }).catch((error: unknown) => {
        finishProviderRequest(state, () =>
          postProviderFailure(command.request_id, error)
        );
      });
      retain(providerOriginal);
      return;
    }
    if (
      command.type === "provider.profile-references" ||
      command.type === "provider.credential-references"
    ) {
      const references = options.providerReferences;
      if (references === undefined) {
        finishProviderRequest(state, () => {
          postProviderFailure(command.request_id, {
            code: "PROVIDER_REFERENCES_UNAVAILABLE",
          });
        });
        return;
      }
      const activeTaskIds = Object.freeze([...activeTasks.keys()].sort());
      const providerOriginal=Promise.resolve().then(async () => {
        const referenced = command.type === "provider.profile-references"
          ? await references.hasProfileReferences(
              command.profile_id,
              activeTaskIds,
            )
          : await references.hasCredentialReferences(
              command.credential_ref,
              activeTaskIds,
            );
        finishProviderRequest(state, () => {
          post({
            referenced,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: command.type === "provider.profile-references"
              ? "provider.profile-referenced"
              : "provider.credential-referenced",
          });
        });
      }).catch((error: unknown) => {
        finishProviderRequest(state, () =>
          postProviderFailure(command.request_id, error)
        );
      });
      retain(providerOriginal);
      return;
    }
    const host = options.providerHost;
    if (host === undefined) {
      finishProviderRequest(state, () => {
        postProviderFailure(command.request_id, { code: "PROVIDER_UNAVAILABLE" });
      });
      return;
    }

    const controller = state.controller;
    const providerOriginal=Promise.resolve()
      .then(async () => {
        switch (command.type) {
          case "provider.prepare": {
            const prepared = await host.prepareSnapshot(
              command.snapshot as ProviderConfigSnapshot,
            );
            finishProviderRequest(state, () => {
              post({
                ...prepared,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.prepared",
              });
            });
            return;
          }
          case "provider.activate": {
            const activated = await host.activatePrepared(command.prepared_id);
            finishProviderRequest(state, () => {
              post({
                ...activated,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.activated",
              });
            });
            return;
          }
          case "provider.removal-activate": {
            const removals = options.providerRemovals;
            if (removals === undefined) {
              throw { code: "PROVIDER_REMOVAL_UNAVAILABLE" };
            }
            removals.assertProtected(command.reservation_id);
            const activated = await host.activatePrepared(command.prepared_id);
            finishProviderRequest(state, () => {
              post({
                ...activated,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.activated",
              });
            });
            return;
          }
          case "provider.discard":
            await host.discardPrepared(command.prepared_id);
            finishProviderRequest(state, () => {
              post({
                prepared_id: command.prepared_id,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.discarded",
              });
            });
            return;
          case "provider.test": {
            const tested = await host.testConnection(
              command.profile_id,
              controller!.signal,
            );
            finishProviderRequest(state, () => {
              post({
                ...tested,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.tested",
              });
            });
            return;
          }
          case "provider.connection-capabilities": {
            const capabilities = await host.listConnectionCapabilities();
            finishProviderRequest(state, () => {
              post({
                capabilities,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.connection-capabilities-listed",
              });
            });
            return;
          }
          case "provider.action-transfer-catalog": {
            const capabilities = await host.listActionTransferCapabilities();
            finishProviderRequest(state, () => {
              post({
                capabilities,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.action-transfer-cataloged",
              });
            });
            return;
          }
          case "provider.i2v-catalog": {
            const capabilities = await host.listImageToVideoCapabilities();
            finishProviderRequest(state, () => {
              post({
                capabilities,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.i2v-cataloged",
              });
            });
            return;
          }
          case "provider.workflow-catalog": {
            const workflows = await host.listWorkflowCatalog();
            finishProviderRequest(state, () => {
              post({
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.workflow-cataloged",
                workflows,
              });
            });
            return;
          }
          case "provider.workflow-refresh": {
            const refreshed = await host.prepareWorkflowRefresh(
              command.profile_id,
              command.snapshot as ProviderConfigSnapshot,
              controller!.signal,
              workload => {
                if (state.terminal || controller!.signal.aborted) return;
                post({ request_id: command.request_id, schema_version: 1, timestamp: clock.now().toISOString(), type: "provider.workflow-refresh-started", profile_id: command.profile_id, snapshot_id: command.snapshot.snapshot_id, workload });
              },
            );
            finishProviderRequest(state, () => {
              post({
                ...refreshed,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.workflow-refreshed",
              });
            });
            return;
          }
          case "provider.model-capability-probe": {
            if (state.terminal || controller!.signal.aborted) return;
            if (host.probeModelCapabilities === undefined) {
              throw { code: "PROVIDER_UNAVAILABLE" };
            }
            const execution = command.execution_config;
            const verifyVision = command.probe_authorization.max_calls === 2 &&
              (execution === undefined || execution.protocol === "chat-completions" && execution.response_format === "json");
            const selection = [command.profile_id, command.model_id, controller!.signal, execution] as const;
            const options: [verifyVision?: true, reuseVerified?: true] = !verifyVision
              ? []
              : command.reuse_verified ? [true, true] : [true];
            const result = providerModelCapabilityProbeResultV1Schema.parse(
              await host.probeModelCapabilities(...selection, ...options),
            );
            if (result.profile_id !== command.profile_id || result.model_id !== command.model_id ||
                result.observation.feature !== "json_object" || !verifyVision && result.vision_observation !== undefined) {
              throw { code: "PROVIDER_UTILITY_INVALID_RESPONSE" };
            }
            finishProviderRequest(state, () => {
              post({
                ...result,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.model-capabilities-probed",
              });
            });
            return;
          }
          case "provider.model-refresh": {
            const refreshed = await host.refreshModels(
              command.profile_id,
              controller!.signal,
            );
            finishProviderRequest(state, () => {
              post({
                ...refreshed,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.models-refreshed",
              });
            });
            return;
          }
          case "provider.voice-list": {
            const listed = await host.listVoices(
              command.profile_id,
              command.model_id,
            );
            finishProviderRequest(state, () => {
              post({
                ...listed,
                model_id: command.model_id,
                profile_id: command.profile_id,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.voices-listed",
              });
            });
            return;
          }
          case "provider.voice-refresh": {
            const refreshed = await host.refreshVoices(
              command.profile_id,
              command.model_id,
              controller!.signal,
            );
            finishProviderRequest(state, () => {
              post({
                ...refreshed,
                model_id: command.model_id,
                profile_id: command.profile_id,
                request_id: command.request_id,
                schema_version: 1,
                timestamp: clock.now().toISOString(),
                type: "provider.voices-refreshed",
              });
            });
            return;
          }
        }
      })
      .catch((error: unknown) => {
        finishProviderRequest(state, () => postProviderFailure(command.request_id, error));
      })
      .finally(() => {
        if (state.controller === controller) state.controller = undefined;
      });
    retain(providerOriginal);
  };

  const runPreview = (
    command: Extract<UtilityCommand, { type: "preview.create" }>,
  ): void => {
    if (
      options.previewService === undefined ||
      activePreviews.has(command.request_id) ||
      [...activePreviews.values()].some(
        ({ taskId }) => taskId === command.task_id,
      )
    ) {
      postPreviewFailure(command.request_id, command.task_id);
      return;
    }
    const controller = new AbortController();
    const active = {
      controller,
      taskId: command.task_id,
    };
    activePreviews.set(command.request_id, active);
    const previewOriginal = Promise.resolve()
      .then(() => options.previewService?.render(
        {
          budget: {
            max_bytes: mediaLimits.maxPngBytes,
            max_duration_ms: mediaLimits.renderTimeoutMs,
            timeout_ms: mediaLimits.renderTimeoutMs,
          },
          bundle: command.bundle,
          expected_canvas: command.expected_canvas,
          parameters: command.parameters,
          purpose: "preview",
          resource_grants: command.resource_grants,
          task_id: command.task_id,
        },
        controller.signal,
      ))
      .then((preview) => {
        if (preview === undefined) {
          throw new Error("Preview service is unavailable");
        }
        if (!disposed) {
          post({
            preview,
            request_id: command.request_id,
            schema_version: 1,
            task_id: command.task_id,
            timestamp: clock.now().toISOString(),
            type: "preview.completed",
          });
        }
      })
      .catch(() => postPreviewFailure(command.request_id, command.task_id))
      .finally(() => {
        if (activePreviews.get(command.request_id) === active) {
          activePreviews.delete(command.request_id);
        }
      });
    retain(previewOriginal);
  };

  const postPreviewFailure = (requestId: string, taskId: TaskId): void => {
    if (disposed) return;
    post({
      error: previewFailure,
      request_id: requestId,
      schema_version: 1,
      task_id: taskId,
      timestamp: clock.now().toISOString(),
      type: "preview.failed",
    });
  };

  const registeredDisposer = port.onMessage((value, ports = []) => {
    const result = utilityCommandSchema.safeParse(value);
    // The live render client authenticates exact pending request/correlation/task identity.
    // All business ingress stays closed while its original service reply may still arrive.
    if (disposed && (adaptersDisposed || !result.success || result.data.type !== "render.bridge")) {
      closeTransferredPorts(ports);
      return;
    }
    if (!result.success) {
      closeTransferredPorts(ports);
      postInvalidCommand();
      return;
    }
    if (
      result.data.type !== "credential.bridge" &&
      result.data.type !== "browser.research.bridge" &&
      result.data.type !== "workspace.bridge" &&
      result.data.type !== "external.search.bridge" &&
      result.data.type !== "render.bridge" &&
      ports.length > 0
    ) {
      closeTransferredPorts(ports);
      postInvalidCommand();
      return;
    }

    switch (result.data.type) {
      case "agent.availability":
      case "agent.approve-and-start":
      case "agent.cancel":
      case "agent.current":
      case "agent.document-remove":
      case "agent.plan":
      case "agent.reject":
        if (!initialized || options.agentService === undefined) return;
        void retain(options.agentService.handle(result.data)).catch(() => {
          if (disposed) return;
          post({
            error: { code: "internal_error", retryable: true },
            request_id: result.data.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "agent.failed",
          });
        });
        return;
      case "task-session.creation-policy":
      case "task-session.creation-continue":
      case "task-session.creation-edit":
      case "task-session.creation-undo":
      case "task-session.creation-redo":
      case "task-session.creation-confirm-review":
      case "task-session.creation-assessment":
      case "task-session.creation-series-adoption":
      case "task-session.creation-budget-expand":
      case "task-session.creation-new-intent":
      case "task-session.approve":
      case "task-session.cancel":
      case "task-session.create-agent":
      case "task-session.create-manual":
      case "task-session.delete":
      case "task-session.generate":
      case "task-session.get":
      case "task-session.list":
      case "task-session.reject":
      case "task-session.send":
      case "task-session.update":
        if (!initialized || options.taskSessionService === undefined) return;
        {
          // Retain the actual host Promise in this dispatch stack, before another message can run.
          const original = options.taskSessionService.handle(result.data);
          taskSessionOperations.add(original);
          void original.then(
            () => taskSessionOperations.delete(original),
            () => taskSessionOperations.delete(original),
          );
        }
        return;
      case "credential.bridge":
        if (options.credentialBridge === undefined || ports.length !== 1) {
          closeTransferredPorts(ports);
          postInvalidCommand();
          return;
        }
        try {
          options.credentialBridge.attach(
            result.data,
            ports[0]! as CredentialBridgeMessagePort,
          );
        } catch {
          closeTransferredPorts(ports);
          postInvalidCommand();
        }
        return;
      case "workspace.bridge":
        if (options.workspace === undefined || ports.length !== 1) {
          closeTransferredPorts(ports);
          postInvalidCommand();
          return;
        }
        try {
          options.workspace.attach(
            result.data,
            ports[0]! as BrowserResearchMessagePort,
          );
        } catch {
          closeTransferredPorts(ports);
          postInvalidCommand();
        }
        return;
      case "browser.research.bridge":
        if (options.browserResearch === undefined || ports.length !== 1) {
          closeTransferredPorts(ports);
          postInvalidCommand();
          return;
        }
        try {
          options.browserResearch.attach(
            result.data,
            ports[0]! as BrowserResearchMessagePort,
          );
        } catch {
          closeTransferredPorts(ports);
          postInvalidCommand();
        }
        return;
      case "external.search.bridge":
        if (options.externalSearch === undefined || ports.length !== 1) {
          closeTransferredPorts(ports);
          postInvalidCommand();
          return;
        }
        try {
          options.externalSearch.attach(
            result.data,
            ports[0]! as ExternalSearchMessagePort,
          );
        } catch {
          closeTransferredPorts(ports);
          postInvalidCommand();
        }
        return;
      case "render.bridge":
        if (options.renderBridge === undefined || ports.length !== 1) {
          closeTransferredPorts(ports);
          postInvalidCommand();
          return;
        }
        try {
          options.renderBridge.attach(result.data, ports[0]!);
        } catch {
          closeTransferredPorts(ports);
          postInvalidCommand();
        }
        return;
      case "provider.prepare":
      case "provider.activate":
      case "provider.removal-activate":
      case "provider.discard":
      case "provider.profile-references":
      case "provider.credential-references":
      case "provider.profile-removal-reserve":
      case "provider.credential-removal-reserve":
      case "provider.removal-protect":
      case "provider.removal-release":
      case "provider.removal-renew":
      case "provider.test":
      case "provider.model-capability-probe":
      case "provider.model-capability-probe-cancel":
      case "provider.model-refresh":
      case "provider.voice-list":
      case "provider.voice-refresh":
      case "provider.connection-capabilities":
      case "provider.action-transfer-catalog":
      case "provider.i2v-catalog":
      case "provider.workflow-catalog":
      case "provider.workflow-refresh":
        runProviderOperation(result.data);
        return;
      case "history.list":
      case "history.get":
      case "history.export":
      case "history.recover-download":
      case "history.save-video":
      case "history.delete":
        runHistoryOperation(result.data);
        return;
      case "task-resources.request":
      case "task-resources.cancel":
        if(options.taskResources) void retain(options.taskResources.handle(result.data));
        break;
      case "preview.create":
        if (!initialized) {
          return;
        }
        runPreview(result.data);
        return;
      case "health.check":
        if (!initialized) {
          return;
        }
        post({
          request_id: result.data.request_id,
          schema_version: 1,
          timestamp: clock.now().toISOString(),
          type: "health.pong",
        });
        return;
      case "utility.shutdown":
        dispose();
        options.onShutdown?.(shutdownDrain);
        return;
      case "batch.cancel": {
        const batch = activeBatch;
        if (
          batch === undefined ||
          batch.command.batch_id !== result.data.batch_id ||
          batch.terminal ||
          batch.controller.signal.aborted
        ) {
          options.agentBatches?.cancel(result.data.batch_id);
          return;
        }
        batch.phase = "cancelling";
        postBatchActivity(batch, createBatchActivity(batch, "cancelling"));
        batch.controller.abort();
        return;
      }
      case "batch.start":
        runBatch(result.data);
        return;
      case "task.cancel":
        for (const preview of activePreviews.values()) {
          if (preview.taskId === result.data.task_id) {
            preview.controller.abort();
          }
        }
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => options.creation?.cancel ? options.creation.cancel(command.task_id) : coordinator.cancel(command.task_id),
          );
        }
        return;
      case "task.resume":
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => options.creation?.resume ? options.creation.resume(command.task_id) : coordinator.resume(command.task_id),
            true,
          );
        }
        return;
      case "task.start":
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => options.creation === undefined
              ? coordinator.start(command.task_id, command.input, { provider_invocation_scope: "direct", origin: { kind: "standalone" } })
              : command.creation_authorization
                ? options.creation.start(command.task_id, command.input, command.task_session_id, {creation_authorization:command.creation_authorization})
                : options.creation.start(command.task_id, command.input, command.task_session_id),
          );
        }
        return;
    }
  });
  removeMessageListener = registeredDisposer;

  if (disposed) {
    if (adaptersDisposed) removeListener();
  } else if (
    options.agentBatches?.initialize !== undefined ||
    options.agentService !== undefined ||
    options.batchService !== undefined ||
    options.coordinator !== undefined ||
    options.historyService !== undefined ||
    options.mediaRecovery !== undefined ||
    options.taskSessionService !== undefined
  ) {
    const initialize = async (): Promise<void> => {
      try {
        await options.agentService?.initialize();
        startupController.signal.throwIfAborted();
        // Concurrent hosts hydrate current JSON. Recovery and cleanup require exact execution ownership.
        await options.taskSessionService?.initialize();
        startupController.signal.throwIfAborted();
        if (disposed) return;
        post({
          request_id: utilityStartupRequestId,
          schema_version: 1,
          timestamp: clock.now().toISOString(),
          type: "health.ready",
        });
        initialized = true;
      } catch {
        if (!disposed) {
          try {
            post({
              error: {
                code: "UTILITY_INITIALIZATION_FAILED",
                message: "Utility initialization failed",
              },
              request_id: utilityStartupRequestId,
              schema_version: 1,
              timestamp: clock.now().toISOString(),
              type: "utility.error",
            });
          } catch {
            // Transport is unavailable; disposal still releases listener ownership.
          }
          dispose();
        }
      }
    };
    void initialize();
  } else {
    try {
      post({
        request_id: utilityStartupRequestId,
        schema_version: 1,
        timestamp: clock.now().toISOString(),
        type: "health.ready",
      });
    } catch (error) {
      try {
        dispose();
      } catch {
        // The readiness failure remains the primary setup error.
      }
      throw error;
    }
  }

  return { dispose };
}

function closeTransferredPorts(
  ports: readonly UtilityBridgeMessagePort[],
): void {
  for (const port of ports) {
    try {
      port.close();
    } catch {
      // Invalid transport ownership is already being discarded.
    }
  }
}

function providerFailureCode(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,63}$/u.test(error.code)
  ) {
    return error.code;
  }
  return "PROVIDER_OPERATION_FAILED";
}

function normalizeHistoryFailure(error: unknown): HistoryUtilityErrorV1 {
  const candidate = error !== null && typeof error === "object"
    ? error as { readonly code?: unknown; readonly retryable?: unknown }
    : {};
  const parsedCode = onePixErrorCodeSchema.safeParse(candidate.code);
  const code = parsedCode.success ? parsedCode.data : "STORAGE_FAILED";
  return {
    code,
    message: code === "TASK_CANCELLED"
      ? "History operation cancelled"
      : code === "TASK_INTERRUPTED"
      ? "History operation unavailable"
      : "History operation failed",
    retryable: candidate.retryable === true,
  };
}
