import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import {
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  modelDescriptorSchema,
  ProviderOperationError,
  providerLocalConfigurationIssueSchema,
  providerSnapshotIdSchema,
  safeProviderProfileV4Schema,
  selectImageGenerationSize,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { readReportedModelId } from "../core/reported-model.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import {
  directMediaModelBindingMatchesModel,
  verifyDirectMediaMaterializedResult,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
  type DirectMediaResolvedResource,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  MAX_PROVIDER_MEDIA_IMAGE_BYTES,
  MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES,
  readProviderMediaLocalRejection,
  type ProviderMediaHttpMultipartFile,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import { OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION, openAiImageConfigurationFor } from "./configuration.js";
import { buildOpenAiImageModelsRequest, OPENAI_IMAGE_EDIT_PATH, openAiImageCredential } from "./request.js";
import {
  openAiImageModelResponseSchema,
  openAiImageParameterValidator,
  openAiImageResponseSchema,
  parseOpenAiImageProviderJson,
} from "./schemas.js";

const ADAPTER = Object.freeze({ id: "openai-image", version: "1.0.0" } as const);
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const PROTOCOL = "openai-image-v1-sync";
const GENERATION_PATH = "/v1/images/generations";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

type OpenAiImageLocalRejectionReason = ReturnType<typeof providerLocalConfigurationIssueSchema.parse> | "openai-image-request-configuration";
type OpenAiImageLocalRejection = Readonly<{
  schema_version: 1;
  kind: "native-provider-preflight-rejection";
  disposition: "local-unsent";
  capability: "image";
  adapter: typeof ADAPTER;
  provider_id: "openai-image";
  task_id: ImageGenerationRequest["task_id"];
  correlation_id: string;
  profile_id: string;
  model_id: string;
  request_digest: string;
  code: "CONFIG_INVALID";
  phase: "configure";
  retryable: false;
  reason: OpenAiImageLocalRejectionReason;
}>;
const localRejections = new WeakMap<ProviderOperationError, { proof: OpenAiImageLocalRejection; failure: string }>();

function imageRequestDigest(request: ImageGenerationRequest): string {
  return createHash("sha256").update(canonicalCreationValue(request)).digest("hex");
}

/** Only the exact adapter error and typed request can expose an unsent proof. */
export function readOpenAiImageLocalRejection(error: unknown, request: unknown): OpenAiImageLocalRejection | undefined {
  if (!(error instanceof ProviderOperationError)) return undefined;
  const rejection = localRejections.get(error);
  if (!rejection) return undefined;
  try {
    const parsed = imageGenerationRequestSchema.safeParse(request);
    if (parsed.success && rejection.proof.request_digest === imageRequestDigest(parsed.data) &&
        rejection.failure === canonicalProviderJson(error.failure)) return rejection.proof;
  } catch { /* Invalid request data cannot authenticate the refusal. */ }
  return undefined;
}

type OpenAiImageParameters = {
  readonly background?: "auto" | "opaque";
  readonly moderation?: "auto" | "low";
  readonly output_compression?: number;
  readonly output_format?: "jpeg" | "png" | "webp";
  readonly quality?: "auto" | "high" | "low" | "medium";
};

export interface OpenAiImageAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface OpenAiImageProbeDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly control: Pick<ProviderHttpTransport, "request">;
}

