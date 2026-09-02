import {
  batchActivitySchema,
  utilityCommandSchema,
  utilityEventSchema,
  utilityStartupRequestId,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryImportResultV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryUtilityDetailV1,
  type HistoryUtilityErrorV1,
  type HistoryVideoSaveGrantV1,
  type HistoryVideoSaveResultV1,
  type ConfigurationUtilityErrorV1,
  type ConfigurationUtilityOperation,
  type RenderStyleCatalogV2,
  rendererLibraryAuditSchema,
  rendererLibraryDetailSchema,
  rendererLibraryListQuerySchema,
  rendererLibraryMutationResultSchema,
  rendererLibraryPageSchema,
  rendererPendingLibraryApprovalSchema,
  rendererLibrarySummarySchema,
  rendererManagedLibraryRecordSchema,
  type LibraryMutationResultV1,
  type LibraryUtilityErrorV1,
  type LibraryUtilityOperation,
  type RendererLibraryAuditV1,
  type RendererLibraryDetailV1,
  type RendererLibraryListQueryV1,
  type RendererLibraryMutationRequestV1,
  type RendererLibraryPageV1,
  type RendererPendingLibraryApprovalV1,
  type LegacyImportGrantV1,
  type ProviderUtilityControl,
  type UtilityCommand,
  type UtilityEvent,
  type BatchActivityItemV1,
  type BatchActivityV1,
} from "@onepix/contracts";
import {
  LibraryInputError,
  LibraryServiceError,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedMemoryRecordSchema,
  managedSkillRecordSchema,
  type LibraryAuditEventV1,
  type LibraryMutationCommandV1,
  type ManagedLibraryRecordV1,
  type PendingLibraryApprovalSummaryV1,
} from "@onepix/library-management";
import type {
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
  onePixErrorCodeSchema,
  onePixErrorRecordSchema,
  providerInvocationScopeSchema,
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
  type RenderStyleCreateInputV2,
  type RenderStyleRecordV2,
  type RenderStyleRemoveInputV2,
  type RenderStyleUpdateInputV2,
} from "@onepix/domain";
import {
  providerConfigSnapshotSchema,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import { mediaLimits } from "@onepix/media";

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
  browserResearch?: {
    attach(command: UtilityCommand, port: BrowserResearchMessagePort): void;
    dispose(): void;
  };
  coordinator?: TaskCoordinator;
  credentialBridge?: {
    attach(command: UtilityCommand, port: CredentialBridgeMessagePort): void;
    dispose(): void;
  };
  externalSearch?: {
    attach(command: UtilityCommand, port: ExternalSearchMessagePort): void;
    dispose(): void;
  };
  configurationService?: UtilityConfigurationService;
  mediaRecovery?: MediaRecoveryService;
  historyService?: UtilityHistoryService;
  libraryService?: UtilityLibraryService;
  onShutdown?(): void;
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
    observeRunOutcome?(
      taskId: TaskId,
      outcome: "cancelled" | "completed" | "failed",
    ): Promise<void>;
  };
}

const MAX_ACTIVE_LIBRARY_OPERATIONS = 64;
const MAX_ACTIVE_CONFIGURATION_OPERATIONS = 64;

export interface UtilityConfigurationService {
  readonly renderStyles: {
    create(input: RenderStyleCreateInputV2, signal: AbortSignal): Promise<RenderStyleRecordV2>;
    list(signal: AbortSignal): Promise<RenderStyleCatalogV2>;
    remove(input: RenderStyleRemoveInputV2, signal: AbortSignal): Promise<{ readonly removed: true }>;
    update(input: RenderStyleUpdateInputV2, signal: AbortSignal): Promise<RenderStyleRecordV2>;
  };
}

