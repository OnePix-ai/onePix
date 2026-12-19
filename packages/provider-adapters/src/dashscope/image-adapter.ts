import { acceptedStatus, requireAcceptedDownload, requireReady } from "../direct-media/accepted-download.js";
import { safeDirectMediaMaterializationFailureKind } from "../direct-media/materialization.js";
import { readReportedModelId } from "../core/reported-model.js";
import { createHash } from "node:crypto";
import {
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  modelDescriptorSchema,
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type ProviderFailure,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import {
  DirectMediaDataUrlStopError,
  type DirectMediaMaterializationError,
  directMediaModelBindingMatchesModel,
  directMediaMaterializationRequestSchema,
  executeAsyncDirectMedia,
  prepareDirectMediaDataUrls,
  verifyDirectMediaMaterializedResult,
  type AsyncDirectMediaFailureObservationInput,
  type AsyncDirectMediaFailureObservation,
  type AsyncDirectMediaPollResult,
  type AsyncDirectMediaRetry,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskRecovery,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type {
  ProviderMediaHttpRequest,
} from "../node/media-http-transport.js";
import {
  dashScopeImageAsyncAcceptedResponseSchema,
  dashScopeImageAsyncPollResponseSchema,
  dashScopeImageCancelResponseSchema,
  dashScopeImageModelVersion,
  dashScopeImageSyncResponseSchema,
  dashScopeQwenImage,
  dashScopeQwenImageAsyncPollResponseSchema,
  dashScopeQwenImageDimensions,
  dashScopeQwenImageMaxBytes,
  dashScopeQwenImageSyncResponseSchema,
  dashScopeWan26ImageDimensions,
  dashScopeWan27ImageDimensions,
  parseDashScopeProviderJson,
} from "./schemas.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const SYNC_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const ASYNC_PATH = "/api/v1/services/aigc/image-generation/generation";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface DashScopeImageLocalRejection {
  readonly schema_version: 1;
  readonly kind: "dashscope-image-local-rejection";
  readonly request_digest: string;
  readonly task_id: ImageGenerationRequest["task_id"];
  readonly profile_id: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly correlation_id: string;
  readonly adapter: ProviderFailure["adapter"];
  readonly code: "CONFIG_INVALID";
  readonly phase: "configure";
  readonly retryable: false;
}
const localRejections = new WeakMap<ProviderOperationError, {
  readonly proof: Readonly<DashScopeImageLocalRejection>;
  readonly failure: string;
}>();
/** Only this adapter's entry request-constraint check creates unsent evidence.
 * Error text, reconstructed errors, recovery and another request cannot. */
export function readDashScopeImageLocalRejection(error: unknown, request: unknown): Readonly<DashScopeImageLocalRejection> | undefined {
  if (!(error instanceof ProviderOperationError)) return;
  const original = localRejections.get(error);
  if (!original) return;
  try {
    const parsed = imageGenerationRequestSchema.parse(request), proof = original.proof;
    if (canonicalProviderJson(error.failure) === original.failure &&
        parsed.task_id === proof.task_id && parsed.correlation_id === proof.correlation_id &&
        parsed.selection.profile_id === proof.profile_id && parsed.selection.provider_id === proof.provider_id &&
        parsed.selection.model_id === proof.model_id &&
        createHash("sha256").update(canonicalProviderJson(parsed)).digest("hex") === proof.request_digest) return proof;
  } catch { /* Missing original request identity retains uncertainty. */ }
  return;
}

type DashScopeImageProtocol =
  | "dashscope-image-2.6-sync"
  | "dashscope-image-2.7-sync"
  | "dashscope-image-2.7-async"
  | "dashscope-qwen-image-async"
  | "token-plan-image-sync"
  | "token-plan-qwen-image-sync"
  | "token-plan-wan-image-sync";

type DashScopeImageParameters = StrictJsonRecord & {
  readonly prompt_extend?: boolean;
  readonly thinking_mode?: boolean;
  readonly watermark: boolean;
};

type DashScopeImageProviderResult = {
  readonly reportedModelId?: string | undefined;
  readonly url: string;
};

export interface DashScopeImageAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly control: DashScopeImageHttpTransport;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: DashScopeImageHttpTransport;
  readonly observe_failure: (
    input: AsyncDirectMediaFailureObservationInput,
  ) => Promise<AsyncDirectMediaFailureObservation>;
  readonly poll_interval_ms: number;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
  readonly snapshot: ProviderConfigSnapshot;
  readonly store: DirectMediaTaskBindingStore;
}