export class OpenAiImageAdapter implements ImageGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: OpenAiImageAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: OpenAiImageAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = verifyDirectMediaModelBinding(binding);
      providerSnapshotIdSchema.parse(dependencies.snapshot_id);
      this.#dependencies = Object.freeze({
        clock: dependencies.clock,
        concurrency: dependencies.concurrency,
        materializer: dependencies.materializer,
        media: dependencies.media,
        resources: dependencies.resources,
        snapshot_id: dependencies.snapshot_id,
      });
      this.#assertConfiguration();
    } catch {
      throw new TypeError("OpenAI Image adapter configuration is invalid");
    }
  }

  async generate(untrusted: ImageGenerationRequest, signal: AbortSignal): Promise<ImageGenerationResult> {
    if (signal.aborted) throw this.#failure("CANCELLED", FALLBACK_CORRELATION_ID, "cancel", false);
    const correlationId = safeCorrelationId(untrusted);
    let request: ImageGenerationRequest;
    try {
      request = imageGenerationRequestSchema.parse(untrusted);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    try {
      this.#assertSelection(request);
    } catch {
      throw this.#failure("CAPABILITY_UNAVAILABLE", request.correlation_id, "configure", false);
    }

    let parameters: OpenAiImageParameters;
    try {
      parameters = this.#parameters(request);
      const constraints = openAiImageConfigurationFor(this.#model.model_id);
      const size = { width: request.width, height: request.height };
      selectImageGenerationSize(size, constraints, size);
      if (request.dimension_constraints !== undefined) {
        const supplied = request.dimension_constraints;
        const normalized = constraints.dimensions.kind === "range" && supplied.id === `openai-image.${this.#model.model_id}`
          ? { ...supplied, id: constraints.id }
          : supplied;
        if (canonicalProviderJson(normalized) !== canonicalProviderJson(constraints)) throw new TypeError();
      }
      assertParameterCombination(parameters);
    } catch {
      throw this.#localRejection(request, "openai-image-request-configuration");
    }

    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    let localRejection: ReturnType<typeof localRejections.get>;
    try {
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: async () => {
            try {
              return await this.#attempt(request, parameters, signal, deadlineAtMs);
            } catch (error) {
              if (error instanceof ProviderOperationError) localRejection = localRejections.get(error);
              throw error;
            }
          },
          policy: {
            deadline_at_ms: deadlineAtMs,
            initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
            max_attempts: this.#profile.limits.max_attempts,
            max_delay_ms: this.#profile.limits.retry_max_delay_ms,
          },
          semantics: "non-idempotent-submit",
          signal,
          sleeper: createAbortableSleeper(this.#dependencies.clock),
        }),
      );
    } catch (value) {
      const error = this.#remapFailure(value, request.correlation_id);
      // Core normalization copies errors. A timeout or cancellation replaces the failure.
      if (localRejection?.failure === canonicalProviderJson(error.failure)) localRejections.set(error, localRejection);
      throw error;
    }
  }

  async #attempt(
    request: ImageGenerationRequest,
    parameters: OpenAiImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ImageGenerationResult> {
    this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
    const transportRequest = request.inputs.length === 0
      ? this.#generationRequest(request, parameters, deadlineAtMs)
      : await this.#editRequest(request, parameters, signal, deadlineAtMs);
    this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
    const response = await this.#request(transportRequest, signal, deadlineAtMs, request);
    this.#throwForStatus(response, request.correlation_id);

    let reportedModelId: string | undefined;
    let base64: string;
    try {
      const parsed = openAiImageResponseSchema.parse(
        parseOpenAiImageProviderJson(response.body),
      );
      reportedModelId = readReportedModelId(parsed.model);
      base64 = parsed.data[0]!.b64_json;
    } catch {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        "Provider output was invalid",
      );
    }

    try {
      const materializationRequest = {
        expected_kind: "image" as const,
        source: { data: base64, kind: "base64" as const },
        task_id: request.task_id,
      };
      const materialized = verifyDirectMediaMaterializedResult(
        materializationRequest,
        await this.#withStop(
          (childSignal) => this.#dependencies.materializer.materialize(
            materializationRequest,
            childSignal,
          ),
          signal,
          deadlineAtMs,
        ),
      );
      if (materialized.kind !== "image") throw new TypeError();
      return imageGenerationResultSchema.parse({
        ...(reportedModelId === undefined ? {} : { reported_model_id: reportedModelId }),
        adapter: ADAPTER,
        artifact: materialized.artifact,
        diagnostics: [],
        height: materialized.height,
        mime_type: materialized.mime_type,
        task_id: request.task_id,
        width: materialized.width,
      });
    } catch (value) {
      if (value instanceof MediaStopError) throw this.#stopFailure(value, request.correlation_id);
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        "Provider output was invalid",
      );
    }
  }

  #generationRequest(
    request: ImageGenerationRequest,
    parameters: OpenAiImageParameters,
    deadlineAtMs: number,
  ): ProviderMediaHttpRequest {
    const json: Record<string, string | number> = {
      model: this.#model.model_id,
      n: 1,
      prompt: request.prompt,
      size: `${request.width}x${request.height}`,
    };
    assignParameters(json, parameters);
    return this.#baseRequest(
      GENERATION_PATH,
      deadlineAtMs,
      request.correlation_id,
      json as StrictJsonRecord,
    );
  }

  async #editRequest(
    request: ImageGenerationRequest,
    parameters: OpenAiImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ProviderMediaHttpRequest> {
    const files: ProviderMediaHttpMultipartFile[] = [];
    let totalBytes = 0;
    for (const input of request.inputs) {
      this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
      let resolved: DirectMediaResolvedResource;
      try {
        resolved = await this.#withStop(
          (childSignal) => this.#dependencies.resources.resolve({
            expected_kind: "image",
            resource: input.resource,
            task_id: request.task_id,
          }, childSignal),
          signal,
          deadlineAtMs,
        );
      } catch (value) {
        if (value instanceof MediaStopError) throw this.#stopFailure(value, request.correlation_id);
        throw this.#localRejection(request, "openai-image-request-configuration");
      }
      if (!matchesImageResource(resolved)) {
        throw this.#localRejection(request, "openai-image-request-configuration");
      }
      totalBytes += resolved.size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES) {
        throw this.#localRejection(request, "openai-image-request-configuration");
      }
      files.push(Object.freeze({ field: "image[]", grant: resolved.grant }));
    }
    const fields: Record<string, string> = {
      model: this.#model.model_id,
      n: "1",
      prompt: request.prompt,
      size: `${request.width}x${request.height}`,
    };
    assignMultipartParameters(fields, parameters);
    return this.#baseRequest(OPENAI_IMAGE_EDIT_PATH, deadlineAtMs, request.correlation_id, undefined, {
      fields: Object.freeze(fields),
      files: Object.freeze(files),
    });
  }

  #baseRequest(
    path: string,
    deadlineAtMs: number,
    correlationId: string,
    json?: StrictJsonRecord,
    multipart?: ProviderMediaHttpRequest["multipart"],
  ): ProviderMediaHttpRequest {
    return {
      credential: openAiImageCredential(this.#profile),
      deadline_at_ms: deadlineAtMs,
      headers: { accept: "application/json" },
      ...(json === undefined ? {} : { json }),
      limits: this.#limits(deadlineAtMs, correlationId),
      method: "POST",
      ...(multipart === undefined ? {} : { multipart }),
      operation: "non-idempotent-submit",
      origin: this.#profile.endpoint.origin,
      path,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    };
  }

  async #request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
    request: ImageGenerationRequest,
  ): Promise<ProviderHttpResponse> {
    const correlationId = request.correlation_id;
    try {
      return await this.#withStop(
        (childSignal) => this.#dependencies.media.request(input, childSignal),
        signal,
        deadlineAtMs,
      );
    } catch (value) {
      if (value instanceof MediaStopError) throw this.#stopFailure(value, correlationId);
      if (value instanceof ProviderOperationError && value.failure.adapter.id === ADAPTER.id) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        const confirmedLocalIssue = readProviderMediaLocalRejection(value, input);
        if (confirmedLocalIssue) {
          throw this.#localRejection(request,
            confirmedLocalIssue === "request-configuration" ? "openai-image-request-configuration" : confirmedLocalIssue);
        }
        const failure = value.failure;
        const localIssue = failure.code === "CONFIG_INVALID" && failure.phase === "configure" &&
          failure.adapter.id === CORE_ADAPTER.id && failure.adapter.version === CORE_ADAPTER.version &&
          failure.provider_id === CORE_PROVIDER_ID
          ? providerLocalConfigurationIssueSchema.safeParse(failure.detail).data
          : undefined;
        throw this.#failure(
          transportFailureCode(failure.code),
          correlationId,
          localIssue === undefined ? "connect" : "configure",
          failure.retryable,
          localIssue,
        );
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
    }
  }

  #localRejection(request: ImageGenerationRequest, reason: OpenAiImageLocalRejectionReason): ProviderOperationError {
    const error = this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false,
      reason === "openai-image-request-configuration" ? undefined : reason);
    localRejections.set(error, {
      proof: Object.freeze({
        schema_version: 1, kind: "native-provider-preflight-rejection", disposition: "local-unsent", capability: "image",
        adapter: ADAPTER, provider_id: "openai-image", phase: "configure", code: "CONFIG_INVALID", retryable: false,
        task_id: request.task_id, correlation_id: request.correlation_id, profile_id: request.selection.profile_id,
        model_id: request.selection.model_id, request_digest: imageRequestDigest(request), reason,
      }),
      failure: canonicalProviderJson(error.failure),
    });
    return error;
  }

  async #withStop<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<T> {
    const scope = createMediaStopScope(signal, deadlineAtMs, this.#dependencies.clock);
    try {
      return await raceWithMediaStop(scope, () => operation(scope.signal));
    } finally {
      scope.cleanup();
    }
  }

  #throwForStatus(response: ProviderHttpResponse, correlationId: string): void {
    let status: number;
    try {
      status = response.status;
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false, "Provider output was invalid");
    }
    if (status >= 200 && status < 300) return;
    if (status === 401) throw this.#failure("AUTHENTICATION_FAILED", correlationId, "submit", false);
    if (status === 403) throw this.#failure("PERMISSION_DENIED", correlationId, "submit", false);
    if (status === 429) {
      let value: string | undefined;
      try { value = response.headers["retry-after"]; } catch { value = undefined; }
      throw this.#failure(
        "RATE_LIMITED",
        correlationId,
        "submit",
        true,
        "Provider operation failed",
        retryAfter(value),
      );
    }
    if (status >= 500 && status < 600) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "submit", true);
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false);
  }

  #assertConfiguration(): void {
    if (
      this.#profile.adapter.id !== ADAPTER.id ||
      this.#profile.adapter.version !== ADAPTER.version ||
      this.#profile.provider_id !== "openai-image" ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== ADAPTER.id ||
      this.#model.adapter.version !== ADAPTER.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.version !== OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION ||
      this.#model.capabilities.length !== 1 ||
      this.#model.capabilities[0] !== "image" ||
      this.#model.input_modalities.length !== 2 ||
      this.#model.input_modalities[0] !== "text" ||
      this.#model.input_modalities[1] !== "image" ||
      this.#model.output_modalities.length !== 1 ||
      this.#model.output_modalities[0] !== "image" ||
      !this.#model.verified ||
      canonicalProviderJson(this.#model.parameter_schema) !==
        canonicalProviderJson(openAiImageParameterValidator.parameter_schema) ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "image" ||
      this.#binding.protocol.operation !== "openai-image" ||
      this.#binding.protocol.output_policy !== "base64-only" ||
      this.#binding.protocol.submission !== "synchronous" ||
      this.#binding.protocol.supports_cancel ||
      this.#binding.protocol.protocol !== PROTOCOL ||
      this.#binding.protocol.version !== "1.0.0" ||
      this.#binding.protocol.input_roles.length !== 1 ||
      this.#binding.protocol.input_roles[0] !== "reference_image" ||
      !this.#profile.models.some((model) =>
        canonicalProviderJson(model) === canonicalProviderJson(this.#model)
      ) ||
      this.#dependencies.clock === null ||
      typeof this.#dependencies.clock !== "object" ||
      typeof this.#dependencies.clock.now !== "function" ||
      !(this.#dependencies.concurrency instanceof ProviderConcurrencyRegistry) ||
      this.#dependencies.media === null ||
      typeof this.#dependencies.media !== "object" ||
      this.#dependencies.resources === null ||
      typeof this.#dependencies.resources !== "object" ||
      this.#dependencies.materializer === null ||
      typeof this.#dependencies.materializer !== "object"
    ) throw new TypeError();
  }

  #assertSelection(request: ImageGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id
    ) throw new TypeError();
  }

  #parameters(request: ImageGenerationRequest): OpenAiImageParameters {
    return this.#binding.parameters.parse(request.parameters) as OpenAiImageParameters;
  }

  #stopFailure(error: MediaStopError, correlationId: string): ProviderOperationError {
    return this.#failure(
      error.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
      correlationId,
      error.reason === "cancel" ? "cancel" : "connect",
      error.reason !== "cancel",
    );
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
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return deadlineAtMs;
  }

  #throwIfStopped(signal: AbortSignal, deadlineAtMs: number, correlationId: string): void {
    if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
    if (this.#dependencies.clock.now() >= deadlineAtMs) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: "cancel" | "configure" | "connect" | "decode" | "submit",
    retryable: boolean,
    detail = "Provider operation failed",
    retryAfterMs?: number,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER,
      code,
      correlation_id: correlationId,
      detail,
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    }));
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === ADAPTER.id &&
      value.failure.adapter.version === ADAPTER.version
    ) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === CORE_ADAPTER.id &&
      value.failure.adapter.version === CORE_ADAPTER.version &&
      value.failure.provider_id === CORE_PROVIDER_ID
    ) {
      switch (value.failure.code) {
        case "CANCELLED":
          return this.#failure("CANCELLED", correlationId, "cancel", false);
        case "CONFIG_INVALID":
          return this.#failure("CONFIG_INVALID", correlationId, "configure", false);
        case "TIMEOUT":
          return this.#failure("TIMEOUT", correlationId, "connect", true);
        default:
          break;
      }
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:image` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:image`;
  }
}

