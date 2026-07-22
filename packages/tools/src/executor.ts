import {
  agentTraceSchema,
  approvalDecisionSchema,
  approvalRequestSchema,
  budgetConsumptionSchema,
  budgetPolicySchema,
  validateBudgetConsumptionAgainstPolicy,
  type ApprovalDecision,
  type ApprovalPolicy,
  type BudgetConsumption,
  type BudgetPolicy,
} from "@onepix/agent-contracts";
import type { ArtifactRecord, ContractVersion, OnePixErrorRecord, RelativeArtifactPath, TaskId } from "@onepix/domain";
import {
  artifactRecordSchema,
  onePixErrorRecordSchema,
  skillReferenceSchema,
  taskIdSchema,
  toolReferenceSchema,
} from "@onepix/domain";
import { z } from "zod";

import {
  assertToolPolicyCombination,
  createToolApplicationUseCases,
  createToolBudgetAccount,
  type ToolArtifactWriterCapability,
  type ToolApplicationUseCases,
  type ToolBudgetAccount,
  type ToolBudgetConsumer,
  type ToolCancellationToken,
  type ToolCapabilities,
  type ToolMediaCapability,
  type RegisteredToolDefinition,
  type ToolRenderCapability,
  type ToolSpeechCapability,
  type ToolTraceEmitter,
  type ToolTraceSink,
} from "./definition.js";
import { ToolRegistry } from "./registry.js";

const idempotencyKeySchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/u);
const promptHashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const metadataIdSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]{0,127}$/u);

const approvalIdentifierSchema = z.unknown().transform((value, context) => {
  const parsed = approvalDecisionSchema.safeParse({
    approval_id: value,
    decision: "approved",
  });
  if (!parsed.success || parsed.data.decision !== "approved") {
    context.addIssue({ code: "custom", message: "Invalid caller approval proof identifier" });
    return z.NEVER;
  }
  return parsed.data.approval_id;
});

const abortSignalAbortedGetter = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")?.get;

function isAbortSignal(value: unknown): value is AbortSignal {
  if (value === null || typeof value !== "object" || abortSignalAbortedGetter === undefined) {
    return false;
  }
  try {
    return typeof Reflect.apply(abortSignalAbortedGetter, value, []) === "boolean";
  } catch {
    return false;
  }
}

const abortSignalSchema = z.custom<AbortSignal>(
  isAbortSignal,
  "Expected AbortSignal",
);

const modelTraceMetadataSchema = z
  .object({
    id: metadataIdSchema,
    prompt_hash: promptHashSchema,
    prompt_version: z.string(),
  })
  .strict();

const budgetEnvelopeSchema = z
  .object({
    consumption: budgetConsumptionSchema,
    policy: budgetPolicySchema,
  })
  .strict();

const approvalEnvelopeSchema = z
  .object({
    approval_point: z.unknown(),
    plan: z.unknown(),
  })
  .strict();

export const toolExecutionRequestSchema = z
  .object({
    approval: approvalEnvelopeSchema.optional(),
    approval_id: approvalIdentifierSchema.optional(),
    budget: budgetEnvelopeSchema,
    idempotency_key: idempotencyKeySchema.optional(),
    input: z.unknown(),
    model: modelTraceMetadataSchema,
    pipeline_task_id: taskIdSchema,
    replay: z.enum(["none", "explicit", "auto"]),
    schema_version: z.literal(1),
    signal: abortSignalSchema,
    skill: skillReferenceSchema,
    tool: toolReferenceSchema,
  })
  .strict();

export type ToolExecutionRequest = z.infer<typeof toolExecutionRequestSchema>;

export interface ToolExecutorDependencies {
  readonly approvalPolicy: ApprovalPolicy;
  readonly artifactReferences?: readonly ArtifactRecord[];
  readonly budgetAccount: ToolBudgetAccount;
  readonly budgetConsumer: ToolBudgetConsumer;
  readonly registry: ToolRegistry;
  readonly traceSink: ToolTraceSink;
  readonly useCases?: ToolApplicationUseCases;
}

