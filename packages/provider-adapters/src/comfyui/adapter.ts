import {
  correlationIdSchema,
  generationArtifactRefSchema,
  modelDescriptorSchema,
  ProviderOperationError,
  safeProviderProfileV4Schema,
  workflowCancelRequestSchema,
  workflowCollectRequestSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type GenerationArtifactRef,
  type GenerationTaskId,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type WorkflowCancelRequest,
  type WorkflowCollectRequest,
  type WorkflowExecutionPort,
  type WorkflowExecutionResult,
  type WorkflowSubmission,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type {
  ComfyUiWorkflowBundle,
  ResolvedWorkflowResource,
  WorkflowResourceResolver,
} from "../workflow/contracts.js";
import { comfyUiWorkflowBundleSchema } from "../workflow/contracts.js";
import {
  WorkflowTaskBindingStore,
  type WorkflowTaskOwnership,
} from "../workflow/task-bindings.js";
import {
  MAX_COMFYUI_OUTPUTS,
  comfyUiClientIdSchema,
  comfyUiOutputFileSchema,
  comfyUiPromptIdSchema,
  type ComfyUiHistory,
  type ComfyUiOutputFile,
  type ComfyUiQueueState,
} from "./schemas.js";
import {
  taskStateFor,
  type ComfyUiTaskStateStore,
} from "./task-state.js";

const ADAPTER = { id: "comfyui", version: "1.0.0" } as const;
const POLL_INTERVAL_MS = 25;

export interface ComfyUiTransportPort {
  deletePending(promptId: string, signal: AbortSignal): Promise<void>;
  history(promptId: string, signal: AbortSignal): Promise<ComfyUiHistory | undefined>;
  interrupt(signal: AbortSignal): Promise<void>;
  queue(signal: AbortSignal): Promise<ComfyUiQueueState>;
  submit(
    prompt: Record<string, unknown>,
    clientId: string,
    signal: AbortSignal,
  ): Promise<{ readonly prompt_id: string }>;
  upload(
    resource: ResolvedWorkflowResource,
    signal: AbortSignal,
  ): Promise<{ readonly name: string; readonly subfolder: string; readonly type: "input" }>;
  viewUrl(output: ComfyUiOutputFile): string;
  waitForCompletion(clientId: string, promptId: string, signal: AbortSignal): Promise<"success">;
}

export interface ComfyUiWorkflowMaterializeRequest {
  readonly content_type: string;
  readonly kind: GenerationArtifactRef["kind"];
  readonly output: ComfyUiOutputFile;
  readonly task_id: GenerationTaskId;
}

export interface ComfyUiWorkflowResultMaterializer {
  materialize(
    input: ComfyUiWorkflowMaterializeRequest,
    signal: AbortSignal,
  ): Promise<GenerationArtifactRef>;
}

export interface ComfyUiAdapterDependencies {
  readonly bindings: WorkflowTaskBindingStore;
  readonly clientId: () => string;
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly materializer: ComfyUiWorkflowResultMaterializer;
  readonly resources: WorkflowResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
  readonly transport: ComfyUiTransportPort;
}

export class ComfyUiTransportEventError extends Error {
  readonly comfyui_status: "error" | "interrupted";

  constructor(status: "error" | "interrupted") {
    super("ComfyUI workflow event failed");
    this.name = "ComfyUiTransportEventError";
    this.comfyui_status = status;
  }
}

export class ComfyUiConnectionLostError extends Error {
  constructor() {
    super("ComfyUI WebSocket connection lost");
    this.name = "ComfyUiConnectionLostError";
  }
}

export class ComfyUiWorkflowAdapter implements WorkflowExecutionPort {
  readonly #bundle: ComfyUiWorkflowBundle;
  readonly #dependencies: ComfyUiAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #tasks: ComfyUiTaskStateStore;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    bundle: ComfyUiWorkflowBundle,
    dependencies: ComfyUiAdapterDependencies,
  ) {
    this.#profile = freezeValue(safeProviderProfileV4Schema.parse(profile)) as SafeProviderProfileV4;
    this.#model = freezeValue(modelDescriptorSchema.parse(model)) as ModelDescriptor;
    this.#bundle = freezeValue(comfyUiWorkflowBundleSchema.parse(bundle)) as ComfyUiWorkflowBundle;
    this.#dependencies = dependencies;
    this.#tasks = taskStateFor(dependencies.bindings);
  }

  async submit(untrusted: WorkflowSubmitRequest, signal: AbortSignal): Promise<WorkflowSubmission> {
    const correlationId = safeCorrelationId(untrusted);
    let request: WorkflowSubmitRequest;
    try {
      request = workflowSubmitRequestSchema.parse(untrusted);
      this.#assertRequestSelection(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const scope = this.#scope(signal, request.correlation_id);
    const submission = deferred<WorkflowSubmission>();
    let promptStarted = false;
    try {
      const permit = this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: scope.deadlineAtMs, signal: scope.signal },
        async () => {
          try {
            const prompt = await this.#bindPrompt(request, scope.signal);
            const clientId = this.#clientId(request.correlation_id);
            this.#throwIfStopped(scope, request.correlation_id);
            promptStarted = true;
            let submitted: { readonly prompt_id: string };
            try {
              submitted = await this.#dependencies.transport.submit(prompt, clientId, scope.signal);
            } catch {
              throw this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false);
            }
            const promptId = comfyUiPromptIdSchema.safeParse(submitted.prompt_id);
            if (!promptId.success) {
              throw this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false);
            }
            const submittedAt = new Date(this.#dependencies.clock.now()).toISOString();
            const result = workflowSubmissionSchema.parse({
              adapter: ADAPTER,
              external_task_ref: promptId.data,
              schema_version: 1,
              submitted_at: submittedAt,
            });
            const ownership = this.#ownership({
              external_task_ref: promptId.data,
              task_id: request.task_id,
            });
            const terminal = this.#tasks.register(ownership);
            try {
              await this.#dependencies.bindings.bind({
                adapter: ADAPTER,
                client_id: clientId,
                external_task_ref: promptId.data,
                profile_id: this.#profile.profile_id,
                snapshot_id: this.#dependencies.snapshot_id,
                submitted_at: submittedAt,
                task_id: request.task_id,
                workflow_digest: this.#bundle.descriptor.digest,
              });
            } catch {
              this.#tasks.abandon(ownership);
              throw this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false);
            }
            submission.resolve(result);
            await terminal;
          } catch (value) {
            submission.reject(promptStarted
              ? this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false)
              : this.#stoppedOrNormalized(value, scope, request.correlation_id, "submit"));
          }
        },
      );
      void permit.catch((value: unknown) => {
        submission.reject(promptStarted
          ? this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false)
          : this.#stoppedOrNormalized(value, scope, request.correlation_id, "submit"));
      });
      return await submission.promise;
    } finally {
      scope.close();
    }
  }

  async collect(untrusted: WorkflowCollectRequest, signal: AbortSignal): Promise<WorkflowExecutionResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: WorkflowCollectRequest;
    try {
      request = workflowCollectRequestSchema.parse(untrusted);
      await this.#owned(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const scope = this.#scope(signal, request.correlation_id);
    const ownership = this.#ownership(request);
    const claim = this.#tasks.claim(ownership, "collect");
    if (claim === undefined) {
      scope.close();
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    let providerTerminal = false;
    try {
      const binding = await this.#owned(request);
      if (this.#profile.endpoint.kind === "comfyui-local" && this.#profile.endpoint.progress === "websocket") {
        try {
          await this.#dependencies.transport.waitForCompletion(
            binding.client_id ?? "",
            binding.external_task_ref,
            scope.signal,
          );
        } catch (value) {
          this.#throwIfStopped(scope, request.correlation_id);
          const status = eventStatus(value);
          if (status === "error") {
            providerTerminal = true;
            throw this.#failure("UPSTREAM_REJECTED", request.correlation_id, "poll", false);
          }
          if (status === "interrupted") {
            providerTerminal = true;
            throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
          }
          if (!(value instanceof ComfyUiConnectionLostError)) {
            providerTerminal = true;
            throw value;
          }
        }
      }

      const history = await this.#pollHistory(binding.external_task_ref, request.correlation_id, scope);
      providerTerminal = true;
      const artifacts = await this.#materialize(history, request, scope.signal);
      await this.#dependencies.bindings.complete(ownership);
      this.#tasks.settle(claim);
      return workflowExecutionResultSchema.parse({
        adapter: ADAPTER,
        artifacts,
        diagnostics: [],
        external_task_ref: request.external_task_ref,
        task_id: request.task_id,
      });
    } catch (value) {
      const terminal = value instanceof ComfyUiTerminalError;
      const error = terminal
        ? value.error
        : this.#stoppedOrNormalized(value, scope, request.correlation_id, "poll");
      if (providerTerminal || terminal || isTerminalFailure(error)) {
        await this.#completeBestEffort(ownership);
        this.#tasks.settle(claim);
      } else {
        this.#tasks.release(claim);
      }
      throw error;
    } finally {
      scope.close();
    }
  }

  async cancel(untrusted: WorkflowCancelRequest, signal: AbortSignal): Promise<void> {
    const correlationId = safeCorrelationId(untrusted);
    let request: WorkflowCancelRequest;
    try {
      request = workflowCancelRequestSchema.parse(untrusted);
      await this.#owned(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const scope = this.#scope(signal, request.correlation_id);
    const ownership = this.#ownership(request);
    const claim = this.#tasks.claim(ownership, "cancel");
    if (claim === undefined) {
      scope.close();
      throw this.#failure("CANCEL_UNSAFE", request.correlation_id, "cancel", false);
    }
    let mutationComplete = false;
    try {
      const queue = await this.#dependencies.transport.queue(scope.signal);
      if (
        queue.pending_prompt_ids.includes(request.external_task_ref) &&
        queue.running_prompt_ids.includes(request.external_task_ref)
      ) throw this.#failure("CANCEL_UNSAFE", request.correlation_id, "cancel", false);
      if (queue.pending_prompt_ids.includes(request.external_task_ref)) {
        await this.#dependencies.transport.deletePending(request.external_task_ref, scope.signal);
        mutationComplete = true;
        await this.#dependencies.bindings.complete(ownership);
        this.#tasks.settle(claim);
        return;
      }
      if (
        this.#profile.limits.concurrency === 1 &&
        queue.pending_prompt_ids.length === 0 &&
        queue.running_prompt_ids.length === 1 &&
        queue.running_prompt_ids[0] === request.external_task_ref
      ) {
        await this.#dependencies.transport.interrupt(scope.signal);
        mutationComplete = true;
        await this.#dependencies.bindings.complete(ownership);
        this.#tasks.settle(claim);
        return;
      }
      throw this.#failure("CANCEL_UNSAFE", request.correlation_id, "cancel", false);
    } catch (value) {
      const error = this.#stoppedOrNormalized(value, scope, request.correlation_id, "cancel");
      if (mutationComplete) {
        await this.#completeBestEffort(ownership);
        this.#tasks.settle(claim);
      } else {
        this.#tasks.release(claim);
      }
      throw error;
    } finally {
      scope.close();
    }
  }

  async #bindPrompt(request: WorkflowSubmitRequest, signal: AbortSignal): Promise<Record<string, unknown>> {
    const prompt = structuredClone(this.#bundle.graph);
    let resourceIndex = 0;
    let artifactIndex = 0;
    for (const binding of this.#bundle.inputs) {
      const node = prompt[binding.node_id];
      if (node === null || Array.isArray(node) || typeof node !== "object") {
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
      const inputs = (node as Record<string, unknown>).inputs;
      if (inputs === null || Array.isArray(inputs) || typeof inputs !== "object" || !(binding.input_field in inputs)) {
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
      let value: unknown;
      if (binding.source === "parameter") {
        value = request.parameters[binding.parameter];
      } else if (binding.source === "resource") {
        const reference = request.resources[resourceIndex];
        if (reference !== undefined) {
          resourceIndex += 1;
          const resolved = await this.#dependencies.resources.resolve({ ref: reference, task_id: request.task_id }, signal);
          const uploaded = await this.#dependencies.transport.upload(resolved, signal);
          value = uploaded.subfolder === "" ? uploaded.name : `${uploaded.subfolder}/${uploaded.name}`;
        }
      } else {
        const artifact = request.artifacts[artifactIndex];
        if (artifact !== undefined) {
          artifactIndex += 1;
          value = artifact.id;
        }
      }
      if (value === undefined) {
        if (binding.required) throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
        continue;
      }
      const current = (inputs as Record<string, unknown>)[binding.input_field];
      if (
        binding.source === "parameter" &&
        (value === null || typeof value === "object" || typeof value !== typeof current)
      ) throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      (inputs as Record<string, unknown>)[binding.input_field] = value;
    }
    if (resourceIndex !== request.resources.length || artifactIndex !== request.artifacts.length) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    return prompt;
  }

  async #pollHistory(
    promptId: string,
    correlationId: string,
    scope: OperationScope,
  ): Promise<ComfyUiHistory> {
    for (;;) {
      this.#throwIfStopped(scope, correlationId);
      const history = await this.#dependencies.transport.history(promptId, scope.signal);
      this.#throwIfStopped(scope, correlationId);
      if (history !== undefined && history.completed) {
        if (history.status === "success") return history;
        if (history.status === "interrupted") {
          throw new ComfyUiTerminalError(this.#failure("CANCELLED", correlationId, "cancel", false));
        }
        throw new ComfyUiTerminalError(this.#failure("UPSTREAM_REJECTED", correlationId, "poll", false));
      }
      await sleep(POLL_INTERVAL_MS, scope.signal, this.#dependencies.clock);
    }
  }

  async #materialize(
    history: ComfyUiHistory,
    request: WorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<readonly GenerationArtifactRef[]> {
    const candidates: Array<{ readonly file: ComfyUiOutputFile; readonly kind: "audio" | "image" | "video" }> = [];
    for (const binding of this.#bundle.outputs) {
      const group = history.outputs[binding.node_id];
      if (group === undefined) continue;
      const fields = outputFields(binding.media_kind, binding.output);
      const files = fields.map((field) => group[field]).find((value) => value !== undefined);
      if (files === undefined) continue;
      for (const untrusted of files) {
        const file = comfyUiOutputFileSchema.safeParse(untrusted);
        if (!file.success || candidates.length >= MAX_COMFYUI_OUTPUTS) {
          throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
        }
        candidates.push({ file: file.data, kind: binding.media_kind });
      }
    }
    if (candidates.length === 0) throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);

    const artifacts: GenerationArtifactRef[] = [];
    for (const candidate of candidates) {
      let artifact: GenerationArtifactRef;
      try {
        artifact = generationArtifactRefSchema.parse(await this.#dependencies.materializer.materialize({
          content_type: contentType(candidate.kind, candidate.file.filename),
          kind: candidate.kind,
          output: candidate.file,
          task_id: request.task_id,
        }, signal));
      } catch (value) {
        if (value instanceof ProviderOperationError) throw value;
        throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", false);
      }
      if (artifact.task_id !== request.task_id || artifact.kind !== candidate.kind) {
        throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
      }
      artifacts.push(artifact);
    }
    return Object.freeze(artifacts);
  }

  #assertRequestSelection(request: WorkflowSubmitRequest): void {
    if (
      this.#profile.endpoint.kind !== "comfyui-local" ||
      this.#profile.credential_ref !== undefined ||
      this.#profile.provider_id !== "comfyui.local" ||
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      request.selection.workflow_id !== this.#bundle.descriptor.workflow_id ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#bundle.descriptor.provider_id !== this.#profile.provider_id ||
      this.#bundle.descriptor.model_id !== this.#model.model_id ||
      this.#bundle.descriptor.adapter.id !== ADAPTER.id ||
      this.#bundle.descriptor.adapter.version !== ADAPTER.version ||
      !this.#model.capabilities.includes("workflow")
    ) throw new TypeError("ComfyUI workflow selection is invalid");
  }

  async #owned(request: {
    readonly external_task_ref: string;
    readonly profile_id?: string;
    readonly task_id: string;
  }) {
    if (
      request.profile_id !== undefined &&
      request.profile_id !== this.#profile.profile_id
    ) {
      throw this.#failure("CONFIG_INVALID", "correlation_00000000000000000000000000", "configure", false);
    }
    const binding = await this.#dependencies.bindings.require(this.#ownership(request));
    if (
      binding.adapter.id !== ADAPTER.id ||
      binding.adapter.version !== ADAPTER.version ||
      binding.profile_id !== this.#profile.profile_id ||
      binding.snapshot_id !== this.#dependencies.snapshot_id ||
      binding.workflow_digest !== this.#bundle.descriptor.digest
    ) throw this.#failure("CONFIG_INVALID", "correlation_00000000000000000000000000", "configure", false);
    return binding;
  }

  #ownership(
    request: { readonly external_task_ref: string; readonly task_id: string },
  ): WorkflowTaskOwnership {
    return {
      adapter: ADAPTER,
      external_task_ref: request.external_task_ref,
      profile_id: this.#profile.profile_id,
      snapshot_id: this.#dependencies.snapshot_id,
      task_id: request.task_id,
      workflow_digest: this.#bundle.descriptor.digest,
    };
  }

  #clientId(correlationId: string): string {
    try {
      return comfyUiClientIdSchema.parse(this.#dependencies.clientId());
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
  }

  #scope(signal: AbortSignal, correlationId: string): OperationScope {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    return createOperationScope(signal, deadlineAtMs, this.#dependencies.clock);
  }

  #throwIfStopped(scope: OperationScope, correlationId: string): void {
    if (scope.callerSignal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
    if (scope.timedOut() || this.#dependencies.clock.now() >= scope.deadlineAtMs) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
  }

  #normalize(value: unknown, correlationId: string, phase: "cancel" | "poll" | "submit"): ProviderOperationError {
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === ADAPTER.id &&
      value.failure.adapter.version === ADAPTER.version &&
      value.failure.provider_id === this.#profile.provider_id &&
      value.failure.model_id === this.#model.model_id &&
      value.failure.correlation_id === correlationId
    ) return value;
    if (value instanceof ProviderOperationError) {
      return this.#failure(value.failure.code, correlationId, phase, value.failure.retryable);
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
  }

  #stoppedOrNormalized(
    value: unknown,
    scope: OperationScope,
    correlationId: string,
    phase: "cancel" | "poll" | "submit",
  ): ProviderOperationError {
    try {
      this.#throwIfStopped(scope, correlationId);
    } catch (stopped) {
      return stopped as ProviderOperationError;
    }
    return this.#normalize(value, correlationId, phase);
  }

  async #completeBestEffort(request: WorkflowTaskOwnership): Promise<void> {
    try {
      await this.#dependencies.bindings.complete(request);
    } catch {
      // The local terminal state still owns permit release exactly once.
    }
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: "cancel" | "configure" | "connect" | "decode" | "download" | "poll" | "submit",
    retryable: boolean,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER,
      code,
      correlation_id: correlationId,
      detail: "ComfyUI workflow operation failed",
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
    }));
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:workflow` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:workflow`;
  }
}