export async function probeOpenAiImageModel(
  profile: SafeProviderProfileV4,
  modelId: string,
  dependencies: OpenAiImageProbeDependencies,
  signal: AbortSignal,
): Promise<void> {
  const correlationId = FALLBACK_CORRELATION_ID;
  const parsedId = openAiImageModelResponseSchema.shape.id.safeParse(modelId);
  const configuredId = parsedId.success && profile.models.some((model) => model.model_id === parsedId.data)
    ? parsedId.data
    : undefined;
  const failure = (
    code: ProviderFailureCode,
    phase: "cancel" | "connect" | "decode",
    retryable: boolean,
  ) => new ProviderOperationError(createProviderFailure({
    adapter: ADAPTER,
    code,
    correlation_id: correlationId,
    detail: code === "OUTPUT_INVALID" ? "Provider output was invalid" : "Provider operation failed",
    ...(configuredId === undefined ? {} : { model_id: configuredId }),
    phase,
    provider_id: profile.provider_id,
    retryable,
  }));
  if (signal.aborted) throw failure("CANCELLED", "cancel", false);
  if (configuredId === undefined) throw failure("CONFIG_INVALID", "connect", false);
  const deadlineAtMs = dependencies.clock.now() + profile.limits.total_timeout_ms;
  if (!Number.isSafeInteger(deadlineAtMs)) throw failure("CONFIG_INVALID", "connect", false);
  const remainingMs = deadlineAtMs - dependencies.clock.now();
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) throw failure("TIMEOUT", "connect", true);
  const scope = createMediaStopScope(signal, deadlineAtMs, dependencies.clock);
  let response: ProviderHttpResponse;
  try {
    response = await raceWithMediaStop(scope, () => dependencies.control.request(
      buildOpenAiImageModelsRequest(profile, remainingMs, configuredId),
      scope.signal,
    ));
  } catch (value) {
    if (value instanceof MediaStopError) {
      throw failure(
        value.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
        value.reason === "cancel" ? "cancel" : "connect",
        value.reason !== "cancel",
      );
    }
    if (signal.aborted) throw failure("CANCELLED", "cancel", false);
    if (value instanceof ProviderOperationError) {
      throw failure(transportFailureCode(value.failure.code), "connect", value.failure.retryable);
    }
    throw failure("UPSTREAM_UNAVAILABLE", "connect", true);
  } finally {
    scope.cleanup();
  }
  let status: number;
  try { status = response.status; } catch { throw failure("OUTPUT_INVALID", "decode", false); }
  if (status === 401) throw failure("AUTHENTICATION_FAILED", "connect", false);
  if (status === 403) throw failure("PERMISSION_DENIED", "connect", false);
  if (status === 429) throw failure("RATE_LIMITED", "connect", true);
  if (status < 200 || status >= 300) {
    throw failure(status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED", "connect", status >= 500);
  }
  try {
    const parsed = openAiImageModelResponseSchema.parse(parseOpenAiImageProviderJson(response.body));
    if (parsed.id !== configuredId) throw new TypeError();
  } catch {
    throw failure("OUTPUT_INVALID", "decode", false);
  }
}