export interface DashScopeImageHttpTransport {
  request(
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}

export class DashScopeImageAdapter implements ImageGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: DashScopeImageAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #snapshot: ProviderConfigSnapshot;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: DashScopeImageAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = binding;
      this.#dependencies = dependencies;
      this.#snapshot = verifyProviderConfigSnapshot(dependencies.snapshot);
      this.#assertConfiguration();
    } catch {
      throw new TypeError("DashScope Image adapter configuration is invalid");
    }
  }

  async inspectAccepted(signal: AbortSignal) {
    return acceptedStatus((await this.#readAccepted(signal)).poll);
  }

  async #readAccepted(signal: AbortSignal) {
    const { taskId, correlationId, externalTaskRef } = await requireAcceptedDownload(
      this.#dependencies, this.#binding, this.#profile, signal,
    );
    const deadline = this.#deadlineAtMs(correlationId);
    const poll = await this.#poll(externalTaskRef, correlationId, signal, deadline, true);
    return { taskId, correlationId, poll };
  }

  async downloadAccepted(signal: AbortSignal) {
    const { taskId, correlationId, poll } = await this.#readAccepted(signal);
    const result = requireReady(poll);
    return this.#materializeProviderResult(result, taskId, correlationId, signal, true);
  }

  async generate(
    untrusted: ImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<ImageGenerationResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: ImageGenerationRequest;
    let parameters: DashScopeImageParameters;
    try {
      request = imageGenerationRequestSchema.parse(untrusted);
      this.#assertSelection(request);
      parameters = this.#parameters(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    try {
      this.#assertRequest(request);
    } catch {
      const error = this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      // This branch precedes concurrency, resource resolution and every transport.
      // A retained recovery already owns an accepted job and cannot prove unsent.
      if (this.#dependencies.recovery === undefined) {
        const proof: Readonly<DashScopeImageLocalRejection> = Object.freeze({
          schema_version: 1, kind: "dashscope-image-local-rejection",
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          task_id: request.task_id, profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id, model_id: this.#model.model_id,
          correlation_id: request.correlation_id, adapter: Object.freeze({ ...this.#profile.adapter }),
          code: "CONFIG_INVALID", phase: "configure", retryable: false,
        });
        localRejections.set(error, { proof, failure: canonicalProviderJson(error.failure) });
      }
      throw error;
    }
    if (signal.aborted) throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#snapshot.snapshot_id}:${this.#profile.profile_id}:image`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => this.#generate(request, parameters, signal, deadlineAtMs),
      );
    } catch (value) {
      throw this.#remapFailure(value, request.correlation_id);
    }
  }

  async #generate(
    request: ImageGenerationRequest,
    parameters: DashScopeImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ImageGenerationResult> {
    switch (this.#protocol()) {
      case "dashscope-image-2.6-sync":
      case "dashscope-image-2.7-sync":
      case "token-plan-image-sync":
      case "token-plan-qwen-image-sync":
      case "token-plan-wan-image-sync":
        return this.#generateSynchronous(request, parameters, signal, deadlineAtMs);
      case "dashscope-image-2.7-async":
      case "dashscope-qwen-image-async":
        return this.#generateAsynchronous(request, parameters, signal, deadlineAtMs);
    }
  }

  async #generateSynchronous(
    request: ImageGenerationRequest,
    parameters: DashScopeImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ImageGenerationResult> {
    const result = await executeProviderOperation({
      clock: this.#dependencies.clock,
      operation: async () => {
        const json = await this.#requestBody(request, parameters, signal, deadlineAtMs);
        const response = await this.#request(
          this.#dependencies.media,
          this.#httpRequest({
            headers: { accept: "application/json" },
            json,
            method: "POST",
            operation: "non-idempotent-submit",
            path: SYNC_PATH,
          }, deadlineAtMs, request.correlation_id),
          signal,
          request.correlation_id,
          "submit",
        );
        this.#throwForStatus(response, request.correlation_id, "submit");
        try {
          const parsed = (
            this.#protocol() === "token-plan-qwen-image-sync"
              ? dashScopeQwenImageSyncResponseSchema
              : dashScopeImageSyncResponseSchema
          ).parse(parseDashScopeProviderJson(response.body));
          return { url: parsed.output.choices[0]!.message.content[0]!.image, reportedModelId: readReportedModelId(parsed.model) };
        } catch {
          throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
        }
      },
      policy: this.#retryPolicy(deadlineAtMs),
      semantics: "non-idempotent-submit",
      signal,
      sleeper: this.#dependencies.sleeper,
    });
    return this.#materialize(result, request, signal);
  }

  async #generateAsynchronous(
    request: ImageGenerationRequest,
    parameters: DashScopeImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ImageGenerationResult> {
    const recovery = this.#dependencies.recovery;
    if (recovery !== undefined && !this.#recoveryMatches(recovery, request)) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const submitBody = recovery === undefined
      ? await this.#requestBody(request, parameters, signal, deadlineAtMs)
      : undefined;
    const materialized = await executeAsyncDirectMedia<DashScopeImageProviderResult>({
      execution: recovery === undefined ? {
        bind_input: (accepted) => ({
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          credential_ref: this.#profile.credential_ref!,
          external_task_ref: accepted.external_task_ref,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
        }),
        reservation_input: {
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          credential_ref: this.#profile.credential_ref!,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
        },
        kind: "new",
      } : {
        kind: "recovery",
        recovery,
      },
      failure_context: {
        adapter: this.#profile.adapter,
        correlation_id: request.correlation_id,
        model_id: this.#model.model_id,
        provider_id: this.#profile.provider_id,
      },
      materialize: async (result, persisted, operationSignal) => this.#materializeProviderResult(
        result,
        persisted.identity.task_id,
        request.correlation_id,
        operationSignal,
        true,
      ),
      observe_failure: this.#dependencies.observe_failure,
      poll_interval_ms: this.#dependencies.poll_interval_ms,
      protocol: {
        submit: async (operationSignal) => {
          if (submitBody === undefined) {
            throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
          }
          const response = await this.#request(
            this.#dependencies.media,
            this.#httpRequest({
              headers: { accept: "application/json", "x-dashscope-async": "enable" },
              json: submitBody,
              method: "POST",
              operation: "non-idempotent-submit",
              path: ASYNC_PATH,
            }, deadlineAtMs, request.correlation_id),
            operationSignal,
            request.correlation_id,
            "submit",
          );
          this.#throwForStatus(response, request.correlation_id, "submit");
          try {
            const parsed = dashScopeImageAsyncAcceptedResponseSchema.parse(parseDashScopeProviderJson(response.body));
            return { external_task_ref: parsed.output.task_id };
          } catch {
            throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
          }
        },
        poll: async (externalTaskRef, operationSignal) => this.#poll(
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
        ),
        cancel: async (externalTaskRef, operationSignal) => this.#cancel(
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
        ),
      },
      retry: {
        clock: this.#dependencies.clock,
        policy: this.#retryPolicy(deadlineAtMs),
        sleeper: this.#dependencies.sleeper,
      },
      store: this.#dependencies.store,
    }, signal);
    if (materialized.kind !== "image") {
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", false);
    }
    return imageGenerationResultSchema.parse({
      ...(materialized.reported_model_id === undefined ? {} : { reported_model_id: materialized.reported_model_id }),
      adapter: this.#profile.adapter,
      artifact: materialized.artifact,
      diagnostics: [],
      height: materialized.height,
      mime_type: materialized.mime_type,
      task_id: materialized.task_id,
      width: materialized.width,
    });
  }

  async #poll(
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
    checkingReceipt = false,
  ): Promise<AsyncDirectMediaPollResult<DashScopeImageProviderResult>> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "GET",
        operation: "read",
        path: `/api/v1/tasks/${encodeURIComponent(externalTaskRef)}`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "poll",
    );
    this.#throwForStatus(response, correlationId, "poll");
    try {
      const schema = this.#protocol() === "dashscope-qwen-image-async"
        ? dashScopeQwenImageAsyncPollResponseSchema : dashScopeImageAsyncPollResponseSchema;
      const parsed = schema.parse(parseDashScopeProviderJson(response.body));
      if (parsed.output.task_id !== externalTaskRef) throw new TypeError();
      switch (parsed.output.task_status) {
        case "PENDING":
          return { kind: "pending", status: "queued" };
        case "RUNNING":
          return { kind: "pending", status: "running" };
        case "SUCCEEDED":
          return {
            kind: "succeeded",
            result: { url: parsed.output.choices[0]!.message.content[0]!.image, reportedModelId: readReportedModelId(parsed.model) },
          };
        case "CANCELED":
          return { failure: this.#failureValue("CANCELLED", correlationId, "poll", false), kind: "failed" };
        case "UNKNOWN":
          if (checkingReceipt) throw new TypeError();
          return { failure: this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), kind: "failed" };
        case "FAILED":
          return { failure: this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), kind: "failed" };
      }
    } catch (value) {
      if (value instanceof ProviderOperationError) throw value;
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false);
    }
  }

  async #cancel(
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<"cancelled" | "unsafe"> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "POST",
        operation: "non-idempotent-submit",
        path: `/api/v1/tasks/${encodeURIComponent(externalTaskRef)}/cancel`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "cancel",
    );
    if (response.status < 200 || response.status >= 300) return "unsafe";
    try {
      dashScopeImageCancelResponseSchema.parse(parseDashScopeProviderJson(response.body));
      return "cancelled";
    } catch {
      return "unsafe";
    }
  }

  async #requestBody(
    request: ImageGenerationRequest,
    parameters: DashScopeImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<StrictJsonRecord> {
    if (signal.aborted) {
      throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
    }
    if (this.#dependencies.clock.now() >= deadlineAtMs) {
      throw this.#failure("TIMEOUT", request.correlation_id, "connect", true);
    }
    try {
      const buildJson = (dataUrls: readonly string[]) => this.#providerBody(request, parameters, dataUrls);
      const dataUrls = await prepareDirectMediaDataUrls({
        build_json: buildJson,
        ...(this.#protocol() === "dashscope-qwen-image-async" ? { max_decoded_bytes: dashScopeQwenImageMaxBytes } : {}),
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: request.inputs.map((entry) => ({
          expected_kind: "image" as const,
          resource: entry.resource,
        })),
        resources: this.#dependencies.resources,
        signal,
        task_id: request.task_id,
      });
      return buildJson(dataUrls);
    } catch (value) {
      if (value instanceof DirectMediaDataUrlStopError) {
        throw this.#failure(
          value.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
          request.correlation_id,
          value.reason === "cancel" ? "cancel" : "connect",
          value.reason !== "cancel",
        );
      }
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
  }

  #providerBody(
    request: ImageGenerationRequest,
    parameters: DashScopeImageParameters,
    dataUrls: readonly string[],
  ): StrictJsonRecord {
    const content = [
      ...dataUrls.map((image) => ({ image })),
      { text: request.prompt },
    ];
    return {
      input: { messages: [{ content, role: "user" }] },
      model: this.#model.model_id,
      parameters: {
        ...parameters,
        ...(parameters.thinking_mode === undefined ? {} : { enable_sequential: false }),
        n: 1,
        size: `${request.width}*${request.height}`,
      },
    };
  }

  async #materialize(
    providerResult: DashScopeImageProviderResult,
    request: ImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<ImageGenerationResult> {
    const materialized = await this.#materializeProviderResult(
      providerResult,
      request.task_id,
      request.correlation_id,
      signal,
      false,
    );
    if (materialized.kind !== "image") throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", false);
    return imageGenerationResultSchema.parse({
      ...(materialized.reported_model_id === undefined ? {} : { reported_model_id: materialized.reported_model_id }),
      adapter: this.#profile.adapter,
      artifact: materialized.artifact,
      diagnostics: [],
      height: materialized.height,
      mime_type: materialized.mime_type,
      task_id: materialized.task_id,
      width: materialized.width,
    });
  }

  async #materializeProviderResult(
    providerResult: DashScopeImageProviderResult,
    taskId: ImageGenerationRequest["task_id"],
    correlationId: string,
    signal: AbortSignal,
    resumable: boolean,
  ) {
    let materializationRequest: DirectMediaMaterializationRequest;
    try {
      materializationRequest = directMediaMaterializationRequestSchema.parse({
        expected_kind: "image",
        source: { kind: "url", url: providerResult.url },
        task_id: taskId,
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }

    let materialized: DirectMediaMaterializedResult;
    try {
      if (signal.aborted) throw new TypeError();
      materialized = await this.#dependencies.materializer.materialize(materializationRequest, signal);
      if (signal.aborted) throw new TypeError();
    } catch (error) {
      if (signal.aborted) {
        if (resumable) {
          // Accepted async work can resume its download without generating again.
          throw new ProviderOperationError({
            ...this.#failureValue("CANCELLED", correlationId, "cancel", false),
            retryable: true,
          });
        }
        throw this.#failure("CANCELLED", correlationId, "cancel", false);
      }
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        "download",
        resumable,
        undefined,
        safeDashScopeImageMaterializationDetail(
          providerResult.url,
          safeDirectMediaMaterializationFailureKind(error),
        ),
      );
    }

    try {
      const verified = verifyDirectMediaMaterializedResult(materializationRequest, materialized);
      return providerResult.reportedModelId === undefined ? verified : { ...verified, reported_model_id: providerResult.reportedModelId };
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
  }

  async #request(
    transport: DashScopeImageHttpTransport,
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
    correlationId: string,
    phase: ProviderFailurePhase,
  ): Promise<ProviderHttpResponse> {
    try {
      return await transport.request(input, signal);
    } catch (value) {
      if (
        value instanceof ProviderOperationError &&
        value.failure.adapter.id === this.#profile.adapter.id
      ) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        throw this.#failure(transportFailureCode(value.failure.code), correlationId, phase, value.failure.retryable);
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
  }

  #httpRequest(
    input: Pick<ProviderMediaHttpRequest, "headers" | "method" | "operation" | "path"> &
      Partial<Pick<ProviderMediaHttpRequest, "json">>,
    deadlineAtMs: number,
    correlationId: string,
  ): Omit<ProviderMediaHttpRequest, "multipart"> {
    return {
      credential: {
        credential_ref: this.#profile.credential_ref!,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        },
      },
      deadline_at_ms: deadlineAtMs,
      headers: input.headers,
      ...(input.json === undefined ? {} : { json: input.json }),
      limits: this.#limits(deadlineAtMs, correlationId),
      method: input.method,
      operation: input.operation,
      origin: this.#profile.endpoint.origin,
      path: input.path,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    };
  }

  #throwForStatus(
    response: ProviderHttpResponse,
    correlationId: string,
    phase: ProviderFailurePhase,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) throw this.#failure("AUTHENTICATION_FAILED", correlationId, phase, false);
    if (response.status === 403) throw this.#failure("PERMISSION_DENIED", correlationId, phase, false);
    if (response.status === 429) {
      throw this.#failure(
        "RATE_LIMITED",
        correlationId,
        phase,
        true,
        retryAfter(response.headers["retry-after"]),
      );
    }
    if (response.status >= 500 && response.status < 600) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, phase, false);
  }

  #assertConfiguration(): void {
    const tokenPlan = this.#isTokenPlan();
    const expected = expectedProtocol(this.#model, tokenPlan);
    const exactIdentity = tokenPlan
      ? this.#profile.adapter.id === "aliyun-token-plan" &&
        this.#profile.adapter.version === "1.0.0" &&
        this.#profile.provider_id === "aliyun-token-plan" &&
        this.#profile.endpoint.origin ===
          "https://token-plan.cn-beijing.maas.aliyuncs.com"
      : this.#profile.adapter.id === ADAPTER.id &&
        this.#profile.adapter.version === ADAPTER.version &&
        this.#profile.provider_id === "dashscope";
    if (
      !exactIdentity ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== this.#profile.adapter.id ||
      this.#model.adapter.version !== this.#profile.adapter.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.version !== (tokenPlan ? "2026-08-23" : dashScopeImageModelVersion(this.#model.model_id)) ||
      this.#model.capabilities.length !== 1 ||
      this.#model.capabilities[0] !== "image" ||
      !this.#model.verified ||
      expected === undefined ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "image" ||
      this.#binding.protocol.operation !==
        (tokenPlan ? "token-plan-image" : "dashscope-image") ||
      this.#binding.protocol.output_policy !== "dashscope-managed" ||
      this.#binding.protocol.protocol !== expected.protocol ||
      this.#binding.protocol.submission !== expected.submission ||
      this.#binding.protocol.supports_cancel !== expected.supportsCancel ||
      !snapshotContainsProfile(this.#snapshot, this.#profile) ||
      !this.#profile.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(this.#model))
    ) throw new TypeError();
    const inputRoles = this.#binding.protocol.input_roles;
    if (expected.references ? canonicalProviderJson(inputRoles) !== canonicalProviderJson(["reference_image"]) : inputRoles.length !== 0) throw new TypeError();
    if (!Number.isSafeInteger(this.#dependencies.poll_interval_ms) || this.#dependencies.poll_interval_ms <= 0) throw new TypeError();
    if (expected.parameters === "qwen-async") {
      const qwen = dashScopeQwenImage(this.#model.model_id)!;
      if (canonicalProviderJson(this.#binding.parameters.parameter_schema) !== canonicalProviderJson(qwen.parameters.parameter_schema)) throw new TypeError();
      return;
    }
    const defaults = this.#binding.parameters.parse({});
    const expectedKeys = expected.parameters === "qwen"
      ? ["prompt_extend", "watermark"]
      : expected.parameters === "wan"
      ? ["thinking_mode", "watermark"]
      : ["watermark"];
    if (canonicalProviderJson(Object.keys(defaults).sort()) !== canonicalProviderJson(expectedKeys)) throw new TypeError();
    if (
      typeof defaults.watermark !== "boolean" ||
      (expected.parameters === "wan" &&
        typeof defaults.thinking_mode !== "boolean") ||
      (expected.parameters === "qwen" &&
        typeof defaults.prompt_extend !== "boolean")
    ) throw new TypeError();
  }

  #assertSelection(request: ImageGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id
    ) throw new TypeError();
  }

  #assertRequest(request: ImageGenerationRequest): void {
    const protocol = this.#protocol();
    if (protocol === "dashscope-qwen-image-async") {
      const { min_pixels, max_pixels, max_aspect_ratio } = dashScopeQwenImageDimensions;
      const pixels = request.width * request.height;
      if (!request.prompt.trim() ||
          request.inputs.length > dashScopeQwenImage(this.#model.model_id)!.maxReferences ||
          (request.inputs.length > 0 && request.parameters.prompt_extend_mode === "agent") ||
          pixels < min_pixels || pixels > max_pixels ||
          !ratioWithin(request.width, request.height, max_aspect_ratio)) throw new TypeError();
      return;
    }
    if (
      protocol === "token-plan-qwen-image-sync" ||
      protocol === "token-plan-wan-image-sync" ||
      protocol === "token-plan-image-sync"
    ) {
      const pixels = request.width * request.height;
      const maxInputs = !this.#model.input_modalities.includes("image")
        ? 0
        : protocol === "token-plan-qwen-image-sync"
        ? 3
        : 9;
      if (
        request.prompt.length > 5_000 ||
        request.inputs.length > maxInputs ||
        !Number.isSafeInteger(pixels) ||
        pixels < 768 * 768 ||
        pixels > 2048 * 2048 ||
        !ratioWithin(request.width, request.height, 8)
      ) throw new TypeError();
      return;
    }
    const maxPromptLength = protocol === "dashscope-image-2.6-sync" ? 2_100 : 5_000;
    if (request.prompt.length > maxPromptLength) throw new TypeError();
    const width = request.width;
    const height = request.height;
    const pixels = width * height;
    if (!Number.isSafeInteger(pixels)) throw new TypeError();
    if (protocol === "dashscope-image-2.6-sync") {
      const { min_pixels, max_pixels, max_aspect_ratio } = dashScopeWan26ImageDimensions;
      if (request.inputs.length !== 0 || pixels < min_pixels || pixels > max_pixels || !ratioWithin(width, height, max_aspect_ratio)) throw new TypeError();
      return;
    }
    const { min_pixels, max_pixels, max_aspect_ratio } = dashScopeWan27ImageDimensions;
    if (request.inputs.length > 9 || pixels < min_pixels || !ratioWithin(width, height, max_aspect_ratio)) throw new TypeError();
    const maxPixels = protocol === "dashscope-image-2.7-async" && request.inputs.length === 0
      ? 4096 * 4096
      : max_pixels;
    if (pixels > maxPixels) throw new TypeError();
  }

  #parameters(request: ImageGenerationRequest): DashScopeImageParameters {
    const parsed = this.#binding.parameters.parse(request.parameters);
    if (typeof parsed.watermark !== "boolean") throw new TypeError();
    if (this.#protocol() === "dashscope-qwen-image-async") {
      return { ...parsed, watermark: parsed.watermark };
    }
    const allowed = this.#protocol() === "token-plan-qwen-image-sync"
      ? ["prompt_extend", "watermark"]
      : this.#protocol() === "token-plan-image-sync"
      ? ["watermark"]
      : this.#protocol() === "dashscope-image-2.6-sync"
      ? ["watermark"]
      : ["thinking_mode", "watermark"];
    if (canonicalProviderJson(Object.keys(parsed).sort()) !== canonicalProviderJson(allowed)) throw new TypeError();
    if (this.#protocol() === "token-plan-qwen-image-sync") {
      if (typeof parsed.prompt_extend !== "boolean") throw new TypeError();
      return {
        prompt_extend: parsed.prompt_extend,
        watermark: parsed.watermark,
      };
    }
    if (
      this.#protocol() === "dashscope-image-2.6-sync" ||
      this.#protocol() === "token-plan-image-sync"
    ) return { watermark: parsed.watermark };
    if (typeof parsed.thinking_mode !== "boolean") throw new TypeError();
    return { thinking_mode: parsed.thinking_mode, watermark: parsed.watermark };
  }

  #recoveryMatches(recovery: DirectMediaTaskRecovery, request: ImageGenerationRequest): boolean {
    return recovery.request_digest === createHash("sha256").update(canonicalProviderJson(request)).digest("hex") && recovery.identity.task_id === request.task_id &&
      recovery.identity.model_id === this.#model.model_id &&
      recovery.identity.model_version === this.#model.version &&
      recovery.identity.profile_id === this.#profile.profile_id &&
      recovery.identity.provider_id === this.#profile.provider_id &&
      recovery.identity.snapshot_id === this.#snapshot.snapshot_id &&
      recovery.identity.protocol_digest === this.#binding.protocol.digest &&
      recovery.protocol.digest === this.#binding.protocol.digest;
  }

  #protocol(): DashScopeImageProtocol {
    return this.#binding.protocol.protocol as DashScopeImageProtocol;
  }

  #isTokenPlan(): boolean {
    return this.#profile.adapter.id === "aliyun-token-plan";
  }

  #retryPolicy(deadlineAtMs: number) {
    return {
      deadline_at_ms: deadlineAtMs,
      initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
      max_attempts: this.#profile.limits.max_attempts,
      max_delay_ms: this.#profile.limits.retry_max_delay_ms,
    };
  }

  #limits(deadlineAtMs: number, correlationId: string) {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
    return {
      connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
      first_byte_timeout_ms: Math.min(this.#profile.limits.first_byte_timeout_ms, remainingMs),
      idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
      total_timeout_ms: remainingMs,
    };
  }

  #deadlineAtMs(correlationId: string): number {
    const value = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(value)) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    return value;
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    retryAfterMs?: number,
    detail?: string,
  ): ProviderOperationError {
    return new ProviderOperationError(this.#failureValue(
      code,
      correlationId,
      phase,
      retryable,
      retryAfterMs,
      detail,
    ));
  }

  #failureValue(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    retryAfterMs?: number,
    detail = "DashScope image operation failed",
  ): ProviderFailure {
    return createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: correlationId,
      detail,
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    });
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version
    ) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === CORE_ADAPTER.id &&
      value.failure.provider_id === CORE_PROVIDER_ID
    ) {
      const cancelled = value.failure.code === "CANCELLED";
      return this.#failure(cancelled ? "CANCELLED" : "TIMEOUT", correlationId, cancelled ? "cancel" : "connect", !cancelled);
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }
}

