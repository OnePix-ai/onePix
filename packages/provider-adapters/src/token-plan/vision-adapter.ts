import { supportsQwenVisionVideo } from "@onepix/domain";
import { TemporaryVideoUploadError } from "../direct-media/temporary-video-upload-error.js";
import { resolveModelCapability } from "../capabilities/evidence.js";
import {
  ProviderOperationError,
  strictJsonValueSchema,
  visionAnalysisRequestSchema,
  visionAnalysisResultSchema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
  type VisionAnalysisPort,
  type VisionAnalysisRequest,
  type VisionAnalysisResult,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure, temporaryVideoUploadOperationError } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import {
  DirectMediaDataUrlStopError,
  directMediaModelBindingMatchesModel,
  prepareDirectMediaDataUrls,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import { parseAssistantJsonText, parseBoundedProviderJson } from "../llm/response.js";
import type {
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import {
  isReviewedTokenPlanVisionModel,
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_ORIGIN,
  tokenPlanModelBindingForDescriptor,
} from "./catalog.js";
import { usesKimiDefaultTemperature } from "../llm/chat-completion-body.js";
import { assertTokenPlanProfile } from "./chat-request.js";
import { tokenPlanChatCompletionSchema } from "./chat-response.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID =
  "correlation_00000000000000000000000000";
const CHAT_COMPLETIONS_PATH =
  `${TOKEN_PLAN_CHAT_BASE_PATH}/chat/completions` as const;

export interface TokenPlanVisionAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly uploadTemporaryVideo?: TemporaryVideoUpload;
  readonly snapshot_id: ProviderSnapshotId;
}

export class TokenPlanVisionAdapter implements VisionAnalysisPort {
  readonly #dependencies: TokenPlanVisionAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: unknown,
    modelValue: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: TokenPlanVisionAdapterDependencies,
  ) {
    try {
      const profile = assertTokenPlanProfile(profileValue);
      if (
        !profile.models.some((model) =>
          canonicalProviderJson(model) === canonicalProviderJson(modelValue)
        ) ||
        !modelValue.capabilities.includes("vision") ||
        !directMediaModelBindingMatchesModel(
          binding,
          profile.profile_id,
          modelValue,
        ) ||
        binding.protocol.operation !== "token-plan-vision" ||
        binding.protocol.output_policy !== "none" ||
        binding.protocol.protocol !== "openai-chat-multimodal" ||
        binding.protocol.submission !== "synchronous" ||
        binding.protocol.supports_cancel ||
        canonicalProviderJson(binding.protocol.input_roles) !==
          canonicalProviderJson([
            ...(modelValue.input_modalities.includes("image")
              ? ["reference_image"]
              : []),
            ...(modelValue.input_modalities.includes("video")
              ? ["reference_video"]
              : []),
          ]) ||
        Reflect.ownKeys(binding.parameters.parse({})).length !== 0
      ) {
        throw invalidAdapter();
      }
      this.#profile = profile;
      this.#model = modelValue;
      this.#dependencies = dependencies;
    } catch {
      throw invalidAdapter();
    }
  }

  async analyze(
    requestValue: VisionAnalysisRequest,
    signal: AbortSignal,
  ): Promise<VisionAnalysisResult> {
    const correlationId = safeCorrelationId(requestValue);
    let request: VisionAnalysisRequest;
    try {
      request = visionAnalysisRequestSchema.parse(requestValue);
      this.#assertSelection(request);
    } catch {
      throw this.#failure(
        "CAPABILITY_UNAVAILABLE",
        correlationId,
        "configure",
        false,
      );
    }
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:vision`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#attempt(request, signal, deadlineAtMs),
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
    request: VisionAnalysisRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<VisionAnalysisResult> {
    const json = await this.#requestJson(request, signal, deadlineAtMs);
    const response = await this.#request({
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
      headers: { accept: "application/json" },
      json,
      limits: this.#limits(deadlineAtMs, request.correlation_id),
      method: "POST",
      operation: "non-idempotent-submit",
      origin: TOKEN_PLAN_ORIGIN,
      path: CHAT_COMPLETIONS_PATH,
      proxy: null,
      redirectPolicy: "reject",
    }, signal, request.correlation_id);
    this.#throwForStatus(response, request.correlation_id);
    try {
      const parsed = tokenPlanChatCompletionSchema.parse(
        parseBoundedProviderJson(response.body),
      );
      const content = parsed.choices[0]!.message.content;
      return visionAnalysisResultSchema.parse({
        adapter: this.#profile.adapter,
        diagnostics: [],
        response: request.response_format === "json"
          ? strictJsonValueSchema.parse(parseAssistantJsonText(content))
          : content,
        response_format: request.response_format,
        ...(parsed.reported_model_id ? { reported_model_id: parsed.reported_model_id } : {}),
        ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
      });
    } catch {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
      );
    }
  }

  async #requestJson(
    request: VisionAnalysisRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<StrictJsonRecord> {
    const wantsJson = request.response_format === "json";
    const nativeJson = wantsJson &&
      resolveModelCapability(this.#profile, this.#model, "json_object") === "supported";
    const prompt = wantsJson && !nativeJson
      ? `${request.prompt}\nReturn only valid JSON in the requested structure, without surrounding prose.`
      : request.prompt;
    const jsonThinking = wantsJson
      ? tokenPlanModelBindingForDescriptor(this.#model).json_vision_enable_thinking
      : undefined;
    const buildJson = (dataUrls: readonly string[]): StrictJsonRecord => ({
      ...(jsonThinking === undefined ? {} : { enable_thinking: jsonThinking }),
      max_completion_tokens: request.max_output_tokens,
      messages: [{
        content: [
          { text: prompt, type: "text" },
          ...dataUrls.map((url, index) => request.inputs[index]!.kind === "image"
            ? { image_url: { url }, type: "image_url" }
            : { type: "video_url", video_url: { url } }),
        ],
        role: "user",
      }],
      model: request.selection.model_id,
      n: 1,
      ...(nativeJson
        ? { response_format: { type: "json_object" } }
        : {}),
      stream: false,
      ...(usesKimiDefaultTemperature(request.selection.model_id) ? {} : { temperature: request.temperature }),
    });
    try {
      const dataUrls = await prepareDirectMediaDataUrls({
        build_json: buildJson,
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: request.inputs.map((input) => ({
          expected_kind: input.kind,
          resource: input.resource,
        })),
        resources: this.#dependencies.resources,
        ...(supportsQwenVisionVideo(request.selection) && this.#dependencies.uploadTemporaryVideo && { uploadTemporaryVideo: this.#dependencies.uploadTemporaryVideo }),
        signal,
        task_id: request.task_id,
      });
      return buildJson(dataUrls);
    } catch (value) {
      if (value instanceof TemporaryVideoUploadError) throw temporaryVideoUploadOperationError(value, this.#model, request.correlation_id);
      if (value instanceof DirectMediaDataUrlStopError) {
        throw this.#failure(
          value.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
          request.correlation_id,
          value.reason === "cancel" ? "cancel" : "connect",
          value.reason !== "cancel",
        );
      }
      throw this.#failure(
        "CONFIG_INVALID",
        request.correlation_id,
        "configure",
        false,
      );
    }
  }

  async #request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
    correlationId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (this.#isAdapterFailure(value)) throw value;
      if (signal.aborted) {
        throw this.#failure("CANCELLED", correlationId, "cancel", false);
      }
      if (value instanceof ProviderOperationError) {
        const code = transportFailureCode(value.failure.code);
        throw this.#failure(
          code,
          correlationId,
          code === "CANCELLED" ? "cancel" : "connect",
          value.failure.retryable,
        );
      }
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        "connect",
        true,
      );
    }
  }

  #assertSelection(request: VisionAnalysisRequest): void {
    const binding = tokenPlanModelBindingForDescriptor(this.#model);
    if (
      !this.#profile.enabled ||
      this.#profile.credential_ref === undefined ||
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      !binding.capabilities.includes("vision") || this.#model.vision_override === false ||
      request.inputs.some(input => !binding.input_modalities.includes(input.kind)) ||
      // All image chat models can use prompt-based JSON with response validation.
      // Video remains subject to the existing structured output requirements.
      (request.response_format === "json" && request.inputs.some(input => input.kind === "video") &&
        !binding.output_modalities.includes("json") &&
        !isReviewedTokenPlanVisionModel(binding.model_id) &&
        this.#model.vision_override !== true && !this.#model.listed_image_input &&
        resolveModelCapability(this.#profile, this.#model, "vision") !== "supported" &&
        resolveModelCapability(this.#profile, this.#model, "json_object") !== "supported")
    ) throw invalidAdapter();
  }

  #throwForStatus(response: ProviderHttpResponse, correlationId: string): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.#failure(
        "AUTHENTICATION_FAILED",
        correlationId,
        "submit",
        false,
      );
    }
    if (response.status === 403) {
      throw this.#failure("PERMISSION_DENIED", correlationId, "submit", false);
    }
    if (response.status === 429) {
      throw this.#failure("RATE_LIMITED", correlationId, "submit", true);
    }
    if (response.status >= 500 && response.status < 600) {
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        "submit",
        true,
      );
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false);
  }

  #limits(deadlineAtMs: number, correlationId: string) {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
    return {
      connect_timeout_ms: Math.min(
        this.#profile.limits.connect_timeout_ms,
        remainingMs,
      ),
      first_byte_timeout_ms: Math.min(
        this.#profile.limits.first_byte_timeout_ms,
        remainingMs,
      ),
      idle_timeout_ms: Math.min(
        this.#profile.limits.idle_timeout_ms,
        remainingMs,
      ),
      total_timeout_ms: remainingMs,
    };
  }

  #deadlineAtMs(correlationId: string): number {
    const value = this.#dependencies.clock.now() +
      this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(value)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return value;
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: "cancel" | "configure" | "connect" | "decode" | "submit",
    retryable: boolean,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: correlationId,
      detail: code === "OUTPUT_INVALID"
        ? "Provider output was invalid"
        : "Provider operation failed",
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
    }));
  }

  #isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (this.#isAdapterFailure(value)) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === CORE_ADAPTER.id &&
      value.failure.provider_id === CORE_PROVIDER_ID
    ) {
      return this.#failure(
        value.failure.code === "CANCELLED" ? "CANCELLED" : "TIMEOUT",
        correlationId,
        value.failure.code === "CANCELLED" ? "cancel" : "connect",
        value.failure.code !== "CANCELLED",
      );
    }
    return this.#failure(
      "UPSTREAM_UNAVAILABLE",
      correlationId,
      "connect",
      true,
    );
  }
}

function safeCorrelationId(value: unknown): string {
  const candidate = value !== null && typeof value === "object"
    ? (value as { readonly correlation_id?: unknown }).correlation_id
    : undefined;
  return typeof candidate === "string" &&
      /^correlation_[a-z0-9]{26}$/u.test(candidate)
    ? candidate
    : FALLBACK_CORRELATION_ID;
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
        try {
          handle = clock.setTimeout(() => finish(true), delayMs);
        } catch {
          finish(false);
        }
      });
    },
  };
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

function invalidAdapter(): TypeError {
  return new TypeError("Token Plan Vision adapter configuration is invalid");
}
