import {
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
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type StrictJsonValue,
  type WorkflowCancelRequest,
  type WorkflowCollectRequest,
  type WorkflowExecutionPort,
  type WorkflowExecutionResult,
  type WorkflowSubmission,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";

import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../http/contracts.js";
import type {
  ResolvedWorkflowResource,
  WorkflowResourceResolver,
  WorkflowResultMaterializer,
} from "../workflow/contracts.js";
import {
  WorkflowTaskBindingStore,
  type WorkflowTaskOwnership,
} from "../workflow/task-bindings.js";
import {
  credentialFor,
  failure,
  freezeValue,
  httpLimits,
  normalizeTransportFailure,
  throwForHttpStatus,
  type RunningHubHttpTransportPort,
} from "./metadata.js";
import {
  runningHubMappingDigest,
  runningHubProviderDigest,
} from "./mapping.js";
import {
  RUNNINGHUB_POLL_INTERVAL_MS,
  parseBoundedRunningHubJson,
  runningHubCreateResponseSchema,
  runningHubOutputMedia,
  runningHubOutputResponseSchema,
  runningHubTaskIdSchema,
  runningHubTerminalResponseSchema,
  runningHubUploadResponseSchema,
  runningHubWorkflowBundleSchema,
  type RunningHubInputBinding,
  type RunningHubTerminalResponse,
  type RunningHubWorkflowBundle,
} from "./schemas.js";
import {
  consumeResource,
  createAbortableSleeper,
  deferred,
  isTerminalFailure,
  raceWithStop,
  remapFailure,
  safeCorrelationId,
  validResource,
} from "./runtime.js";
import {
  taskStateFor,
  type RunningHubTaskClaim,
  type RunningHubTaskStateStore,
} from "./task-state.js";

const ADAPTER = { id: "runninghub", version: "1.0.0" } as const;
const MATERIALIZER_FAILURE_ALLOWLIST = new Set([
  "CANCELLED:cancel:false",
  "DOWNLOAD_FAILED:download:false",
  "DOWNLOAD_FAILED:download:true",
  "OUTPUT_REJECTED:download:false",
  "NETWORK_UNAVAILABLE:download:true",
  "TIMEOUT:download:true",
  "UPSTREAM_UNAVAILABLE:download:true",
]);

export interface RunningHubAdapterDependencies {
  readonly bindings: WorkflowTaskBindingStore;
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: RunningHubHttpTransportPort;
  readonly materializer: WorkflowResultMaterializer;
  readonly resources: WorkflowResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

export class RunningHubWorkflowAdapter implements WorkflowExecutionPort {
  readonly #bundle: RunningHubWorkflowBundle;
  readonly #dependencies: RunningHubAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #tasks: RunningHubTaskStateStore;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    bundle: RunningHubWorkflowBundle,
    dependencies: RunningHubAdapterDependencies,
  ) {
    try {
      this.#profile = freezeValue(safeProviderProfileV4Schema.parse(profile)) as SafeProviderProfileV4;
      this.#model = freezeValue(modelDescriptorSchema.parse(model)) as ModelDescriptor;
      this.#bundle = freezeValue(runningHubWorkflowBundleSchema.parse(bundle)) as RunningHubWorkflowBundle;
      this.#dependencies = dependencies;
      this.#tasks = taskStateFor(dependencies.bindings);
      this.#assertPinnedConfiguration();
    } catch {
      throw new TypeError("RunningHub workflow adapter configuration is invalid");
    }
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
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    const submission = deferred<WorkflowSubmission>();
    let createStarted = false;
    const permit = this.#dependencies.concurrency.run(
      this.#concurrencyKey(),
      this.#profile.limits.concurrency,
      { deadline_at_ms: deadlineAtMs, signal },
      async () => {
        try {
          const nodeInfoList = await this.#bindNodeInfo(request, signal, deadlineAtMs);
          this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
          createStarted = true;
          const externalTaskRef = await this.#createTask(
            nodeInfoList,
            request.correlation_id,
            signal,
            deadlineAtMs,
          );
          const submittedAt = new Date(this.#dependencies.clock.now()).toISOString();
          const result = workflowSubmissionSchema.parse({
            adapter: ADAPTER,
            external_task_ref: externalTaskRef,
            schema_version: 1,
            submitted_at: submittedAt,
          });
          const ownership = this.#ownership({
            external_task_ref: externalTaskRef,
            task_id: request.task_id,
          });
          const terminal = this.#tasks.register(ownership);
          try {
            await this.#dependencies.bindings.bind(
              {
                adapter: ADAPTER,
                external_task_ref: externalTaskRef,
                profile_id: this.#profile.profile_id,
                snapshot_id: this.#dependencies.snapshot_id,
                submitted_at: submittedAt,
                task_id: request.task_id,
                workflow_digest: this.#bundle.descriptor.digest,
              },
              { kind: "runninghub", mapping: this.#bundle },
            );
          } catch {
            this.#tasks.abandon(ownership);
            throw this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false);
          }
          submission.resolve(result);
          await terminal;
        } catch (value) {
          if (value instanceof DefiniteSubmissionError) {
            submission.reject(value.error);
            return;
          }
          submission.reject(createStarted
            ? this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false)
            : this.#stoppedOrNormalized(value, signal, deadlineAtMs, request.correlation_id, "submit"));
        }
      },
    );
    void permit.catch((value: unknown) => {
      submission.reject(createStarted
        ? this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false)
        : this.#stoppedOrNormalized(value, signal, deadlineAtMs, request.correlation_id, "submit"));
    });
    return submission.promise;
  }

  async collect(untrusted: WorkflowCollectRequest, signal: AbortSignal): Promise<WorkflowExecutionResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: WorkflowCollectRequest;
    try {
      request = workflowCollectRequestSchema.parse(untrusted);
      await this.#owned(request, correlationId);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    const ownership = this.#ownership(request);
    const localClaim = this.#tasks.claim(ownership);
    if (localClaim !== undefined) {
      return this.#collectClaim(request, localClaim, signal, deadlineAtMs);
    }
    const reconciliationClaim = this.#tasks.claimReconciliation(ownership);
    if (reconciliationClaim === undefined) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    let callbackStarted = false;
    try {
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => {
          callbackStarted = true;
          return this.#collectClaim(request, reconciliationClaim, signal, deadlineAtMs);
        },
      );
    } catch (value) {
      throw this.#stoppedOrNormalized(value, signal, deadlineAtMs, request.correlation_id, "poll");
    } finally {
      if (!callbackStarted) this.#tasks.release(reconciliationClaim);
    }
  }

  async cancel(untrusted: WorkflowCancelRequest, _signal: AbortSignal): Promise<void> {
    const correlationId = safeCorrelationId(untrusted);
    try {
      workflowCancelRequestSchema.parse(untrusted);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    throw this.#failure("CAPABILITY_UNAVAILABLE", correlationId, "cancel", false);
  }

  async #collectClaim(
    request: WorkflowCollectRequest,
    claim: RunningHubTaskClaim,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<WorkflowExecutionResult> {
    let terminal = false;
    try {
      const files = await this.#pollOutputs(
        request.external_task_ref,
        request.correlation_id,
        signal,
        deadlineAtMs,
      );
      terminal = true;
      const artifacts = await this.#materialize(files, request, signal, deadlineAtMs);
      await this.#dependencies.bindings.complete(this.#ownership(request));
      this.#tasks.settle(claim);
      return workflowExecutionResultSchema.parse({
        adapter: ADAPTER,
        artifacts,
        diagnostics: [],
        external_task_ref: request.external_task_ref,
        task_id: request.task_id,
      });
    } catch (value) {
      const error = value instanceof TerminalRunningHubError
        ? value.error
        : this.#stoppedOrNormalized(value, signal, deadlineAtMs, request.correlation_id, "poll");
      if (terminal || value instanceof TerminalRunningHubError || isTerminalFailure(error)) {
        await this.#completeBestEffort(this.#ownership(request));
        this.#tasks.settle(claim);
      } else {
        this.#tasks.release(claim);
      }
      throw error;
    }
  }

  async #bindNodeInfo(
    request: WorkflowSubmitRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<readonly RunningHubNodeInfo[]> {
    if (request.artifacts.length !== 0) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const allowedParameters = new Set(
      this.#bundle.inputs.filter(({ source }) => source === "parameter").map(({ parameter }) => parameter),
    );
    if (Object.keys(request.parameters).some((parameter) => !allowedParameters.has(parameter))) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }

    const result: RunningHubNodeInfo[] = [];
    let resourceIndex = 0;
    for (const binding of this.#bundle.inputs) {
      let fieldValue: string | number | boolean | undefined;
      if (binding.source === "parameter") {
        const value = request.parameters[binding.parameter];
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
          fieldValue = value;
        } else if (value !== undefined || binding.required) {
          throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
        }
      } else {
        const reference = request.resources[resourceIndex];
        if (reference !== undefined) {
          resourceIndex += 1;
          const resolved = await raceWithStop(
            this.#dependencies.resources.resolve({ ref: reference, task_id: request.task_id }, signal),
            signal,
            deadlineAtMs,
            this.#dependencies.clock,
            request.correlation_id,
          );
          fieldValue = await this.#upload(resolved, binding, request.correlation_id, signal, deadlineAtMs);
        } else if (binding.required) {
          throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
        }
      }
      if (fieldValue !== undefined) {
        result.push({
          fieldName: binding.input_field,
          fieldValue,
          nodeId: binding.node_id,
        });
      }
    }
    if (resourceIndex !== request.resources.length) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    return Object.freeze(result.map((item) => Object.freeze(item)));
  }

  async #upload(
    resource: ResolvedWorkflowResource,
    binding: RunningHubInputBinding,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<string> {
    if (!validResource(resource, binding.media_kind)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const bytes = await consumeResource(
      resource,
      signal,
      deadlineAtMs,
      this.#dependencies.clock,
      correlationId,
    );
    const response = await this.#executeRequest(
      "idempotent-submit",
      signal,
      deadlineAtMs,
      async () => this.#request({
        credential: credentialFor(this.#profile, false, true),
        headers: {
          accept: "application/json",
        },
        limits: httpLimits(this.#profile, this.#remaining(deadlineAtMs, correlationId)),
        method: "POST",
        multipart: {
          fields: { fileType: "input" },
          file: {
            body: bytes,
            content_type: resource.content_type,
            field: "file",
            filename: "onepix-upload.bin",
          },
        },
        operation: "idempotent-submit",
        origin: this.#profile.endpoint.origin,
        path: "/task/openapi/upload",
        proxy: this.#profile.endpoint.proxy,
      }, signal, correlationId, "submit"),
    );
    throwForHttpStatus(response, "submit");
    try {
      return runningHubUploadResponseSchema.parse(
        parseBoundedRunningHubJson(response.body),
      ).data.fileName;
    } catch {
      throw this.#failure("UPSTREAM_REJECTED", correlationId, "decode", false);
    }
  }

  async #createTask(
    nodeInfoList: readonly RunningHubNodeInfo[],
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<string> {
    let response: ProviderHttpResponse;
    try {
      response = await this.#request({
        credential: credentialFor(this.#profile, true),
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        json: {
          nodeInfoList,
          workflowId: this.#bundle.remote_workflow_ref,
        },
        limits: httpLimits(this.#profile, this.#remaining(deadlineAtMs, correlationId)),
        method: "POST",
        operation: "non-idempotent-submit",
        origin: this.#profile.endpoint.origin,
        path: "/task/openapi/create",
        proxy: this.#profile.endpoint.proxy,
      }, signal, correlationId, "submit");
    } catch {
      throw this.#failure("SUBMISSION_UNKNOWN", correlationId, "submit", false);
    }
    try {
      throwForHttpStatus(response, "submit");
    } catch (value) {
      throw new DefiniteSubmissionError(
        value instanceof ProviderOperationError
          ? this.#failure(value.failure.code, correlationId, "submit", value.failure.retryable)
          : this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false),
      );
    }
    let parsed: unknown;
    try {
      parsed = parseBoundedRunningHubJson(response.body);
    } catch {
      throw this.#failure("SUBMISSION_UNKNOWN", correlationId, "submit", false);
    }
    const success = runningHubCreateResponseSchema.safeParse(parsed);
    if (success.success) return success.data.data.taskId;
    const terminal = runningHubTerminalResponseSchema.safeParse(parsed);
    if (terminal.success) {
      throw new DefiniteSubmissionError(this.#vendorFailure(terminal.data, correlationId, "submit"));
    }
    throw this.#failure("SUBMISSION_UNKNOWN", correlationId, "submit", false);
  }

  async #pollOutputs(
    taskId: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ) {
    for (;;) {
      this.#throwIfStopped(signal, deadlineAtMs, correlationId);
      const response = await this.#executeRequest(
        "read",
        signal,
        deadlineAtMs,
        async () => this.#request({
          credential: credentialFor(this.#profile, true),
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          json: { taskId },
          limits: httpLimits(this.#profile, this.#remaining(deadlineAtMs, correlationId)),
          method: "POST",
          operation: "read",
          origin: this.#profile.endpoint.origin,
          path: "/task/openapi/outputs",
          proxy: this.#profile.endpoint.proxy,
        }, signal, correlationId, "poll"),
      );
      throwForHttpStatus(response, "poll");
      let parsed: unknown;
      try {
        parsed = parseBoundedRunningHubJson(response.body);
      } catch {
        throw new TerminalRunningHubError(
          this.#failure("OUTPUT_INVALID", correlationId, "decode", false),
        );
      }
      const output = runningHubOutputResponseSchema.safeParse(parsed);
      if (output.success) {
        if (output.data.code === 0) return output.data.data;
        await this.#sleepForPoll(signal, deadlineAtMs, correlationId);
        continue;
      }
      const terminal = runningHubTerminalResponseSchema.safeParse(parsed);
      if (terminal.success) {
        throw new TerminalRunningHubError(this.#vendorFailure(terminal.data, correlationId, "poll"));
      }
      if (isNumericVendorEnvelope(parsed) && parsed.code !== 0) {
        throw new TerminalRunningHubError(
          this.#failure("UPSTREAM_REJECTED", correlationId, "poll", false),
        );
      }
      throw new TerminalRunningHubError(
        this.#failure("OUTPUT_INVALID", correlationId, "decode", false),
      );
    }
  }

  async #materialize(
    files: readonly { readonly fileType: string; readonly fileUrl: string }[],
    request: WorkflowCollectRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<readonly GenerationArtifactRef[]> {
    const expectedKinds = new Set(this.#bundle.outputs.map(({ media_kind }) => media_kind));
    const artifacts: GenerationArtifactRef[] = [];
    for (const file of files) {
      const media = runningHubOutputMedia(file.fileType);
      if (media === undefined || !expectedKinds.has(media.kind)) {
        throw new TerminalRunningHubError(
          this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false),
        );
      }
      this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
      let artifact: GenerationArtifactRef;
      try {
        artifact = generationArtifactRefSchema.parse(
          await this.#dependencies.materializer.materialize({
            content_type: media.content_type,
            kind: media.kind,
            task_id: request.task_id,
            url: file.fileUrl,
          }, signal),
        );
      } catch (value) {
        throw new TerminalRunningHubError(this.#materializerFailure(value, request.correlation_id));
      }
      if (artifact.task_id !== request.task_id || artifact.kind !== media.kind) {
        throw new TerminalRunningHubError(
          this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false),
        );
      }
      artifacts.push(artifact);
    }
    return Object.freeze(artifacts);
  }

  async #executeRequest(
    semantics: "idempotent-submit" | "read",
    signal: AbortSignal,
    deadlineAtMs: number,
    operation: () => Promise<ProviderHttpResponse>,
  ): Promise<ProviderHttpResponse> {
    return executeProviderOperation({
      clock: this.#dependencies.clock,
      operation,
      policy: {
        deadline_at_ms: deadlineAtMs,
        initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
        max_attempts: this.#profile.limits.max_attempts,
        max_delay_ms: this.#profile.limits.retry_max_delay_ms,
      },
      semantics,
      signal,
      sleeper: createAbortableSleeper(this.#dependencies.clock),
    });
  }

  async #request(
    input: ProviderHttpRequest,
    signal: AbortSignal,
    correlationId: string,
    phase: "poll" | "submit",
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      throw remapFailure(
        normalizeTransportFailure(value, signal, phase),
        correlationId,
        phase,
      );
    }
  }

  #vendorFailure(
    response: RunningHubTerminalResponse,
    correlationId: string,
    phase: "poll" | "submit",
  ): ProviderOperationError {
    const code = response.code;
    if (code === 802 || code === 811 || code === 1002) {
      return this.#failure("AUTHENTICATION_FAILED", correlationId, phase, false);
    }
    if (code === 416 || code === 812) {
      return this.#failure("QUOTA_EXCEEDED", correlationId, phase, false);
    }
    if (code === 421 || code === 1003) {
      return this.#failure("RATE_LIMITED", correlationId, phase, true);
    }
    if (code === 415 || code === 500 || (code >= 1000 && code <= 1012)) {
      return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
    if (code === 803) {
      return this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return this.#failure("UPSTREAM_REJECTED", correlationId, phase, false);
  }

  #materializerFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (value instanceof ProviderOperationError) {
      const key = `${value.failure.code}:${value.failure.phase}:${String(value.failure.retryable)}`;
      if (MATERIALIZER_FAILURE_ALLOWLIST.has(key)) {
        return this.#failure(
          value.failure.code,
          correlationId,
          value.failure.phase,
          value.failure.retryable,
        );
      }
    }
    return this.#failure("DOWNLOAD_FAILED", correlationId, "download", false);
  }

  async #owned(
    request: {
      readonly external_task_ref: string;
      readonly profile_id?: string;
      readonly task_id: string;
    },
    correlationId: string,
  ) {
    if (
      request.profile_id !== undefined &&
      request.profile_id !== this.#profile.profile_id
    ) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const taskId = runningHubTaskIdSchema.safeParse(request.external_task_ref);
    if (!taskId.success) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    const binding = await this.#dependencies.bindings.require(this.#ownership(request));
    if (
      binding.adapter.id !== ADAPTER.id ||
      binding.adapter.version !== ADAPTER.version ||
      binding.profile_id !== this.#profile.profile_id ||
      binding.snapshot_id !== this.#dependencies.snapshot_id ||
      binding.workflow_digest !== this.#bundle.descriptor.digest
    ) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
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

  #assertPinnedConfiguration(): void {
    const providerDigest = runningHubProviderDigest(this.#profile);
    if (
      this.#profile.adapter.id !== ADAPTER.id ||
      this.#profile.adapter.version !== ADAPTER.version ||
      this.#profile.provider_id !== "runninghub" ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== ADAPTER.id ||
      this.#model.adapter.version !== ADAPTER.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      !this.#model.capabilities.includes("workflow") ||
      this.#bundle.provider_digest !== providerDigest ||
      this.#bundle.descriptor.digest !== runningHubMappingDigest(this.#bundle) ||
      this.#bundle.descriptor.adapter.id !== ADAPTER.id ||
      this.#bundle.descriptor.adapter.version !== ADAPTER.version ||
      this.#bundle.descriptor.provider_id !== this.#profile.provider_id ||
      this.#bundle.descriptor.model_id !== this.#model.model_id ||
      this.#bundle.descriptor.supports_cancel
    ) {
      throw new TypeError("RunningHub workflow adapter selection is invalid");
    }
  }

  #assertRequestSelection(request: WorkflowSubmitRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      request.selection.workflow_id !== this.#bundle.descriptor.workflow_id
    ) {
      throw new TypeError("RunningHub workflow request selection is invalid");
    }
  }

  async #completeBestEffort(request: WorkflowTaskOwnership): Promise<void> {
    try {
      await this.#dependencies.bindings.complete(request);
    } catch {
      // The terminal failure remains authoritative.
    }
  }

  async #sleepForPoll(signal: AbortSignal, deadlineAtMs: number, correlationId: string): Promise<void> {
    const remaining = this.#remaining(deadlineAtMs, correlationId);
    if (RUNNINGHUB_POLL_INTERVAL_MS >= remaining) {
      throw this.#failure("TIMEOUT", correlationId, "poll", true);
    }
    try {
      await createAbortableSleeper(this.#dependencies.clock).sleep(RUNNINGHUB_POLL_INTERVAL_MS, signal);
    } catch {
      this.#throwIfStopped(signal, deadlineAtMs, correlationId);
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "poll", true);
    }
  }

  #deadlineAtMs(correlationId: string): number {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return deadlineAtMs;
  }

  #remaining(deadlineAtMs: number, correlationId: string): number {
    const remaining = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remaining) || remaining <= 0) {
      throw this.#failure("TIMEOUT", correlationId, "poll", true);
    }
    return remaining;
  }

  #throwIfStopped(signal: AbortSignal, deadlineAtMs: number, correlationId: string): void {
    if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
    if (this.#dependencies.clock.now() >= deadlineAtMs) {
      throw this.#failure("TIMEOUT", correlationId, "poll", true);
    }
  }

  #stoppedOrNormalized(
    value: unknown,
    signal: AbortSignal,
    deadlineAtMs: number,
    correlationId: string,
    phase: "poll" | "submit",
  ): ProviderOperationError {
    if (signal.aborted) return this.#failure("CANCELLED", correlationId, "cancel", false);
    if (this.#dependencies.clock.now() >= deadlineAtMs) {
      return this.#failure("TIMEOUT", correlationId, phase, true);
    }
    if (value instanceof ProviderOperationError) {
      return this.#failure(value.failure.code, correlationId, value.failure.phase, value.failure.retryable);
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: "cancel" | "configure" | "connect" | "decode" | "download" | "poll" | "submit",
    retryable: boolean,
  ): ProviderOperationError {
    return failure(code, phase, retryable, correlationId, this.#model.model_id);
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:workflow` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:workflow`;
  }
}

interface RunningHubNodeInfo extends Readonly<Record<string, StrictJsonValue>> {
  readonly fieldName: string;
  readonly fieldValue: string | number | boolean;
  readonly nodeId: string;
}

class DefiniteSubmissionError extends Error {
  readonly error: ProviderOperationError;

  constructor(error: ProviderOperationError) {
    super("RunningHub submission was rejected");
    this.error = error;
  }
}

class TerminalRunningHubError extends Error {
  readonly error: ProviderOperationError;

  constructor(error: ProviderOperationError) {
    super("RunningHub task reached a terminal failure");
    this.error = error;
  }
}

function isNumericVendorEnvelope(value: unknown): value is { readonly code: number } {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).code === "number";
}