function expectedProtocol(model: ModelDescriptor, tokenPlan: boolean): {
  readonly parameters: "generic" | "legacy" | "qwen" | "qwen-async" | "wan";
  readonly protocol: DashScopeImageProtocol;
  readonly references: boolean;
  readonly submission: "async-task" | "synchronous";
  readonly supportsCancel: boolean;
} | undefined {
  const modelId = model.model_id;
  if (tokenPlan) {
    const references = model.input_modalities.includes("image");
    if (modelId === "qwen-image-3.0-pro") {
      return { parameters: "qwen", protocol: "token-plan-qwen-image-sync", references, submission: "synchronous", supportsCancel: false };
    }
    if (modelId === "wan2.7-image" || modelId === "wan2.7-image-pro") {
      return { parameters: "wan", protocol: "token-plan-wan-image-sync", references, submission: "synchronous", supportsCancel: false };
    }
    return { parameters: "generic", protocol: "token-plan-image-sync", references, submission: "synchronous", supportsCancel: false };
  }
  if (dashScopeQwenImage(modelId)) {
    return { parameters: "qwen-async", protocol: "dashscope-qwen-image-async", references: true, submission: "async-task", supportsCancel: true };
  }
  switch (modelId) {
    case "wan2.6-t2i":
      return { parameters: "legacy", protocol: "dashscope-image-2.6-sync", references: false, submission: "synchronous", supportsCancel: false };
    case "wan2.7-image":
      return { parameters: "wan", protocol: "dashscope-image-2.7-sync", references: true, submission: "synchronous", supportsCancel: false };
    case "wan2.7-image-pro":
      return { parameters: "wan", protocol: "dashscope-image-2.7-async", references: true, submission: "async-task", supportsCancel: true };
    default:
      return undefined;
  }
}