interface OperationScope {
  readonly callerSignal: AbortSignal;
  readonly deadlineAtMs: number;
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  close(): void;
}

class ComfyUiTerminalError extends Error {
  readonly error: ProviderOperationError;

  constructor(error: ProviderOperationError) {
    super("ComfyUI workflow reached a terminal failure");
    this.name = "ComfyUiTerminalError";
    this.error = error;
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly reject: (reason: unknown) => void;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let settled = false;
  let rejectPromise: ((reason: unknown) => void) | undefined;
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    rejectPromise = reject;
    resolvePromise = resolve;
  });
  return {
    promise,
    reject(reason) {
      if (settled) return;
      settled = true;
      rejectPromise?.(reason);
    },
    resolve(value) {
      if (settled) return;
      settled = true;
      resolvePromise?.(value);
    },
  };
}

function safeCorrelationId(value: unknown): string {
  if (value === null || typeof value !== "object") return "correlation_00000000000000000000000000";
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, "correlation_id");
    if (descriptor === undefined || !("value" in descriptor)) return "correlation_00000000000000000000000000";
    const parsed = correlationIdSchema.safeParse(descriptor.value);
    return parsed.success ? parsed.data : "correlation_00000000000000000000000000";
  } catch {
    return "correlation_00000000000000000000000000";
  }
}

