import {
  createStandardInput,
  type TaskCoordinator,
  type TaskStore,
} from "@onepix/application";
import {
  batchCreateInputSchema,
  createBatchUseCase,
  type BatchChildOutcome,
  type BatchCreateInputV2,
  type BatchCreateOutputV1,
  type BatchItemV1,
  type BatchSummaryStore,
  type BatchTaskIdSource,
} from "@onepix/application/batch";
import {
  creationAuthorizationSchema,
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  providerInvocationScopeSchema,
  taskIdSchema,
  taskRunSchema,
  taskSessionIdSchema,
  templateBundleRefSchema,
  type OnePixErrorRecord,
  type PipelineRequestV1,
  type ProviderInvocationScope,
  type TaskId,
  type TaskRunV1,
  type TemplateBundleRef,
} from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";

const inputError = errorRecord("INPUT_INVALID", "Invalid batch request");
const workflowError = errorRecord("WORKFLOW_FAILED", "Batch item failed");
const storageError = errorRecord("STORAGE_FAILED", "Batch item storage failed");
const interruptedError = errorRecord("TASK_INTERRUPTED", "Batch item interrupted");

export interface UtilityBatchExecutionRequest {
  readonly batchId: TaskId;
  readonly childTaskIds: readonly TaskId[];
  readonly input: BatchCreateInputV2;
  readonly providerInvocationScope?: ProviderInvocationScope;
  readonly taskSessionId?:string;
  readonly creationAuthorization?:import("@onepix/domain").CreationAuthorizationV1;
}

export interface UtilityBatchProgressObserver {
  itemStarted(index: number, taskId: TaskId): void;
  itemSettled(item: BatchItemV1): void;
  summaryReady(result: BatchCreateOutputV1): void;
}

export interface UtilityBatchRunIndex {
  put(run: TaskRunV1): Promise<void>;
}

export interface UtilityBatchProviderSnapshotPinning {
  removeForTasks?(
    taskIds: readonly TaskId[],
    expectedSnapshotId: string | undefined,
  ): Promise<void>;
  retainForTasks(
    taskIds: readonly TaskId[],
    scope: ProviderInvocationScope,
    options?: { readonly recoverySnapshot?: unknown },
  ):
    | UtilityBatchProviderSnapshotRetention
    | Promise<UtilityBatchProviderSnapshotRetention>;
}

export interface UtilityBatchProviderSnapshotRetention {
  activate?(): Promise<void>;
  readonly snapshot?: ProviderConfigSnapshot;
  release(options?: { readonly preserveSnapshots?: boolean }): Promise<void> | void;
}

export interface UtilityBatchFixturePolicy {
  runChild(
    value: {
      readonly index: number;
      readonly signal: AbortSignal;
      readonly taskId: TaskId;
    },
    operation: () => Promise<BatchChildOutcome>,
  ): Promise<BatchChildOutcome>;
}

export interface UtilityBatchFixtureConfiguration {
  readonly failureIndex?: number;
  readonly slowSecondBatch: boolean;
}

export interface UtilityBatchService {
  discardRecovery?(
    request: UtilityBatchExecutionRequest,
    expectedSnapshotId: string | undefined,
  ): Promise<void>;
  prepare?(
    request: UtilityBatchExecutionRequest,
    options?: { readonly recoverySnapshot?: unknown },
  ): Promise<UtilityBatchPreparedExecution>;
  execute(
    request: UtilityBatchExecutionRequest,
    signal: AbortSignal,
    observer: UtilityBatchProgressObserver,
  ): Promise<BatchCreateOutputV1>;
}

export interface UtilityBatchPreparedExecution {
  activate(): Promise<void>;
  readonly snapshot?: ProviderConfigSnapshot;
  readonly snapshot_id?: string;
  execute(
    signal: AbortSignal,
    observer: UtilityBatchProgressObserver,
  ): Promise<BatchCreateOutputV1>;
  release(options?: { readonly preserveSnapshots?: boolean }): Promise<void>;
}