class MediaStopError extends Error {
  readonly reason: "cancel" | "timeout";

  constructor(reason: "cancel" | "timeout") {
    super("Direct media operation stopped");
    this.reason = reason;
  }
}

function createMediaStopScope(
  parentSignal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
): {
  cleanup(): void;
  readonly signal: AbortSignal;
  readonly stop: Promise<never>;
  stopError(): MediaStopError | undefined;
} {
  const controller = new AbortController();
  let rejectStop!: (reason: MediaStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let reason: "cancel" | "timeout" | undefined;
  let stopError: MediaStopError | undefined;
  let timer: unknown;
  const finish = (next: "cancel" | "timeout") => {
    if (reason !== undefined) return;
    reason = next;
    stopError = new MediaStopError(next);
    rejectStop(stopError);
    controller.abort();
  };
  const abort = () => finish("cancel");
  parentSignal.addEventListener("abort", abort, { once: true });
  const remainingMs = deadlineAtMs - clock.now();
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) finish("timeout");
  else {
    try { timer = clock.setTimeout(() => finish("timeout"), remainingMs); }
    catch { finish("timeout"); }
  }
  if (parentSignal.aborted) abort();
  return {
    signal: controller.signal,
    stop,
    stopError: () => stopError,
    cleanup() {
      parentSignal.removeEventListener("abort", abort);
      if (timer !== undefined) clock.clearTimeout(timer);
    },
  };
}

