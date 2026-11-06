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
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";

import {
  agentPlanImageModelIds,
  agentPlanImageDimensions,
  agentPlanImageInputLimit,
  agentPlanImageParameterValidator,
  agentPlanImageRequestSchema,
  parseAgentPlanImageResponse,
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
        if (request.inputs.length > agentPlanImageInputLimit || pixels < min_pixels || pixels > max_pixels ||
            ratio < 1 / max_aspect_ratio || ratio > max_aspect_ratio) throw new TypeError();
      } else assertRequestShape(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }

    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:image`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#attempt(request, parameters, signal, deadlineAtMs),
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
      throw this.#remapFailure(value, request.correlation_id);
    }
  }

  async #attempt(
    request: ImageGenerationRequest,
    parameters: SeedreamImageParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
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
      json = (this.#isAgentPlan() ? agentPlanImageRequestSchema : seedreamImageRequestSchema).parse(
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
    this.#throwForStatus(response, request.correlation_id);

    let base64: string;
    try {
      const value = parseSeedreamProviderJson(response.body);
      base64 = this.#isAgentPlan()
        ? parseAgentPlanImageResponse(value, this.#model.model_id)
        : seedreamImageResponseSchema.parse(value).data[0]!.b64_json;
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

  #throwForStatus(response: ProviderHttpResponse, correlationId: string): void {
    let status: number;
    try { status = response.status; } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false, "Provider output was invalid");
    }
    if (status >= 200 && status < 300) return;
    if (status === 401) throw this.#failure("AUTHENTICATION_FAILED", correlationId, "submit", false);
    if (status === 403) throw this.#failure("PERMISSION_DENIED", correlationId, "submit", false);
    if (status === 429) {
      let retryAfterHeader: string | undefined;
      try { retryAfterHeader = response.headers["retry-after"]; } catch { retryAfterHeader = undefined; }
      throw this.#failure("RATE_LIMITED", correlationId, "submit", true, "Provider operation failed", retryAfter(retryAfterHeader));
    }
    if (status >= 500 && status < 600) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "submit", true);
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false);
  }

  #isAgentPlan(): boolean { return this.#profile.provider_id === "volcengine-agent-plan"; }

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
      (plan ? !(agentPlanImageModelIds as readonly string[]).includes(this.#model.model_id) : this.#model.model_id !== MODEL_ID) ||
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