function isSecretSafeBoundaryMessage(message: string): boolean {
  const probe = agentTraceSchema.safeParse({
    approval: { approval_id: "boundary-message-probe", decision: "approved" },
    arguments: { message },
    budget_consumption: {
      approval_requests: 0,
      cost_microunits: 0,
      time_ms: 0,
      tool_calls: 0,
    },
    model: {
      id: "boundary-probe",
      prompt_hash: "0".repeat(64),
      prompt_version: "1.0.0",
    },
    pipeline_task_id: "task_boundary_probe",
    schema_version: 1,
    skill: { id: "boundary.probe", version: "1.0.0" },
    tool: { id: "boundary.probe", version: "1.0.0" },
  });
  return probe.success &&
    Object.getOwnPropertyDescriptor(probe.data.arguments, "message")?.value === message;
}

const genericToolExecutionError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Tool execution failed",
  retryable: false,
}));

export function createToolBoundaryError(message: string, retryable = false): OnePixErrorRecord {
  try {
    const parsed = onePixErrorRecordSchema.safeParse({
      code: "WORKFLOW_FAILED",
      message,
      retryable,
    });
    return parsed.success && isSecretSafeBoundaryMessage(parsed.data.message)
      ? Object.freeze(parsed.data)
      : genericToolExecutionError;
  } catch {
    return genericToolExecutionError;
  }
}

interface ToolExecutionLease {
  readonly cancellation: ToolCancellationToken;
  readonly timedOut: boolean;
  readonly trace: ToolTraceEmitter;
  readonly useCases: ToolCapabilities;
  close(): Promise<void>;
  finish(): void;
  run<T>(operation: Promise<T>): Promise<T>;
}

const addEventListener = EventTarget.prototype.addEventListener;
const removeEventListener = EventTarget.prototype.removeEventListener;

function signalIsAborted(signal: AbortSignal): boolean {
  if (abortSignalAbortedGetter === undefined) {
    throw createToolBoundaryError("AbortSignal is unavailable");
  }
  return Reflect.apply(abortSignalAbortedGetter, signal, []) as boolean;
}