export interface UtilityBatchServiceDependencies {
  readonly creation?: {hasAdmission?(taskId:TaskId):Promise<boolean>;prepare(taskIds:readonly TaskId[],snapshot:ProviderConfigSnapshot|undefined,scope:ProviderInvocationScope,batchId?:TaskId,budgetContext?:{task_session_id:string;creation_authorization?:import("@onepix/domain").CreationAuthorizationV1}):object;start(taskId:TaskId,request:PipelineRequestV1,grant:object):Promise<void>;cancel?(taskId:TaskId):Promise<void>};
  readonly coordinator: Pick<TaskCoordinator, "cancel" | "start">;
  readonly defaultTemplate: TemplateBundleRef;
  readonly fixturePolicy?: UtilityBatchFixturePolicy;
  readonly providerSnapshots: UtilityBatchProviderSnapshotPinning;
  readonly runIndex: UtilityBatchRunIndex;
  readonly summaries: BatchSummaryStore;
  readonly taskStore: Pick<TaskStore, "loadRun">;
}

export function createUtilityBatchService(
  dependencies: UtilityBatchServiceDependencies,
): UtilityBatchService {
  const defaultTemplate = templateBundleRefSchema.parse(
    dependencies.defaultTemplate,
  );
  const prepare = async (
    requestValue: UtilityBatchExecutionRequest,
    options?: { readonly recoverySnapshot?: unknown },
  ): Promise<UtilityBatchPreparedExecution> => {
    const request = parseRequest(requestValue);
    const retained = await dependencies.providerSnapshots.retainForTasks(
      request.childTaskIds,
      request.providerInvocationScope ?? "direct",
      options === undefined
        ? undefined
        : { recoverySnapshot: options.recoverySnapshot },
    );
    const creationGrant=dependencies.creation?.prepare(request.childTaskIds,retained.snapshot,request.providerInvocationScope??"direct",request.batchId,request.taskSessionId?{task_session_id:request.taskSessionId,...(request.creationAuthorization?{creation_authorization:request.creationAuthorization}:{})}:undefined);
    let consumed = false;
    let released = false;
    const release = async (
      releaseOptions?: { readonly preserveSnapshots?: boolean },
    ): Promise<void> => {
      if (released) return;
      released = true;
      await retained.release(releaseOptions);
    };
    return Object.freeze({
      activate: async () => { await retained.activate?.(); },
      ...(retained.snapshot === undefined
        ? {}
        : {
            snapshot: retained.snapshot,
            snapshot_id: retained.snapshot.snapshot_id,
          }),
      async execute(
        signal: AbortSignal,
        observer: UtilityBatchProgressObserver,
      ): Promise<BatchCreateOutputV1> {
        if (consumed) throw inputError;
        consumed = true;
        const attemptedTaskIds = new Set<TaskId>();
        const ids = new SeededBatchIds([
        request.batchId,
        ...request.childTaskIds,
      ]);
      const childIndexes = new Map(
        request.childTaskIds.map((taskId, index) => [taskId, index] as const),
      );
      const child = {
        cancel: (taskId: TaskId) => dependencies.creation?.cancel ? dependencies.creation.cancel(taskId) : dependencies.coordinator.cancel(taskId),
        run: async (taskId: TaskId, draft: unknown): Promise<BatchChildOutcome> => {
          attemptedTaskIds.add(taskId);
          const index = childIndexes.get(taskId);
          if (index === undefined) throw inputError;
          const operation = async (): Promise<BatchChildOutcome> => {
            const providerInvocationScope = request.providerInvocationScope ?? "direct";
            const standard = createStandardInput(draft, { defaultTemplate });
            const pipelineRequest = pipelineRequestSchema.parse({
              input: standard,
              pipeline_id: "standard",
              pipeline_version: "1.0.0",
              schema_version: 1,
            });
            let run: TaskRunV1 | undefined;
            if (providerInvocationScope === "agent-interactive") {
              try {
                const candidate = await dependencies.taskStore.loadRun(taskId);
                run = candidate === undefined
                  ? undefined
                  : taskRunSchema.parse(candidate);
              } catch {
                return { error: workflowError, status: "failed" };
              }
            }
            if (!isReusableTerminalRun(run, taskId, providerInvocationScope)) {
              try {
                if(dependencies.creation && creationGrant) await dependencies.creation.start(taskId,pipelineRequest,creationGrant);
                else await dependencies.coordinator.start(taskId, pipelineRequest, {
                  provider_invocation_scope: providerInvocationScope,
                  origin: { kind: "standalone" },
                });
              } catch {
                // A terminal run may already have been persisted before the call failed.
              }
              try {
                const candidate = await dependencies.taskStore.loadRun(taskId);
                run = candidate === undefined
                  ? undefined
                  : taskRunSchema.parse(candidate);
              } catch {
                return { error: workflowError, status: "failed" };
              }
            }
            if (
              run === undefined ||
              run.task_id !== taskId ||
              run.pipeline_id !== "standard" ||
              run.pipeline_version !== "1.0.0" ||
              run.status === "pending" ||
              run.status === "running"
            ) {
              return { error: workflowError, status: "failed" };
            }
            try {
              await dependencies.runIndex.put(run);
            } catch {
              return { error: storageError, status: "failed" };
            }
            if (run.status === "completed") {
              return { output: { task_id: taskId }, status: "succeeded" };
            }
            if (run.status === "cancelled") {
              return {
                error: normalizeError(run.error, errorRecord(
                  "TASK_CANCELLED",
                  "Batch item cancelled",
                )),
                status: "cancelled",
              };
            }
            return {
              error: normalizeError(
                run.error,
                run.status === "interrupted" ? interruptedError : workflowError,
              ),
              status: "failed",
            };
          };
          return dependencies.fixturePolicy === undefined
            ? operation()
            : dependencies.fixturePolicy.runChild({ index, signal, taskId }, operation);
        },
      };
      try {
        await retained.activate?.();
        const result = await createBatchUseCase({
          child,
          ids,
          observer: {
            itemSettled: (item) => observer.itemSettled(item),
            itemStarted: ({ index, task_id }) =>
              observer.itemStarted(index, task_id),
            summaryReady: (result) => observer.summaryReady(result),
          },
          summaries: dependencies.summaries,
        }).execute(request.input, signal);
        return result;
      } finally {
        await release({
          // Final timing and history bind the original child snapshot after completion.
          // Releasing the live lease must not delete that durable evidence.
          preserveSnapshots: true,
        });
        if (retained.snapshot && dependencies.providerSnapshots.removeForTasks) {
          const unused: TaskId[] = [];
          for (const taskId of request.childTaskIds) {
            if (attemptedTaskIds.has(taskId) || await dependencies.taskStore.loadRun(taskId)) continue;
            if (dependencies.creation && (!dependencies.creation.hasAdmission || await dependencies.creation.hasAdmission(taskId))) continue;
            unused.push(taskId);
          }
          if (unused.length) await dependencies.providerSnapshots.removeForTasks(unused, retained.snapshot.snapshot_id);
        }
      }
      },
      release,
    });
  };
  return Object.freeze({
    async discardRecovery(
      request: UtilityBatchExecutionRequest,
      expectedSnapshotId: string | undefined,
    ): Promise<void> {
      const remove = dependencies.providerSnapshots.removeForTasks;
      if (remove === undefined) {
        if (expectedSnapshotId !== undefined) throw storageError;
        return;
      }
      await remove.call(
        dependencies.providerSnapshots,
        request.childTaskIds,
        expectedSnapshotId,
      );
    },
    prepare,
    async execute(
      request: UtilityBatchExecutionRequest,
      signal: AbortSignal,
      observer: UtilityBatchProgressObserver,
    ): Promise<BatchCreateOutputV1> {
      const prepared = await prepare(request);
      return prepared.execute(signal, observer);
    },
  });
}