function isTerminalFailure(error: ProviderOperationError): boolean {
  return !error.failure.retryable &&
    error.failure.code !== "CANCELLED" &&
    error.failure.code !== "CANCEL_UNSAFE";
}

function createOperationScope(
  callerSignal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
): OperationScope {
  const controller = new AbortController();
  let expired = false;
  const onAbort = () => controller.abort();
  callerSignal.addEventListener("abort", onAbort, { once: true });
  if (callerSignal.aborted) controller.abort();
  const delayMs = Math.max(0, deadlineAtMs - clock.now());
  const timer = clock.setTimeout(() => {
    expired = true;
    controller.abort();
  }, delayMs);
  return {
    callerSignal,
    deadlineAtMs,
    signal: controller.signal,
    timedOut: () => expired,
    close() {
      clock.clearTimeout(timer);
      callerSignal.removeEventListener("abort", onAbort);
    },
  };
}

function eventStatus(value: unknown): "error" | "interrupted" | undefined {
  if (value instanceof ComfyUiTransportEventError) return value.comfyui_status;
  if (typeof value === "object" && value !== null && "comfyui_status" in value) {
    const status = value.comfyui_status;
    if (status === "error" || status === "interrupted") return status;
  }
  return undefined;
}

function outputFields(kind: "audio" | "image" | "video", configured: string): readonly string[] {
  const conventional = kind === "image" ? "images" : kind === "video" ? "gifs" : "audio";
  return configured === conventional ? [configured] : [configured, conventional];
}

function contentType(kind: "audio" | "image" | "video", filename: string): string {
  const extension = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  const known: Readonly<Record<string, string>> = {
    flac: "audio/flac",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    ogg: "audio/ogg",
    png: "image/png",
    wav: "audio/wav",
    webm: "video/webm",
    webp: "image/webp",
  };
  const value = known[extension];
  if (value === undefined || !value.startsWith(`${kind === "audio" ? "audio" : kind}/`)) {
    throw new TypeError("ComfyUI output content type is invalid");
  }
  return value;
}

function sleep(delayMs: number, signal: AbortSignal, clock: ProviderSemaphoreClock): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("ComfyUI polling stopped"));
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: unknown;
    const finish = (aborted: boolean) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (timer !== undefined) clock.clearTimeout(timer);
      if (aborted) reject(new Error("ComfyUI polling stopped"));
      else resolve();
    };
    const onAbort = () => finish(true);
    signal.addEventListener("abort", onAbort, { once: true });
    timer = clock.setTimeout(() => finish(false), delayMs);
    if (signal.aborted) onAbort();
  });
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)])));
  }
  return value;
}