function createExecutionLease(
  callerSignal: AbortSignal,
  availableUseCases: ToolApplicationUseCases,
  sideEffect: RegisteredToolDefinition<unknown, unknown>["sideEffect"],
  timeoutMs: number,
  emitContextTrace: (argumentsValue: Readonly<Record<string, unknown>>) => Promise<void>,
): ToolExecutionLease {
  const callerAlreadyAborted = signalIsAborted(callerSignal);
  const controller = new AbortController();
  const privateSignal = controller.signal;
  let deadlineExpired = false;
  let hardTimedOut = false;
  let finished = false;
  let protectedPublicationSucceeded = false;
  let rejectDeadline: (reason: unknown) => void = () => undefined;
  let resolveDeadline: () => void = () => undefined;
  let settlementHandle: ReturnType<typeof setTimeout> | undefined;
  const deadlineInterruption = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });
  const deadlineReached = new Promise<void>((resolve) => {
    resolveDeadline = resolve;
  });
  void deadlineInterruption.catch(() => undefined);
  const abortPrivately = (reason: OnePixErrorRecord): void => {
    try {
      if (!signalIsAborted(privateSignal)) {
        controller.abort(reason);
      }
    } catch {
      // The stable interruption still settles even if AbortController is hostile.
    }
  };
  const hardTimeout = (): void => {
    if (finished || hardTimedOut) return;
    hardTimedOut = true;
    const reason = createToolBoundaryError("Tool execution timed out");
    resolveDeadline();
    abortPrivately(reason);
    rejectDeadline(reason);
  };
  const protectedOperations = new Set<Promise<unknown>>();
  const settlementGraceMs = Math.min(timeoutMs, 5_000);
  const timeoutHandle = setTimeout(() => {
    if (finished) return;
    deadlineExpired = true;
    const reason = createToolBoundaryError("Tool execution timed out");
    abortPrivately(reason);
    const active = [...protectedOperations];
    if (active.length === 0) {
      if (!protectedPublicationSucceeded) {
        hardTimeout();
        return;
      }
      settlementHandle = setTimeout(hardTimeout, settlementGraceMs);
      return;
    }
    settlementHandle = setTimeout(hardTimeout, settlementGraceMs);
    void Promise.allSettled(active).then((results) => {
      if (finished || hardTimedOut) return;
      if (results.some((result) => result.status === "rejected")) {
        hardTimeout();
        return;
      }
      if (settlementHandle !== undefined) clearTimeout(settlementHandle);
      settlementHandle = setTimeout(hardTimeout, settlementGraceMs);
    });
  }, timeoutMs);
  let state: "active" | "closing" | "revoked" = "active";
  let listening = false;
  const forwardAbort = () => {
    abortPrivately(createToolBoundaryError("Tool execution was cancelled"));
  };

  Reflect.apply(addEventListener, callerSignal, ["abort", forwardAbort, { once: true }]);
  listening = true;
  if (callerAlreadyAborted) forwardAbort();

  const cancellation = Object.create(null) as ToolCancellationToken;
  Object.defineProperties(cancellation, {
    aborted: {
      enumerable: true,
      get: () => signalIsAborted(privateSignal),
    },
    throwIfAborted: {
      enumerable: true,
      value: () => {
        if (signalIsAborted(privateSignal)) {
          throw createToolBoundaryError(
            deadlineExpired ? "Tool execution timed out" : "Tool execution was cancelled",
          );
        }
      },
    },
  });
  Object.freeze(cancellation);

  const admitted: Promise<unknown>[] = [];
  const admit = <T>(
    operation: () => Promise<T>,
    protectsPublication = false,
  ): Promise<T> => {
    if (state !== "active") {
      return Promise.reject(createToolBoundaryError("Tool capability lease has expired"));
    }
    if (signalIsAborted(privateSignal)) {
      return Promise.reject(createToolBoundaryError(
        deadlineExpired ? "Tool execution timed out" : "Tool execution was cancelled",
      ));
    }
    let promise: Promise<T>;
    try {
      promise = Promise.resolve(operation());
    } catch (error) {
      promise = Promise.reject(error);
    }
    admitted.push(promise);
    if (protectsPublication) {
      protectedOperations.add(promise);
      void promise.then(
        () => {
          protectedPublicationSucceeded = true;
          protectedOperations.delete(promise);
        },
        () => {
          protectedOperations.delete(promise);
          if (deadlineExpired) hardTimeout();
        },
      );
    }
    void promise.catch(() => undefined);
    return promise;
  };

  const leasedUseCases: {
    artifactWriter?: ToolArtifactWriterCapability;
    media?: ToolMediaCapability;
    render?: ToolRenderCapability;
    speech?: ToolSpeechCapability;
  } = {};
  if (sideEffect === "local-write" && availableUseCases.artifactWriter !== undefined) {
    const writer = availableUseCases.artifactWriter;
    const artifactWriter: ToolArtifactWriterCapability = Object.freeze({
      write(path: RelativeArtifactPath, suppliedCancellation: ToolCancellationToken): Promise<void> {
        if (state !== "active") {
          return Promise.reject(createToolBoundaryError("Tool capability lease has expired"));
        }
        if (suppliedCancellation !== cancellation) {
          return Promise.reject(createToolBoundaryError("Tool capability requires the active cancellation token"));
        }
        return admit(async () => {
          await writer.write(path, privateSignal);
        }, true);
      },
    });
    leasedUseCases.artifactWriter = artifactWriter;
  }
  if (sideEffect === "local-write" && availableUseCases.media !== undefined) {
    const media = availableUseCases.media;
    leasedUseCases.media = Object.freeze<ToolMediaCapability>({
      process(input, suppliedCancellation) {
        if (suppliedCancellation !== cancellation) {
          return Promise.reject(createToolBoundaryError("Tool capability requires the active cancellation token"));
        }
        return admit(() => media.process(input, privateSignal), true);
      },
    });
  }
  if (sideEffect === "local-write" && availableUseCases.render !== undefined) {
    const render = availableUseCases.render;
    leasedUseCases.render = Object.freeze<ToolRenderCapability>({
      render(input, suppliedCancellation) {
        if (suppliedCancellation !== cancellation) {
          return Promise.reject(createToolBoundaryError("Tool capability requires the active cancellation token"));
        }
        return admit(() => render.render(input, privateSignal), true);
      },
    });
  }
  if (sideEffect === "external-cost" && availableUseCases.speech !== undefined) {
    const speech = availableUseCases.speech;
    leasedUseCases.speech = Object.freeze<ToolSpeechCapability>({
      synthesize(input, suppliedCancellation) {
        if (suppliedCancellation !== cancellation) {
          return Promise.reject(createToolBoundaryError("Tool capability requires the active cancellation token"));
        }
        return admit(() => speech.synthesize(input, privateSignal), true);
      },
    });
  }
  const useCases: ToolCapabilities = Object.freeze(leasedUseCases);

  const trace: ToolTraceEmitter = Object.freeze({
    emit(argumentsValue: Readonly<Record<string, unknown>>): Promise<void> {
      return admit(async () => {
        await emitContextTrace(argumentsValue);
      });
    },
  });

  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    cancellation,
    close(): Promise<void> {
      if (closePromise !== undefined) {
        return closePromise;
      }
      state = "closing";
      closePromise = (async () => {
        const closeErrors: unknown[] = [];
        if (listening) {
          try {
            Reflect.apply(removeEventListener, callerSignal, ["abort", forwardAbort]);
          } catch (error) {
            closeErrors.push(error);
          }
          listening = false;
        }
        if (!signalIsAborted(privateSignal)) {
          try {
            controller.abort();
          } catch (error) {
            closeErrors.push(error);
          }
        }
        const settled = Promise.allSettled(admitted);
        const outcome = await Promise.race([
          settled.then((results) => ({ kind: "settled" as const, results })),
          deadlineReached.then(() => ({ kind: "deadline" as const })),
        ]);
        state = "revoked";
        if (outcome?.kind === "settled") {
          for (const result of outcome.results) {
            if (result.status === "rejected") {
              closeErrors.push(result.reason);
            }
          }
        }
        if (closeErrors.length > 0) {
          throw closeErrors[0];
        }
      })();
      void closePromise.catch(() => undefined);
      return closePromise;
    },
    finish(): void {
      finished = true;
      clearTimeout(timeoutHandle);
      if (settlementHandle !== undefined) clearTimeout(settlementHandle);
    },
    run<T>(operation: Promise<T>): Promise<T> {
      return Promise.race([operation, deadlineInterruption]);
    },
    get timedOut() {
      return hardTimedOut;
    },
    trace,
    useCases,
  });
}