function isReusableTerminalRun(
  run: TaskRunV1 | undefined,
  taskId: TaskId,
  providerInvocationScope: ProviderInvocationScope,
): boolean {
  return run !== undefined &&
    run.task_id === taskId &&
    run.pipeline_id === "standard" &&
    run.pipeline_version === "1.0.0" &&
    run.provider_invocation_scope === providerInvocationScope &&
    (run.status === "cancelled" || run.status === "completed" || run.status === "failed");
}

export function createUtilityBatchFixturePolicy(
  configuration: UtilityBatchFixtureConfiguration,
): UtilityBatchFixturePolicy {
  const failureIndex = configuration.failureIndex;
  if (
    (failureIndex !== undefined && (
      !Number.isInteger(failureIndex) || failureIndex < 0 || failureIndex > 99
    )) ||
    typeof configuration.slowSecondBatch !== "boolean"
  ) {
    throw inputError;
  }
  let batchOrdinal = 0;
  let failureInjected = false;
  const policy: UtilityBatchFixturePolicy = {
    async runChild(value, operation): Promise<BatchChildOutcome> {
      if (value.index === 0) batchOrdinal += 1;
      if (configuration.slowSecondBatch && batchOrdinal === 2 && value.index === 0) {
        await waitForAbort(value.signal);
        return {
          error: errorRecord("TASK_CANCELLED", "Batch item cancelled"),
          status: "cancelled",
        };
      }
      const outcome = await operation();
      if (
        !failureInjected &&
        batchOrdinal === 1 &&
        value.index === failureIndex
      ) {
        failureInjected = true;
        return { error: workflowError, status: "failed" };
      }
      return outcome;
    },
  };
  return Object.freeze(policy);
}

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