function raceWithMediaStop<T>(
  scope: ReturnType<typeof createMediaStopScope>,
  operation: () => T | Promise<T>,
): Promise<T> {
  return Promise.race([
    scope.stop,
    Promise.resolve().then(() => {
      const stopError = scope.stopError();
      if (stopError !== undefined) throw stopError;
      return operation();
    }),
  ]);
}

function assertParameterCombination(parameters: OpenAiImageParameters): void {
  if (
    parameters.output_compression !== undefined &&
    parameters.output_format !== "jpeg" &&
    parameters.output_format !== "webp"
  ) throw new TypeError();
}

function assignParameters(
  target: Record<string, string | number>,
  parameters: OpenAiImageParameters,
): void {
  if (parameters.background !== undefined) target.background = parameters.background;
  if (parameters.moderation !== undefined) target.moderation = parameters.moderation;
  if (parameters.output_compression !== undefined) target.output_compression = parameters.output_compression;
  if (parameters.output_format !== undefined) target.output_format = parameters.output_format;
  if (parameters.quality !== undefined) target.quality = parameters.quality;
}

function assignMultipartParameters(
  target: Record<string, string>,
  parameters: OpenAiImageParameters,
): void {
  if (parameters.background !== undefined) target.background = parameters.background;
  if (parameters.moderation !== undefined) target.moderation = parameters.moderation;
  if (parameters.output_compression !== undefined) target.output_compression = String(parameters.output_compression);
  if (parameters.output_format !== undefined) target.output_format = parameters.output_format;
  if (parameters.quality !== undefined) target.quality = parameters.quality;
}