function normalizeBoundaryError(error: unknown): OnePixErrorRecord {
  try {
    const parsed = onePixErrorRecordSchema.safeParse(error);
    if (parsed.success && isSecretSafeBoundaryMessage(parsed.data.message)) {
      return Object.freeze(parsed.data);
    }
    if (error instanceof z.ZodError) {
      return createToolBoundaryError("Tool boundary validation failed");
    }
  } catch {
    return genericToolExecutionError;
  }
  return genericToolExecutionError;
}

function frozenArtifacts(artifacts: readonly ArtifactRecord[]): readonly ArtifactRecord[] {
  return Object.freeze(artifacts.map((artifact) => Object.freeze(artifactRecordSchema.parse(artifact))));
}

function ensureOneToolCall(consumption: BudgetConsumption): void {
  if (consumption.tool_calls !== 1) {
    throw createToolBoundaryError("Tool execution budget must charge exactly one tool call");
  }
}

function assertPolicyWithinApprovedPlan(
  requested: BudgetPolicy,
  approved: BudgetPolicy,
): void {
  const fields = [
    "max_approval_points",
    "max_cost_microunits",
    "max_time_ms",
    "max_tool_calls",
  ] as const;
  if (fields.some((field) => requested[field] > approved[field])) {
    throw createToolBoundaryError("Tool budget policy exceeds the approved plan budget");
  }
}

