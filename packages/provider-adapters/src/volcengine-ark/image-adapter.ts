import { readReportedModelId } from "../core/reported-model.js";
import { createHash } from "node:crypto";
import {
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  modelDescriptorSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ModelDescriptor,
  type ProviderFailure,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";

import {
  agentPlanImageDimensions,
  agentPlanImageInputLimit,
  agentPlanImageParameterValidator,
  agentPlanImageRequestSchema,
  agentPlanManualImageInputLimit,
  agentPlanManualImageRequestSchema,
} from "../ark-agent-plan/image-contracts.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import {
  DirectMediaDataUrlStopError,
  directMediaModelBindingMatchesModel,
  prepareDirectMediaDataUrls,
  verifyDirectMediaMaterializedResult,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type {
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import {
  parseSeedreamProviderJson,
  seedreamImageParameterValidator,
  seedreamImageRequestSchema,
  seedreamImageResponseSchema,
} from "./schemas.js";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const MODEL_ID = "doubao-seedream-5-0-260128";
const MODEL_VERSION = "260128";
const PROTOCOL = "ark-image-v3-sync";
const GENERATION_PATH = "/api/v3/images/generations";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const SUPPORTED_SIZES = new Set(["1920x1080", "1080x1920", "2048x2048"]);
const explicitSubmitRejectionStatuses = new Set([400, 401, 402, 403, 404, 405, 413, 415, 422, 429]);
type ArkImageFailureClass = "invalid_request" | "permission" | "quota" | "content_policy" | "upstream" | "unknown";
export interface ArkImageSubmitRejection {
  readonly schema_version: 1; readonly kind: "ark-image-submit-rejection";
  readonly http_status: number; readonly failure_class: ArkImageFailureClass;
  readonly request_digest: string; readonly task_id: ImageGenerationRequest["task_id"]; readonly profile_id: string;
  readonly provider_id: string; readonly model_id: string; readonly correlation_id: string;
  readonly adapter: ProviderFailure["adapter"]; readonly code: ProviderFailureCode; readonly phase: "submit"; readonly retryable: boolean;
}
const submitRejections = new WeakMap<ProviderOperationError, Readonly<ArkImageSubmitRejection>>();
/** Runtime evidence belongs to the original received refusal and exact request.
 * Serialized details and reconstructed errors cannot settle a provider call. */
export function readArkImageSubmitRejection(error: unknown, request: unknown): Readonly<ArkImageSubmitRejection> | undefined {
  if (!(error instanceof ProviderOperationError)) return;
  const proof = submitRejections.get(error);
  if (!proof) return;
  try {
    const parsed = imageGenerationRequestSchema.parse(request);
    if (createHash("sha256").update(canonicalProviderJson(parsed)).digest("hex") === proof.request_digest) return proof;
  } catch { /* An invalid request cannot provide refusal evidence. */ }
  return;
}
// Exact official Ark codes only; never inspect or retain provider messages.
// https://docs.volcengine.com/docs/ark/error-codes?lang=zh
const contentPolicyCodes = new Set([
  "SensitiveContentDetected", "SensitiveContentDetected.SevereViolation", "SensitiveContentDetected.Violence",
  "InputTextSensitiveContentDetected", "InputImageSensitiveContentDetected", "OutputImageSensitiveContentDetected",
  "InputTextSensitiveContentDetected.PolicyViolation", "InputImageSensitiveContentDetected.PolicyViolation",
  "OutputImageSensitiveContentDetected.PolicyViolation", "InputImageSensitiveContentDetected.PrivacyInformation",
  "OutputImageSensitiveContentDetected.DeepFake", "InputTextRiskDetection", "InputImageRiskDetection", "OutputImageRiskDetection",
]);
const rejectionReasons = Object.freeze({
  "InvalidEndpointOrModel.NotFound": "model_not_found",
  ModelNotOpen: "model_not_open",
  "InvalidEndpointOrModel.ModelIDAccessDisabled": "model_access_disabled",
  UnsupportedModel: "unsupported_model",
  "InvalidEndpoint.ClosedEndpoint": "endpoint_closed",
  "InvalidParameter.UnsupportedParameter": "unsupported_parameter",
  InvalidParameter: "invalid_parameter",
  MissingParameter: "invalid_parameter",
  "InvalidParameter.TaskTypeConstraint": "invalid_parameter",
  "InvalidParameter.TaskTypeMismatch": "invalid_parameter",
  InvalidArgumentError: "invalid_parameter",
  "InvalidArgumentError.UnknownRole": "invalid_parameter",
  "InvalidArgumentError.InvalidImageDetail": "invalid_parameter",
  "InvalidArgumentError.InvalidPixelLimit": "invalid_parameter",
  "InputImageSensitiveContentDetected.PrivacyInformation": "input_image_privacy",
} as const);
function boundedSubmitBody(body: Uint8Array): Record<string, unknown> | undefined {
  if (body.byteLength > 16 * 1024) return;
  try {
    const value = parseSeedreamProviderJson(body);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return; }
}
function submitProviderCode(body: Record<string, unknown> | undefined): unknown {
  const error = body?.error;
  return error !== null && typeof error === "object" && !Array.isArray(error) ? (error as Record<string, unknown>).code : body?.code;
}
function submitFailureClass(status: number, code: unknown): ArkImageFailureClass {
  if (typeof code === "string" && contentPolicyCodes.has(code)) return "content_policy";
  if (code === "ContentSecurityDetectionError") return "upstream";
  if (status === 401 || status === 403) return "permission";
  if (status === 402 || status === 429) return "quota";
  return [400, 404, 405, 413, 415, 422].includes(status) ? "invalid_request" : "unknown";
}
const acceptedTaskStates = new Set(["ACCEPTED", "PENDING", "RUNNING", "QUEUED", "SUBMITTED", "SUCCEEDED", "COMPLETED", "UNKNOWN"]);
function containsAcceptanceEvidence(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsAcceptanceEvidence);
  const record = value as Record<string, unknown>;
  if (["task_id", "task_status", "data", "output", "image", "images", "b64_json", "url"].some(key => Object.hasOwn(record, key)) ||
      record.accepted === true || typeof record.status === "string" && acceptedTaskStates.has(record.status.toUpperCase())) return true;
  return Object.values(record).some(containsAcceptanceEvidence);
}

type SeedreamImageParameters = {
  readonly output_format?: "png" | "jpeg";
  readonly guidance_scale?: number;
  readonly seed?: number;
  readonly watermark: boolean;
};

export interface SeedreamImageAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

export class SeedreamImageAdapter implements ImageGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: SeedreamImageAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: SeedreamImageAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = verifyDirectMediaModelBinding(binding);
      providerSnapshotIdSchema.parse(dependencies.snapshot_id);
      this.#dependencies = Object.freeze({ ...dependencies });
      this.#assertConfiguration();
    } catch {
      throw new TypeError("Seedream Image adapter configuration is invalid");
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

    let parameters: SeedreamImageParameters;
    try {
      parameters = this.#binding.parameters.parse(request.parameters) as SeedreamImageParameters;
      if (this.#isAgentPlan()) {
        const pixels = request.width * request.height;
        const ratio = request.width / request.height;
        const { min_pixels, max_pixels, max_aspect_ratio } = agentPlanImageDimensions;
        const inputLimit = this.#model.catalog_status === "available" ? agentPlanManualImageInputLimit : agentPlanImageInputLimit;
        if (request.inputs.length > inputLimit || pixels < min_pixels || pixels > max_pixels ||
            ratio < 1 / max_aspect_ratio || ratio > max_aspect_ratio) throw new TypeError();
      } else assertRequestShape(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }

    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    let received: { readonly proof: Readonly<ArkImageSubmitRejection>; readonly failure: ProviderFailure } | undefined;
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:image`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#attempt(request, parameters, signal, deadlineAtMs, (proof, failure) => {
            if (!signal.aborted) received = { proof, failure };
          }),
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
      // Core normalizes errors. Bind only its unchanged received refusal, never
      // a deadline, cancellation, network error or later ambiguous outcome.
      if (received && !signal.aborted && canonicalProviderJson(error.failure) === canonicalProviderJson(received.failure)) {
        submitRejections.set(error, received.proof);
      }
      throw error;
    }
  }

  async #attempt(
    request: ImageGenerationRequest,
    parameters: SeedreamImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
    receiveRejection: (proof: Readonly<ArkImageSubmitRejection>, failure: ProviderFailure) => void,
  ): Promise<ImageGenerationResult> {
    let image: readonly string[];
    try {
      image = await prepareDirectMediaDataUrls({
        build_json: (values) => this.#requestBody(request, parameters, values, false),
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: request.inputs.map((input) => ({
          expected_kind: "image" as const,
          resource: input.resource,
        })),
        resources: this.#dependencies.resources,
        signal,
        task_id: request.task_id,
      });
    } catch (value) {
      if (value instanceof DirectMediaDataUrlStopError) {
        throw this.#stopFailure(value.reason, request.correlation_id);
      }
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }

    let json: StrictJsonRecord;
    try {
      json = (this.#isAgentPlan() ? this.#agentPlanRequestSchema() : seedreamImageRequestSchema).parse(
        this.#requestBody(request, parameters, image, true),
      ) as StrictJsonRecord;
    } catch {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);

    const response = await this.#request({
      credential: providerCredential(this.#profile),
      deadline_at_ms: deadlineAtMs,
      headers: { accept: "application/json" },
      json,
      limits: this.#limits(deadlineAtMs, request.correlation_id),
      method: "POST",
      operation: "non-idempotent-submit",
      origin: this.#profile.endpoint.origin,
      path: this.#isAgentPlan() ? "/api/plan/v3/images/generations" : GENERATION_PATH,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    }, signal, deadlineAtMs, request.correlation_id);
    this.#throwForStatus(response, request, receiveRejection);

    let reportedModelId: string | undefined;
    let base64: string;
    try {
      const value = parseSeedreamProviderJson(response.body);
      const parsed = seedreamImageResponseSchema.parse(value);
      reportedModelId = readReportedModelId(parsed.model);
      base64 = parsed.data[0]!.b64_json;
    } catch {
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false, "ARK_IMAGE_OUTPUT_INVALID:response");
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
          (childSignal) => this.#dependencies.materializer.materialize(materializationRequest, childSignal),
          signal,
          deadlineAtMs,
        ),
      );
      if (materialized.kind !== "image") throw new TypeError();
      return imageGenerationResultSchema.parse({
        ...(reportedModelId === undefined ? {} : { reported_model_id: reportedModelId }),
        adapter: this.#profile.adapter,
        artifact: materialized.artifact,
        diagnostics: [],
        height: materialized.height,
        mime_type: materialized.mime_type,
        task_id: request.task_id,
        width: materialized.width,
      });
    } catch (value) {
      if (value instanceof MediaStopError) throw this.#stopFailure(value.reason, request.correlation_id);
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false, "ARK_IMAGE_OUTPUT_INVALID:materialization");
    }
  }

  #requestBody(
    request: ImageGenerationRequest,
    parameters: SeedreamImageParameters,
    image: readonly string[],
    _final: boolean,
  ): StrictJsonRecord {
    if (this.#isAgentPlan()) return {
      ...(image.length === 0 ? {} : { image: [...image] }),
      model: this.#model.model_id,
      output_format: parameters.output_format!,
      prompt: request.prompt,
      response_format: "b64_json",
      size: `${request.width}x${request.height}`,
      watermark: parameters.watermark,
    };
    return {
      ...(parameters.guidance_scale === undefined ? {} : { guidance_scale: parameters.guidance_scale }),
      image: [...image],
      model: MODEL_ID,
      prompt: request.prompt,
      response_format: "b64_json",
      ...(parameters.seed === undefined ? {} : { seed: parameters.seed }),
      sequential_image_generation: "disabled",
      size: `${request.width}x${request.height}`,
      stream: false,
      watermark: parameters.watermark,
    };
  }

  async #request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
    correlationId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#withStop(
        (childSignal) => this.#dependencies.media.request(input, childSignal),
        signal,
        deadlineAtMs,
      );
    } catch (value) {
      if (value instanceof MediaStopError) throw this.#stopFailure(value.reason, correlationId);
      if (value instanceof ProviderOperationError && value.failure.adapter.id === this.#profile.adapter.id) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        throw this.#failure(
          transportFailureCode(value.failure.code),
          correlationId,
          "connect",
          value.failure.retryable,
        );
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
    }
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

  #throwForStatus(response: ProviderHttpResponse, request: ImageGenerationRequest,
    receiveRejection: (proof: Readonly<ArkImageSubmitRejection>, failure: ProviderFailure) => void): void {
    const correlationId = request.correlation_id;
    let status: number;
    try { status = response.status; } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false, "Provider output was invalid");
    }
    if (status >= 200 && status < 300) return;
    let body: Record<string, unknown> | undefined;
    try { body = boundedSubmitBody(response.body); } catch { /* Missing body evidence retains uncertainty. */ }
    const code = submitProviderCode(body);
    const failureClass = submitFailureClass(status, code);
    // A display-only allowlisted diagnosis never becomes settlement authority.
    const reason = typeof code === "string" && Object.hasOwn(rejectionReasons, code)
      ? rejectionReasons[code as keyof typeof rejectionReasons] : "unknown";
    const detail = explicitSubmitRejectionStatuses.has(status)
      ? `ARK_IMAGE_SUBMIT_REJECTION:${status}:${failureClass}:${reason}` : "Provider operation failed";
    let error: ProviderOperationError;
    if (status === 401) error = this.#failure("AUTHENTICATION_FAILED", correlationId, "submit", false, detail);
    else if (status === 403) error = this.#failure("PERMISSION_DENIED", correlationId, "submit", false, detail);
    else if (status === 429) {
      let retryAfterHeader: string | undefined;
      try { retryAfterHeader = response.headers["retry-after"]; } catch { retryAfterHeader = undefined; }
      error = this.#failure("RATE_LIMITED", correlationId, "submit", true, detail, retryAfter(retryAfterHeader));
    } else if (status >= 500 && status < 600) {
      error = this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "submit", true);
    } else error = this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false, detail);
    if (explicitSubmitRejectionStatuses.has(status) && body && !containsAcceptanceEvidence(body)) {
      receiveRejection(Object.freeze({schema_version: 1, kind: "ark-image-submit-rejection", http_status: status,
        failure_class: failureClass, request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
        task_id: request.task_id, profile_id: this.#profile.profile_id, provider_id: this.#profile.provider_id, model_id: this.#model.model_id,
        correlation_id: request.correlation_id, adapter: Object.freeze({...error.failure.adapter}), code: error.failure.code,
        phase: "submit", retryable: error.failure.retryable}), error.failure);
    }
    throw error;
  }

  #isAgentPlan(): boolean { return this.#profile.provider_id === "volcengine-agent-plan"; }

  #agentPlanRequestSchema() {
    return this.#model.catalog_status === "available" ? agentPlanManualImageRequestSchema : agentPlanImageRequestSchema;
  }

  #assertConfiguration(): void {
    const plan = this.#isAgentPlan();
    const adapter = plan ? { id: "volcengine-agent-plan", version: "1.0.0" } : ADAPTER;
    if (plan && (this.#profile.endpoint.kind !== "https" ||
      this.#profile.endpoint.origin !== "https://ark.cn-beijing.volces.com" ||
      this.#profile.config.base_path !== "/api/plan/v3" ||
      this.#profile.template_id !== "volcengine-agent-plan")) throw new TypeError();
    if (
      this.#profile.adapter.id !== adapter.id ||
      this.#profile.adapter.version !== adapter.version ||
      this.#profile.provider_id !== (plan ? "volcengine-agent-plan" : "volcengine-ark") ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== adapter.id ||
      this.#model.adapter.version !== adapter.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      (plan ? !this.#agentPlanRequestSchema().shape.model.safeParse(this.#model.model_id).success : this.#model.model_id !== MODEL_ID) ||
      this.#model.version !== (plan ? "2026-10-27" : MODEL_VERSION) ||
      canonicalProviderJson(this.#model.capabilities) !== canonicalProviderJson(["image"]) ||
      canonicalProviderJson(this.#model.input_modalities) !== canonicalProviderJson(["text", "image"]) ||
      canonicalProviderJson(this.#model.output_modalities) !== canonicalProviderJson(["image"]) ||
      !this.#model.verified ||
      canonicalProviderJson(this.#model.parameter_schema) !== canonicalProviderJson((plan ? agentPlanImageParameterValidator : seedreamImageParameterValidator).parameter_schema) ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "image" ||
      this.#binding.protocol.operation !== "ark-image" ||
      this.#binding.protocol.output_policy !== "base64-only" ||
      this.#binding.protocol.protocol !== (plan ? "ark-agent-plan-image-v3-sync" : PROTOCOL) ||
      this.#binding.protocol.version !== "1.0.0" ||
      this.#binding.protocol.submission !== "synchronous" ||
      this.#binding.protocol.supports_cancel ||
      canonicalProviderJson(this.#binding.protocol.input_roles) !== canonicalProviderJson(["reference_image"]) ||
      !this.#profile.models.some((model) => canonicalProviderJson(model) === canonicalProviderJson(this.#model)) ||
      this.#dependencies.clock === null || typeof this.#dependencies.clock !== "object" ||
      typeof this.#dependencies.clock.now !== "function" ||
      !(this.#dependencies.concurrency instanceof ProviderConcurrencyRegistry) ||
      this.#dependencies.media === null || typeof this.#dependencies.media !== "object" ||
      this.#dependencies.resources === null || typeof this.#dependencies.resources !== "object" ||
      this.#dependencies.materializer === null || typeof this.#dependencies.materializer !== "object"
    ) throw new TypeError();
  }

  #assertSelection(request: ImageGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id
    ) throw new TypeError();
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

  #stopFailure(reason: "cancel" | "timeout", correlationId: string): ProviderOperationError {
    return this.#failure(
      reason === "cancel" ? "CANCELLED" : "TIMEOUT",
      correlationId,
      reason === "cancel" ? "cancel" : "connect",
      reason !== "cancel",
    );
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
      adapter: this.#profile.adapter,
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
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version
    ) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === CORE_ADAPTER.id &&
      value.failure.adapter.version === CORE_ADAPTER.version &&
      value.failure.provider_id === CORE_PROVIDER_ID
    ) {
      if (value.failure.code === "CANCELLED") return this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value.failure.code === "CONFIG_INVALID") return this.#failure("CONFIG_INVALID", correlationId, "configure", false);
      if (value.failure.code === "TIMEOUT") return this.#failure("TIMEOUT", correlationId, "connect", true);
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }
}

function assertRequestShape(request: ImageGenerationRequest): void {
  if (request.inputs.length > 6 || !SUPPORTED_SIZES.has(`${request.width}x${request.height}`)) {
    throw new TypeError();
  }
}

function providerCredential(profile: SafeProviderProfileV4) {
  return {
    credential_ref: profile.credential_ref!,
    placements: [{ kind: "bearer" as const }],
    purpose: {
      authorization: "bearer" as const,
      kind: "provider-http" as const,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
  };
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

class MediaStopError extends Error {
  readonly reason: "cancel" | "timeout";
  constructor(reason: "cancel" | "timeout") { super("Direct media operation stopped"); this.reason = reason; }
}

function createMediaStopScope(parentSignal: AbortSignal, deadlineAtMs: number, clock: ProviderSemaphoreClock) {
  const controller = new AbortController();
  let rejectStop!: (reason: MediaStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let stopError: MediaStopError | undefined;
  let timer: unknown;
  const finish = (reason: "cancel" | "timeout") => {
    if (stopError !== undefined) return;
    stopError = new MediaStopError(reason);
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
    cleanup() {
      parentSignal.removeEventListener("abort", abort);
      if (timer !== undefined) clock.clearTimeout(timer);
    },
    signal: controller.signal,
    stop,
    stopError: () => stopError,
  };
}

function raceWithMediaStop<T>(scope: ReturnType<typeof createMediaStopScope>, operation: () => T | Promise<T>): Promise<T> {
  return Promise.race([
    scope.stop,
    Promise.resolve().then(() => {
      const error = scope.stopError();
      if (error !== undefined) throw error;
      return operation();
    }),
  ]);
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
          if (ok) resolve(); else reject(new Error());
        };
        const abort = () => finish(false);
        signal.addEventListener("abort", abort, { once: true });
        handle = clock.setTimeout(() => finish(true), delayMs);
      });
    },
  };
}

function retryAfter(value: string | undefined): number | undefined {
  if (value === undefined || !/^[0-9]+$/u.test(value)) return undefined;
  const seconds = Number(value);
  const milliseconds = seconds * 1_000;
  return Number.isSafeInteger(milliseconds) && milliseconds > 0 ? milliseconds : undefined;
}

function transportFailureCode(code: ProviderFailureCode): ProviderFailureCode {
  switch (code) {
    case "AUTHENTICATION_FAILED":
    case "CANCELLED":
    case "CONFIG_INVALID":
    case "PERMISSION_DENIED":
    case "RATE_LIMITED":
    case "TIMEOUT":
    case "UPSTREAM_REJECTED":
      return code;
    default:
      return "UPSTREAM_UNAVAILABLE";
  }
}