function snapshotContainsProfile(
  snapshot: ProviderConfigSnapshot,
  profile: SafeProviderProfileV4,
): boolean {
  const matches = snapshot.profiles.filter((candidate) => candidate.profile_id === profile.profile_id);
  return matches.length === 1 && canonicalProviderJson(matches[0]) === canonicalProviderJson(profile);
}

function ratioWithin(width: number, height: number, maximum: number): boolean {
  return width <= height * maximum && height <= width * maximum;
}

function safeCorrelationId(value: unknown): string {
  const candidate = value !== null && typeof value === "object"
    ? (value as { correlation_id?: unknown }).correlation_id
    : undefined;
  return typeof candidate === "string" && /^correlation_[a-z0-9]{26}$/u.test(candidate)
    ? candidate
    : FALLBACK_CORRELATION_ID;
}

function retryAfter(value: string | undefined): number | undefined {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,14})$/u.test(value)) return undefined;
  const result = Number(value) * 1_000;
  return Number.isSafeInteger(result) ? result : undefined;
}

function transportFailureCode(code: ProviderFailureCode): ProviderFailureCode {
  switch (code) {
    case "AUTHENTICATION_FAILED":
    case "CANCELLED":
    case "CONFIG_INVALID":
    case "NETWORK_UNAVAILABLE":
    case "TIMEOUT":
    case "UPSTREAM_REJECTED":
      return code;
    default:
      return "UPSTREAM_UNAVAILABLE";
  }
}

function safeDashScopeImageMaterializationDetail(
  source: string,
  kind?: DirectMediaMaterializationError["kind"],
): string {
  const fallback = "DASHSCOPE_IMAGE_MATERIALIZATION_FAILED";
  try {
    const url = new URL(source);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      (url.port !== "" && url.port !== "443") ||
      hostname.length > 253 ||
      !hostname.includes(".oss-") ||
      !hostname.endsWith(".aliyuncs.com") ||
      !/^[a-z0-9.-]+$/u.test(hostname)
    ) {
      return fallback;
    }
    const hostDetail = `${fallback}:host=${hostname.replaceAll(".", "[.]")}`;
    return kind === undefined ? hostDetail : `${hostDetail}:kind=${kind}`;
  } catch {
    return fallback;
  }
}