function validateReplay(request: ToolExecutionRequest, definition: RegisteredToolDefinition<unknown, unknown>): void {
  if (definition.idempotency === "safe") {
    if (request.idempotency_key !== undefined) {
      throw createToolBoundaryError("Safe Tool calls cannot carry an idempotency key");
    }
    if (request.replay === "auto") {
      throw createToolBoundaryError("Safe Tool calls cannot be auto-replayed");
    }
    return;
  }

  if (definition.idempotency === "keyed") {
    if (request.idempotency_key === undefined) {
      throw createToolBoundaryError("Keyed Tool calls require an idempotency key");
    }
    if (request.replay === "explicit") {
      throw createToolBoundaryError("Keyed Tool calls use idempotency keys rather than explicit replay");
    }
    return;
  }

  if (request.idempotency_key !== undefined) {
    throw createToolBoundaryError("Unsafe Tool calls cannot carry an idempotency key");
  }
  if (request.replay !== "none") {
    throw createToolBoundaryError("Unsafe Tool calls cannot be replayed");
  }
}

function validateTraceMetadata(request: ToolExecutionRequest): void {
  agentTraceSchema.parse({
    approval: { approval_id: "metadata-validation", decision: "approved" },
    arguments: {},
    budget_consumption: request.budget.consumption,
    model: request.model,
    pipeline_task_id: request.pipeline_task_id,
    schema_version: 1,
    skill: request.skill,
    tool: request.tool,
  });
}

export class ToolExecutor {
  readonly #approvalPolicy: ApprovalPolicy;
  readonly #artifactReferences: readonly ArtifactRecord[];
  readonly #budgetAccount: ToolBudgetAccount;
  readonly #budgetConsumer: ToolBudgetConsumer;
  readonly #registry: ToolRegistry;
  readonly #traceSink: ToolTraceSink;
  readonly #useCases: ToolApplicationUseCases;

  constructor(dependencies: ToolExecutorDependencies) {
    try {
      const {
        approvalPolicy,
        artifactReferences = [],
        budgetAccount,
        budgetConsumer,
        registry,
        traceSink,
        useCases = {},
      } = dependencies;
      this.#approvalPolicy = approvalPolicy;
      this.#artifactReferences = frozenArtifacts(artifactReferences);
      this.#budgetAccount = createToolBudgetAccount(budgetAccount);
      this.#budgetConsumer = budgetConsumer;
      this.#registry = registry;
      this.#traceSink = traceSink;
      this.#useCases = createToolApplicationUseCases(useCases);
    } catch {
      throw new Error("Invalid Tool executor dependencies");
    }
  }

  async execute<O = unknown>(request: unknown): Promise<O> {
    try {
      const parsedRequest = toolExecutionRequestSchema.parse(request);
      const definition = this.#resolve(parsedRequest.tool);
      assertToolPolicyCombination(definition);
      const parsedInput = definition.inputSchema.parse(parsedRequest.input);
      validateReplay(parsedRequest, definition);
      validateTraceMetadata(parsedRequest);
      const consumption = this.#chargeBudget(parsedRequest.budget.policy, parsedRequest.budget.consumption);
      let approval: ApprovalDecision | undefined;
      const lease = createExecutionLease(
        parsedRequest.signal,
        this.#useCases,
        definition.sideEffect,
        consumption.time_ms,
        async (argumentsValue) => {
          if (approval === undefined) {
            throw createToolBoundaryError("Tool approval is unavailable");
          }
          await this.#emitTrace(parsedRequest, argumentsValue, consumption, approval);
        },
      );
      try {
        let output: unknown;
        let operationError: unknown;
        let operationFailed = false;
        try {
          approval = await lease.run(this.#approve(parsedRequest, definition));
          output = await lease.run((async () => {
            lease.cancellation.throwIfAborted();
            await this.#budgetConsumer.consume(consumption, {
              account: this.#budgetAccount,
              ...(parsedRequest.idempotency_key === undefined ? {} : { idempotency_key: parsedRequest.idempotency_key }),
              pipeline_task_id: parsedRequest.pipeline_task_id,
              tool: parsedRequest.tool,
            });
            const context = this.#context(parsedRequest, consumption, lease);
            lease.cancellation.throwIfAborted();
            return definition.execute(parsedInput, context);
          })());
        } catch (error) {
          operationFailed = true;
          operationError = error;
        }
        let closeError: unknown;
        let closeFailed = false;
        try {
          await lease.close();
        } catch (error) {
          closeFailed = true;
          closeError = error;
        }
        if (lease.timedOut) {
          throw createToolBoundaryError("Tool execution timed out");
        }
        if (operationFailed) {
          throw operationError;
        }
        if (closeFailed) {
          throw closeError;
        }
        if (approval === undefined) {
          throw createToolBoundaryError("Tool approval is unavailable");
        }
        const parsedOutput = definition.outputSchema.parse(output);
        if (definition.trace === "input") {
          await lease.run(this.#emitTrace(parsedRequest, parsedInput, consumption, approval));
        }
        if (lease.timedOut) {
          throw createToolBoundaryError("Tool execution timed out");
        }
        return parsedOutput as O;
      } finally {
        lease.finish();
      }
    } catch (error) {
      throw normalizeBoundaryError(error);
    }
  }