export interface UtilityLibraryService {
  approve(approvalId: string): Promise<LibraryMutationResultV1>;
  deny(approvalId: string): Promise<{ readonly denied: true }>;
  get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined>;
  history(recordId: string, limit?: number): Promise<readonly LibraryAuditEventV1[]>;
  list(): Promise<readonly ManagedLibraryRecordV1[]>;
  mutate(command: LibraryMutationCommandV1): Promise<LibraryMutationResultV1>;
  pendingApprovals(limit?: number): Promise<readonly PendingLibraryApprovalSummaryV1[]>;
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
  importLegacy?(
    grant: LegacyImportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryImportResultV1>;
  saveVideo?(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
  reconcile(signal: AbortSignal): Promise<unknown>;
}

interface ProviderRequestState {
  controller: AbortController | undefined;
  terminal: boolean;
}

interface HistoryRequestState {
  readonly controller: AbortController;
  readonly operation: "delete" | "export" | "get" | "import" | "list" |
    "save-video";
  terminal: boolean;
}

interface LibraryRequestState {
  readonly operation: LibraryUtilityOperation;
  terminal: boolean;
}

interface ConfigurationRequestState {
  readonly controller: AbortController;
  readonly operation: ConfigurationUtilityOperation;
  terminal: boolean;
}

export interface UtilityPipelineRunnerRequest {
  readonly definition: unknown;
  readonly input?: unknown;
  readonly services: object;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export interface UtilityPipelineRunnerResult {
  readonly output: JsonValue;
}

export interface UtilityPipelineRunnerPort {
  run(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
  resume(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
}

export interface UtilityPipelineExecutionDependencies {
  readonly clock: UtilityClock;
  readonly createRunner: (observer: PipelineExecutionObserver) => UtilityPipelineRunnerPort;
  readonly localTasks?: {
    create(
      id: string,
      version: ContractVersion,
    ): { readonly definition: unknown; readonly services: object } | undefined;
  } | undefined;
  readonly registry: {
    get(id: string, version: ContractVersion): unknown;
  };
  readonly resourceUsage?: {
    observePipelineEvent(taskId: TaskId, event: PipelineEventV1): Promise<void>;
  };
  readonly providerTasks?: UtilityProviderTaskExecutionDependencies | undefined;
  readonly services: object;
  readonly taskRuns: {
    loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  };
}

export interface UtilityProviderTaskExecutionDependencies {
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
}

interface PinnedProviderLease {
  readonly lease: ProviderRegistryLease;
  readonly scope: ProviderInvocationScope;
}

export class UtilityPipelineExecutionAdapter implements PipelineExecutionPort {
  readonly #active = new Map<TaskId, AbortController>();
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
    const localTask = this.#dependencies.providerTasks === undefined
      ? this.#dependencies.localTasks?.create(
          request.pipeline_id,
          request.pipeline_version,
        )
      : undefined;
    const providerFactory = this.#dependencies.providerTasks === undefined
      ? undefined
      : providerTaskFactory(
          this.#dependencies.providerTasks,
          request.pipeline_id,
          request.pipeline_version,
        );
    const definition = this.#dependencies.providerTasks === undefined
      ? localTask?.definition ?? this.#dependencies.registry.get(
        request.pipeline_id,
        request.pipeline_version,
      )
      : providerFactory !== undefined
        ? null
        : undefined;
    if (definition === undefined) {
      return this.#missingPipeline(observer);
    }
    return this.#execute(
      taskId,
      definition,
      request.pipeline_id,
      request.pipeline_version,
      localTask?.services ?? this.#dependencies.services,
      request.input,
      providerInvocationScope,
      observer,
      false,
    );
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.#active.get(taskId)?.abort();
  }

  async resume(
    taskId: TaskId,
    observer: PipelineExecutionObserver,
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
    const localTask = this.#dependencies.providerTasks === undefined
      ? this.#dependencies.localTasks?.create(
          run.pipeline_id,
          run.pipeline_version,
        )
      : undefined;
    const providerFactory = this.#dependencies.providerTasks === undefined
      ? undefined
      : providerTaskFactory(
          this.#dependencies.providerTasks,
          run.pipeline_id,
          run.pipeline_version,
        );
    const definition = this.#dependencies.providerTasks === undefined
      ? localTask?.definition ?? this.#dependencies.registry.get(
        run.pipeline_id,
        run.pipeline_version,
      )
      : providerFactory !== undefined
        ? null
        : undefined;
    if (definition === undefined) {
      return this.#missingPipeline(observer);
    }
    return this.#execute(
      taskId,
      definition,
      run.pipeline_id,
      run.pipeline_version,
      localTask?.services ?? this.#dependencies.services,
      undefined,
      parsedScope.data,
      observer,
      true,
    );
  }

  async #execute(
    taskId: TaskId,
    definition: unknown,
    pipelineId: string,
    pipelineVersion: ContractVersion,
    localServices: object,
    input: unknown,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
    resume: boolean,
  ): Promise<PipelineExecutionOutcome> {
    if (this.#active.has(taskId)) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const controller = new AbortController();
    this.#active.set(taskId, controller);
    const state: ExecutionObserverState = { nextPipelineSequence: 0, terminalSeen: false };
    const trackingObserver = trackExecutionObserver(
      observer,
      state,
      taskId,
      this.#dependencies.resourceUsage,
    );
    const providerTasks = this.#dependencies.providerTasks;
    let lease: ProviderRegistryLease | undefined;
    let leasedSnapshot: ProviderConfigSnapshot | undefined;
    let cleanupRecovery = !resume;

    try {
      let taskDefinition = definition;
      let taskServices = localServices;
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
        const factory = providerTaskFactory(
          providerTasks,
          pipelineId,
          pipelineVersion,
        );
        if (factory === undefined) throw pipelineFailure;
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
      const request: UtilityPipelineRunnerRequest = {
        definition: taskDefinition,
        ...(resume ? {} : { input }),
        services: taskServices,
        signal: controller.signal,
        taskId,
      };
      cleanupRecovery = true;
      const result = resume
        ? await runner.resume(request)
        : await runner.run(request);
      return Object.freeze({ output: result.output, status: "completed" });
    } catch (error) {
      const normalized = normalizePipelineFailure(error, controller.signal);
      if (!state.terminalSeen) {
        await trackingObserver.onEvent({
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
        });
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
          if (providerTasks !== undefined && cleanupRecovery) {
            await providerTasks.bindings.completeTask(taskId);
            const preserveSnapshot = leasedSnapshot === undefined
              ? false
              : await hasRecoverableProviderTask(
                  providerTasks.bindings,
                  taskId,
                  leasedSnapshot,
                );
            if (!preserveSnapshot && !this.#retainedProviderSnapshots.has(taskId)) {
              await providerTasks.snapshots.removeForTask(taskId);
            }
          }
        } finally {
          if (this.#active.get(taskId) === controller) {
            this.#active.delete(taskId);
          }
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
  | UtilityAudioTranscriptionTaskServiceFactory
  | undefined {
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
  if (signal.aborted) throw taskCancelled;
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
): PipelineExecutionObserver {
  return {
    onEvent: async (payload) => {
      if (payload.kind === "pipeline") {
        state.nextPipelineSequence = Math.max(
          state.nextPipelineSequence,
          payload.event.sequence + 1,
        );
        await resourceUsage?.observePipelineEvent(taskId, payload.event);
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
  port: UtilityPort,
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
  const libraryRequests = new Map<string, LibraryRequestState>();
  const configurationRequests = new Map<string, ConfigurationRequestState>();
  let activeConfigurationOperations = 0;
  let activeLibraryOperations = 0;
  const usedHistoryGrants = new Set<string>();
  const providerRequests = new Map<string, ProviderRequestState>();
  const startupController = new AbortController();
  let disposed = false;
  let initialized = options.agentBatches?.initialize === undefined &&
    options.agentService === undefined &&
    options.coordinator === undefined &&
    options.batchService === undefined &&
    options.configurationService === undefined &&
    options.historyService === undefined &&
    options.libraryService === undefined &&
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
    if (removeMessageListener !== undefined && !listenerRemoved) {
      listenerRemoved = true;
      removeMessageListener();
    }
    if (firstDispose && options.coordinator !== undefined) {
      for (const taskId of activeTasks.keys()) {
        void options.coordinator.cancel(taskId).catch(() => undefined);
      }
    }
    if (firstDispose) {
      const batch = activeBatch;
      activeBatch = undefined;
      if (batch !== undefined && !batch.terminal) {
        batch.terminal = true;
        batch.controller.abort();
      }
      startupController.abort();
      for (const request of historyRequests.values()) {
        if (!request.terminal) request.controller.abort();
      }
      historyRequests.clear();
      for (const request of libraryRequests.values()) request.terminal = true;
      libraryRequests.clear();
      for (const request of configurationRequests.values()) {
        request.terminal = true;
        request.controller.abort();
      }
      configurationRequests.clear();
      for (const request of providerRequests.values()) {
        request.controller?.abort();
      }
      providerRequests.clear();
      for (const preview of activePreviews.values()) {
        preview.controller.abort();
      }
      activePreviews.clear();
      options.agentBatches?.dispose?.();
      options.browserResearch?.dispose();
      options.credentialBridge?.dispose();
      options.externalSearch?.dispose();
      options.agentService?.dispose();
      options.taskSessionService?.dispose();
      options.providerRemovals?.dispose();
      options.providerHost?.dispose?.();
      options.renderBridge?.dispose();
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
    void running;
  };

  const postInvalidCommand = (): void => {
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
          "history.import" | "history.list" | "history.save-video";
      }
    >,
  ): void => {
    const operation = command.type === "history.list"
      ? "list"
      : command.type === "history.import"
      ? "import"
      : command.type === "history.export"
      ? "export"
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
      command.type === "history.import" ||
      command.type === "history.export" ||
      command.type === "history.save-video"
    ) {
      const operationAvailable = command.type === "history.import"
        ? options.historyService.importLegacy !== undefined
        : command.type === "history.export"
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
      HistoryDeleteResultV1 | HistoryExportResultV1 | HistoryImportResultV1 |
        HistoryPageV1 | HistoryUtilityDetailV1 | HistoryVideoSaveResultV1
    >;
    try {
      pending = command.type === "history.list"
        ? options.historyService.list(command.query, state.controller.signal)
        : command.type === "history.import"
        ? options.historyService.importLegacy!(command.grant, state.controller.signal)
        : command.type === "history.export"
        ? options.historyService.exportTask!(command.grant, state.controller.signal)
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
    void pending.then((result) => {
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
        } else if (command.type === "history.import") {
          post({
            request_id: command.request_id,
            result: result as HistoryImportResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.imported",
          });
        } else if (command.type === "history.export") {
          post({
            request_id: command.request_id,
            result: result as HistoryExportResultV1,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "history.exported",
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

  const postConfigurationFailure = (
    requestId: string,
    operation: ConfigurationUtilityOperation,
    error: unknown,
  ): void => {
    if (disposed) return;
    post({
      error: normalizeConfigurationFailure(error),
      operation,
      request_id: requestId,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type: "configuration.failed",
    });
  };

  const finishConfigurationRequest = (
    state: ConfigurationRequestState,
    finish: () => void,
  ): void => {
    if (disposed || state.terminal) return;
    state.terminal = true;
    finish();
  };

  const runConfigurationOperation = (
    command: Extract<UtilityCommand, { type: `configuration.${string}` }>,
  ): void => {
    const operation = configurationOperation(command.type);
    const service = options.configurationService;
    if (service === undefined) {
      postConfigurationFailure(command.request_id, operation, { code: "TASK_INTERRUPTED" });
      return;
    }
    const prior = configurationRequests.get(command.request_id);
    if (prior !== undefined) {
      if (!prior.terminal) {
        prior.terminal = true;
        prior.controller.abort(new DOMException("Configuration request cancelled", "AbortError"));
      }
      return;
    }
    if (configurationRequests.size >= 4_096) {
      postConfigurationFailure(command.request_id, operation, {
        code: "CONFIGURATION_STORAGE_UNAVAILABLE",
      });
      return;
    }
    if (activeConfigurationOperations >= MAX_ACTIVE_CONFIGURATION_OPERATIONS) {
      configurationRequests.set(command.request_id, {
        controller: new AbortController(),
        operation,
        terminal: true,
      });
      postConfigurationFailure(command.request_id, operation, {
        code: "CONFIGURATION_STORAGE_UNAVAILABLE",
      });
      return;
    }
    const state: ConfigurationRequestState = {
      controller: new AbortController(),
      operation,
      terminal: false,
    };
    configurationRequests.set(command.request_id, state);
    activeConfigurationOperations += 1;

    void Promise.resolve().then(async () => {
      switch (command.type) {
        case "configuration.render-style.list": {
          const styles = await service.renderStyles.list(state.controller.signal);
          finishConfigurationRequest(state, () => post({
            request_id: command.request_id,
            schema_version: 1,
            styles,
            timestamp: clock.now().toISOString(),
            type: "configuration.render-style.listed",
          }));
          return;
        }
        case "configuration.render-style.create": {
          const record = await service.renderStyles.create(
            command.input,
            state.controller.signal,
          );
          finishConfigurationRequest(state, () => post({
            record,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "configuration.render-style.created",
          }));
          return;
        }
        case "configuration.render-style.update": {
          const record = await service.renderStyles.update(
            command.input,
            state.controller.signal,
          );
          finishConfigurationRequest(state, () => post({
            record,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "configuration.render-style.updated",
          }));
          return;
        }
        case "configuration.render-style.remove": {
          const result = await service.renderStyles.remove(
            command.input,
            state.controller.signal,
          );
          finishConfigurationRequest(state, () => post({
            request_id: command.request_id,
            result,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "configuration.render-style.removed",
          }));
          return;
        }
      }
    }).catch((error: unknown) => {
      finishConfigurationRequest(state, () => {
        postConfigurationFailure(command.request_id, operation, error);
      });
    }).finally(() => {
      activeConfigurationOperations -= 1;
    });
  };

  const postLibraryFailure = (
    requestId: string,
    operation: LibraryUtilityOperation,
    error: unknown,
  ): void => {
    if (disposed) return;
    post({
      error: normalizeLibraryFailure(error),
      operation,
      request_id: requestId,
      schema_version: 1,
      timestamp: clock.now().toISOString(),
      type: "library.failed",
    });
  };

  const finishLibraryRequest = (
    state: LibraryRequestState,
    finish: () => void,
  ): void => {
    if (disposed || state.terminal) return;
    state.terminal = true;
    finish();
  };

  const runLibraryOperation = (
    command: Extract<UtilityCommand, { type: `library.${string}` }>,
  ): void => {
    const operation = libraryOperation(command.type);
    const service = options.libraryService;
    if (service === undefined) {
      postLibraryFailure(command.request_id, operation, {
        code: "TASK_INTERRUPTED",
      });
      return;
    }
    const prior = libraryRequests.get(command.request_id);
    if (prior !== undefined) {
      prior.terminal = true;
      return;
    }
    if (libraryRequests.size >= 4_096) {
      postLibraryFailure(command.request_id, operation, {
        code: "STORAGE_FAILED",
      });
      return;
    }
    if (activeLibraryOperations >= MAX_ACTIVE_LIBRARY_OPERATIONS) {
      libraryRequests.set(command.request_id, {
        operation,
        terminal: true,
      });
      postLibraryFailure(command.request_id, operation, {
        code: "STORAGE_FAILED",
      });
      return;
    }
    const state: LibraryRequestState = { operation, terminal: false };
    libraryRequests.set(command.request_id, state);
    activeLibraryOperations += 1;

    void Promise.resolve().then(async () => {
      switch (command.type) {
        case "library.list": {
          const page = await projectLibraryPage(
            await service.list(),
            canonicalRendererLibraryQuery(command.query),
          );
          finishLibraryRequest(state, () => post({
            page,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.listed",
          }));
          return;
        }
        case "library.pending": {
          const approvals = projectPendingLibraryApprovals(
            await service.pendingApprovals(100),
          );
          finishLibraryRequest(state, () => post({
            approvals,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.pending-listed",
          }));
          return;
        }
        case "library.get": {
          const record = await service.get(command.record_id);
          if (record === undefined) throw libraryNotFound;
          const detail = projectLibraryDetail(
            record,
            await service.history(command.record_id, 200),
          );
          finishLibraryRequest(state, () => post({
            detail,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.got",
          }));
          return;
        }
        case "library.history": {
          const audit = projectLibraryAudit(
            await service.history(command.record_id, 200),
          );
          finishLibraryRequest(state, () => post({
            audit,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.history-listed",
          }));
          return;
        }
        case "library.mutate": {
          const internal = await humanLibraryCommand(
            service,
            command.request,
            clock.now().toISOString(),
          );
          const result = projectLibraryMutationResult(
            await service.mutate(internal),
          );
          finishLibraryRequest(state, () => post({
            request_id: command.request_id,
            result,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.mutated",
          }));
          return;
        }
        case "library.approve": {
          const result = projectLibraryMutationResult(
            await service.approve(command.approval_id),
          );
          finishLibraryRequest(state, () => post({
            request_id: command.request_id,
            result,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.approved",
          }));
          return;
        }
        case "library.deny": {
          const result = await service.deny(command.approval_id);
          finishLibraryRequest(state, () => post({
            request_id: command.request_id,
            result,
            schema_version: 1,
            timestamp: clock.now().toISOString(),
            type: "library.denied",
          }));
          return;
        }
      }
    }).catch((error: unknown) => {
      finishLibraryRequest(state, () => {
        postLibraryFailure(command.request_id, operation, error);
      });
    }).finally(() => {
      activeLibraryOperations -= 1;
    });
  };

  const runProviderOperation = (
    command: Extract<UtilityCommand, { type: `provider.${string}` }>,
  ): void => {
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
      controller:
        command.type === "provider.test" ||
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
      void Promise.resolve().then(async () => {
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
      void Promise.resolve().then(async () => {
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
    void Promise.resolve()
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
    void Promise.resolve()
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
    if (disposed) {
      closeTransferredPorts(ports);
      return;
    }

    const result = utilityCommandSchema.safeParse(value);
    if (!result.success) {
      closeTransferredPorts(ports);
      postInvalidCommand();
      return;
    }
    if (
      result.data.type !== "credential.bridge" &&
      result.data.type !== "browser.research.bridge" &&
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
      case "agent.render-style-propose":
      case "agent.reject":
        if (!initialized || options.agentService === undefined) return;
        void options.agentService.handle(result.data).catch(() => {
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
        void options.taskSessionService.handle(result.data);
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
      case "history.import":
      case "history.export":
      case "history.save-video":
      case "history.delete":
        runHistoryOperation(result.data);
        return;
      case "library.list":
      case "library.get":
      case "library.mutate":
      case "library.approve":
      case "library.deny":
      case "library.history":
      case "library.pending":
        runLibraryOperation(result.data);
        return;
      case "configuration.render-style.list":
      case "configuration.render-style.create":
      case "configuration.render-style.update":
      case "configuration.render-style.remove":
        runConfigurationOperation(result.data);
        return;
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
        options.onShutdown?.();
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
            () => coordinator.cancel(command.task_id),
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
            () => coordinator.resume(command.task_id),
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
            () => coordinator.start(command.task_id, command.input),
          );
        }
        return;
    }
  });
  removeMessageListener = registeredDisposer;

  if (disposed) {
    dispose();
  } else if (
    options.agentBatches?.initialize !== undefined ||
    options.agentService !== undefined ||
    options.batchService !== undefined ||
    options.configurationService !== undefined ||
    options.coordinator !== undefined ||
    options.historyService !== undefined ||
    options.libraryService !== undefined ||
    options.mediaRecovery !== undefined ||
    options.taskSessionService !== undefined
  ) {
    const initialize = async (): Promise<void> => {
      try {
        await options.agentService?.initialize();
        startupController.signal.throwIfAborted();
        await options.historyService?.reconcile(startupController.signal);
        startupController.signal.throwIfAborted();
        const recovery = await options.mediaRecovery?.recover();
        const interrupted = recovery === undefined
          ? await options.coordinator?.interruptAll() ?? []
          : [];
        startupController.signal.throwIfAborted();
        await options.taskSessionService?.initialize();
        const taskIds = [...new Set([
          ...(recovery?.interrupted_task_ids ?? []),
          ...interrupted,
        ])].sort();
        if (disposed) return;
        for (const taskId of taskIds) {
          post({
            request_id: `utility_recovery_${taskId}`,
            schema_version: 1,
            task_id: taskId,
            timestamp: clock.now().toISOString(),
            type: "task.interrupted",
          });
        }
        startupController.signal.throwIfAborted();
        const recoveredBatchIds = await options.agentBatches?.initialize?.() ?? [];
        startupController.signal.throwIfAborted();
        post({
          ...(recoveredBatchIds.length === 0
            ? {}
            : { recovered_batch_ids: [...recoveredBatchIds] }),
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

function configurationOperation(
  type: Extract<UtilityCommand, { type: `configuration.${string}` }>["type"],
): ConfigurationUtilityOperation {
  switch (type) {
    case "configuration.render-style.list": return "render-style.list";
    case "configuration.render-style.create": return "render-style.create";
    case "configuration.render-style.update": return "render-style.update";
    case "configuration.render-style.remove": return "render-style.remove";
  }
}

const configurationFailureCodes = new Set<ConfigurationUtilityErrorV1["code"]>([
  "CONFIGURATION_INPUT_INVALID",
  "CONFIGURATION_STORAGE_UNAVAILABLE",
  "RENDER_STYLE_BASE_NOT_FOUND",
  "RENDER_STYLE_CONFLICT",
  "RENDER_STYLE_NAME_CONFLICT",
  "RENDER_STYLE_NOT_FOUND",
  "RENDER_STYLE_STORAGE_UNAVAILABLE",
  "TASK_CANCELLED",
  "TASK_INTERRUPTED",
]);

function normalizeConfigurationFailure(error: unknown): ConfigurationUtilityErrorV1 {
  const candidate = error !== null && typeof error === "object"
    ? error as { readonly code?: unknown; readonly name?: unknown; readonly retryable?: unknown }
    : {};
  if (candidate.name === "AbortError") return { code: "TASK_CANCELLED", retryable: true };
  const code = typeof candidate.code === "string" &&
      configurationFailureCodes.has(candidate.code as ConfigurationUtilityErrorV1["code"])
    ? candidate.code as ConfigurationUtilityErrorV1["code"]
    : "CONFIGURATION_STORAGE_UNAVAILABLE";
  return {
    code,
    retryable: code === "TASK_CANCELLED" || code === "TASK_INTERRUPTED" ||
      candidate.retryable === true,
  };
}

const libraryNotFound = Object.freeze({ code: "NOT_FOUND" });

function libraryOperation(type: Extract<UtilityCommand, { type: `library.${string}` }>["type"]):
  LibraryUtilityOperation {
  switch (type) {
    case "library.approve": return "approve";
    case "library.deny": return "deny";
    case "library.get": return "get";
    case "library.history": return "history";
    case "library.list": return "list";
    case "library.mutate": return "mutate";
    case "library.pending": return "pending";
  }
}

function normalizeLibraryFailure(error: unknown): LibraryUtilityErrorV1 {
  if (error instanceof LibraryInputError) {
    return { code: "INPUT_INVALID", retryable: false };
  }
  if (error instanceof LibraryServiceError) {
    return {
      code: error.code === "approval_error" ? "APPROVAL_FAILED" : "STORAGE_FAILED",
      retryable: false,
    };
  }
  const code = error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
  if (code === "NOT_FOUND") return { code, retryable: false };
  if (code === "TASK_CANCELLED") return { code, retryable: true };
  if (code === "TASK_INTERRUPTED") return { code, retryable: true };
  return { code: "STORAGE_FAILED", retryable: false };
}

function sameLibraryScope(
  left: ManagedLibraryRecordV1["scope"],
  right: ManagedLibraryRecordV1["scope"],
): boolean {
  return left.kind === right.kind && (
    left.kind === "global" || (
      right.kind === "project" && left.project_id === right.project_id
    )
  );
}

function rendererLibraryKind(record: ManagedLibraryRecordV1):
  "knowledge" | "memory" | "skill" {
  return record.kind === "memory" || record.kind === "skill"
    ? record.kind
    : "knowledge";
}

function libraryDisplayName(record: ManagedLibraryRecordV1): string {
  if (record.kind === "memory") return record.name;
  if (record.kind === "skill") return librarySkillManifest(record).id;
  return record.display_name;
}

function libraryVersion(record: ManagedLibraryRecordV1): string | undefined {
  if (record.kind === "knowledge-collection") return record.version;
  if (record.kind === "skill") return librarySkillManifest(record).version;
  return undefined;
}

function librarySkillManifest(record: Extract<ManagedLibraryRecordV1, { readonly kind: "skill" }>) {
  return record.definition.kind === "manifest-v1"
    ? record.definition.manifest
    : record.definition.bundle.manifest;
}

function canonicalRendererLibraryQuery(
  raw: Extract<UtilityCommand, { type: "library.list" }>["query"],
): RendererLibraryListQueryV1 {
  const query = rendererLibraryListQuerySchema.parse(raw);
  return {
    kind: query.kind,
    limit: query.limit,
    offset: query.offset,
    ...(query.origin === undefined ? {} : { origin: query.origin }),
    ...(query.scope === undefined ? {} : { scope: query.scope }),
    ...(query.search === undefined ? {} : { search: query.search }),
    ...(query.status === undefined ? {} : { status: query.status }),
  };
}

function projectLibraryPage(
  rawRecords: readonly ManagedLibraryRecordV1[],
  query: RendererLibraryListQueryV1,
): RendererLibraryPageV1 {
  const search = query.search?.toLocaleLowerCase("en-US");
  const filtered = rawRecords.map((record) => rendererManagedLibraryRecordSchema.parse(record))
    .filter((record) => rendererLibraryKind(record) === query.kind)
    .filter((record) => query.origin === undefined || record.origin === query.origin)
    .filter((record) => query.scope === undefined || sameLibraryScope(record.scope, query.scope))
    .filter((record) => query.status === undefined || record.status === query.status)
    .filter((record) => search === undefined ||
      record.id.toLocaleLowerCase("en-US").includes(search) ||
      libraryDisplayName(record).toLocaleLowerCase("en-US").includes(search)
    );
  const items = filtered.slice(query.offset, query.offset + query.limit).map((record) => {
    const version = libraryVersion(record);
    return rendererLibrarySummarySchema.parse({
      display_name: libraryDisplayName(record),
      id: record.id,
      kind: record.kind,
      origin: record.origin,
      revision: record.revision,
      schema_version: 1,
      scope: record.scope,
      status: record.status,
      ...(record.kind === "skill"
        ? {
            skill_reference: {
              id: librarySkillManifest(record).id,
              version: librarySkillManifest(record).version,
            },
          }
        : {}),
      updated_at: record.updated_at,
      ...(version === undefined ? {} : { version }),
    });
  });
  return rendererLibraryPageSchema.parse({
    items,
    schema_version: 1,
    total: filtered.length,
  });
}

function projectLibraryAudit(
  events: readonly LibraryAuditEventV1[],
): readonly RendererLibraryAuditV1[] {
  return Object.freeze(events.slice(0, 200).map((event) =>
    rendererLibraryAuditSchema.parse({
      action: event.action,
      actor: event.actor,
      previous_digest: event.previous_digest,
      result: event.result,
      resulting_digest: event.resulting_digest,
      schema_version: 1,
      timestamp: event.timestamp,
    })
  ));
}

function projectPendingLibraryApprovals(
  approvals: readonly PendingLibraryApprovalSummaryV1[],
): readonly RendererPendingLibraryApprovalV1[] {
  return Object.freeze(approvals.slice(0, 100).map((approval) =>
    rendererPendingLibraryApprovalSchema.parse(approval)
  ));
}

function projectLibraryDetail(
  record: ManagedLibraryRecordV1,
  audit: readonly LibraryAuditEventV1[],
): RendererLibraryDetailV1 {
  return rendererLibraryDetailSchema.parse({
    audit: projectLibraryAudit(audit),
    record: rendererManagedLibraryRecordSchema.parse(record),
    schema_version: 1,
  });
}

function projectLibraryMutationResult(
  result: LibraryMutationResultV1,
): LibraryMutationResultV1 {
  return rendererLibraryMutationResultSchema.parse(result);
}

function currentPackagedReference(
  current: ManagedLibraryRecordV1 | undefined,
): { readonly id: string; readonly version: string } | undefined {
  if (current?.kind !== "knowledge-collection" && current?.kind !== "skill") {
    return undefined;
  }
  if (current.packaged_ref !== undefined) return current.packaged_ref;
  if (current.origin !== "packaged") return undefined;
  return {
    id: current.id,
    version: current.kind === "knowledge-collection"
      ? current.version
      : librarySkillManifest(current).version,
  };
}

async function humanLibraryCommand(
  service: UtilityLibraryService,
  request: RendererLibraryMutationRequestV1,
  timestamp: string,
): Promise<LibraryMutationCommandV1> {
  if (request.operation !== "upsert") {
    return {
      actor: "human",
      expected_revision: request.expected_revision,
      operation: request.operation,
      record_id: request.record_id,
      schema_version: 1,
    };
  }
  const current = await service.get(request.record_id);
  const common = {
    created_at: current?.created_at ?? timestamp,
    id: request.record_id,
    origin: "human-created" as const,
    revision: request.expected_revision ?? 0,
    schema_version: 1 as const,
    scope: request.record.scope,
    updated_at: timestamp,
  };
  const packagedRef = currentPackagedReference(current);
  let record: ManagedLibraryRecordV1;
  switch (request.record.kind) {
    case "memory":
      record = managedMemoryRecordSchema.parse({
        ...common,
        content: request.record.content,
        kind: request.record.kind,
        name: request.record.name,
        status: current?.kind === "memory" ? current.status : "active",
      });
      break;
    case "knowledge-collection":
      record = managedKnowledgeCollectionSchema.parse({
        ...common,
        description: request.record.description,
        display_name: request.record.display_name,
        kind: request.record.kind,
        ...(packagedRef === undefined ? {} : { packaged_ref: packagedRef }),
        status: current?.kind === "knowledge-collection" ? current.status : "active",
        version: request.record.version,
      });
      break;
    case "knowledge-document":
      record = managedKnowledgeDocumentSchema.parse({
        ...common,
        collection_id: request.record.collection_id,
        content: request.record.content,
        display_name: request.record.display_name,
        kind: request.record.kind,
        status: current?.kind === "knowledge-document" ? current.status : "active",
      });
      break;
    case "skill": {
      const currentStatus = current?.kind === "skill" ? current.status : "draft";
      record = managedSkillRecordSchema.parse({
        ...common,
        kind: request.record.kind,
        definition: { kind: "manifest-v1", manifest: request.record.manifest },
        ...(packagedRef === undefined ? {} : { packaged_ref: packagedRef }),
        status: currentStatus === "invalid" ? "draft" : currentStatus,
        validation_issues: [],
      });
      break;
    }
  }
  return {
    actor: "human",
    expected_revision: request.expected_revision,
    operation: "upsert",
    record,
    record_id: request.record_id,
    schema_version: 1,
  };
}