class SeededBatchIds implements BatchTaskIdSource {
  readonly #ids: readonly TaskId[];
  #next = 0;

  constructor(ids: readonly TaskId[]) {
    this.#ids = ids;
  }

  nextTaskId(): TaskId {
    const taskId = this.#ids[this.#next];
    if (taskId === undefined) throw inputError;
    this.#next += 1;
    return taskId;
  }
}

function parseRequest(value: UtilityBatchExecutionRequest): UtilityBatchExecutionRequest {
  const batchId = taskIdSchema.safeParse(value.batchId);
  const input = batchCreateInputSchema.safeParse(value.input);
  const childTaskIds = value.childTaskIds.map((taskId) =>
    taskIdSchema.safeParse(taskId)
  );
  const providerInvocationScope = providerInvocationScopeSchema.safeParse(
    value.providerInvocationScope ?? "direct",
  );
  const taskSessionId=value.taskSessionId===undefined?undefined:taskSessionIdSchema.safeParse(value.taskSessionId);
  const creationAuthorization=value.creationAuthorization===undefined?undefined:creationAuthorizationSchema.safeParse(value.creationAuthorization);
  if (
    creationAuthorization&&!taskSessionId||
    taskSessionId&&!taskSessionId.success||
    creationAuthorization&&!creationAuthorization.success||
    !batchId.success ||
    !input.success ||
    childTaskIds.some((result) => !result.success) ||
    childTaskIds.length !== input.data.topics.length ||
    !providerInvocationScope.success
  ) {
    throw inputError;
  }
  const parsedChildIds = childTaskIds.map((result) => {
    if (!result.success) throw inputError;
    return result.data;
  });
  const ids = new Set<TaskId>([batchId.data]);
  for (const taskId of parsedChildIds) {
    if (ids.has(taskId)) throw inputError;
    ids.add(taskId);
  }
  return Object.freeze({
    ...(taskSessionId?.success?{taskSessionId:taskSessionId.data}:{}),
    ...(creationAuthorization?.success?{creationAuthorization:creationAuthorization.data}:{}),
    batchId: batchId.data,
    childTaskIds: Object.freeze(parsedChildIds),
    input: input.data,
    providerInvocationScope: providerInvocationScope.data,
  });
}

function normalizeError(
  value: unknown,
  fallback: OnePixErrorRecord,
): OnePixErrorRecord {
  const parsed = onePixErrorRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

function errorRecord(
  code: OnePixErrorRecord["code"],
  message: string,
): OnePixErrorRecord {
  return Object.freeze(onePixErrorRecordSchema.parse({
    code,
    message,
    retryable: false,
  }));
}