  #resolve(reference: { readonly id: string; readonly version: ContractVersion }): RegisteredToolDefinition<unknown, unknown> {
    const definition = this.#registry.resolve(reference);
    if (definition === undefined) {
      throw createToolBoundaryError("Unknown Tool");
    }
    return definition;
  }

  async #approve(request: ToolExecutionRequest, definition: RegisteredToolDefinition<unknown, unknown>): Promise<ApprovalDecision> {
    if (definition.approval === "never") {
      if (request.approval !== undefined || request.approval_id !== undefined) {
        throw createToolBoundaryError("Approval metadata is not valid for a never-approval Tool");
      }
      return { approval_id: "approval-not-required", decision: "approved" };
    }

    if (definition.approval === "conditional" && request.approval_id !== undefined) {
      throw createToolBoundaryError("Caller approval proof is not valid for a conditional-approval Tool");
    }
    if (definition.approval === "always" && request.approval_id === undefined) {
      throw createToolBoundaryError("Caller approval proof is required for an always-approval Tool");
    }
    if (request.approval === undefined) {
      throw createToolBoundaryError("Approval metadata is required for this Tool");
    }

    const approvalRequest = approvalRequestSchema.parse({
      approval_point: request.approval.approval_point,
      pipeline_task_id: request.pipeline_task_id,
      plan: request.approval.plan,
      schema_version: 1,
    });
    assertPolicyWithinApprovedPlan(
      request.budget.policy,
      approvalRequest.plan.budget,
    );
    const matchingStep = approvalRequest.plan.steps.find(
      (step) =>
        step.stage === approvalRequest.approval_point.stage &&
        step.tools.some(
          (tool) => tool.id === request.tool.id && tool.version === request.tool.version,
        ),
    );
    if (matchingStep === undefined) {
      throw createToolBoundaryError("Tool approval is not bound to the requested Tool and stage");
    }
    const decision = approvalDecisionSchema.parse(await this.#approvalPolicy.evaluate(approvalRequest));
    if (decision.decision !== "approved") {
      throw createToolBoundaryError(`Tool approval was ${decision.decision}`);
    }
    if (definition.approval === "always" && decision.approval_id !== request.approval_id) {
      throw createToolBoundaryError("Tool approval proof does not match the policy decision");
    }
    return decision;
  }

  #chargeBudget(policy: BudgetPolicy, consumption: BudgetConsumption): BudgetConsumption {
    const parsed = validateBudgetConsumptionAgainstPolicy(policy, consumption);
    ensureOneToolCall(parsed);
    return Object.freeze({ ...parsed });
  }

  #context(
    request: ToolExecutionRequest,
    consumption: BudgetConsumption,
    lease: ToolExecutionLease,
  ) {
    return Object.freeze({
      artifactReferences: this.#artifactReferences,
      budget: this.#budgetAccount,
      budgetConsumption: consumption,
      cancellation: lease.cancellation,
      pipelineTaskId: request.pipeline_task_id as TaskId,
      trace: lease.trace,
      useCases: lease.useCases,
    });
  }

  async #emitTrace(
    request: ToolExecutionRequest,
    input: unknown,
    consumption: BudgetConsumption,
    approval: ApprovalDecision,
  ): Promise<void> {
    const event = agentTraceSchema.parse({
      approval,
      arguments: input,
      budget_consumption: consumption,
      model: request.model,
      pipeline_task_id: request.pipeline_task_id,
      schema_version: 1,
      skill: request.skill,
      tool: request.tool,
    });
    await this.#traceSink.emit(event);
  }
}