function matchesImageResource(resource: DirectMediaResolvedResource): boolean {
  const grant = resource.grant;
  return (
    Number.isSafeInteger(resource.size) &&
    resource.size > 0 &&
    resource.size <= MAX_PROVIDER_MEDIA_IMAGE_BYTES &&
    resource.size === grant.byte_length &&
    resource.content_type === grant.content_type &&
    resource.filename === grant.filename &&
    IMAGE_MIME_TYPES.has(resource.content_type)
  );
}

function safeCorrelationId(value: unknown): string {
  if (value === null || typeof value !== "object") return FALLBACK_CORRELATION_ID;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, "correlation_id");
    const candidate = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
    return typeof candidate === "string" && /^correlation_[a-z0-9]{26}$/u.test(candidate)
      ? candidate
      : FALLBACK_CORRELATION_ID;
  } catch {
    return FALLBACK_CORRELATION_ID;
  }
}

function createAbortableSleeper(clock: ProviderSemaphoreClock) {
  return {
    sleep(delayMs: number, signal: AbortSignal): Promise<void> {
      if (signal.aborted) return Promise.reject(new Error());
      return new Promise((resolve, reject) => {
        let handle: unknown;
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", abort);
          if (handle !== undefined) clock.clearTimeout(handle);
          ok ? resolve() : reject(new Error());
        };
        const abort = () => finish(false);
        signal.addEventListener("abort", abort, { once: true });
        try { handle = clock.setTimeout(() => finish(true), delayMs); }
        catch { finish(false); }
      });
    },
  };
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
    case "PERMISSION_DENIED":
    case "RATE_LIMITED":
    case "TIMEOUT":
    case "UPSTREAM_REJECTED":
      return code;
    default:
      return "UPSTREAM_UNAVAILABLE";
  }
}
