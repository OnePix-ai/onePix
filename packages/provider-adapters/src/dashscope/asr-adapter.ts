import {
  audioTranscriptionRequestSchema,
  bailianTranscriptionInput,
  isProviderModelAvailableForScope,
  safeProviderProfileV4Schema,
  ProviderOperationError,
  type AudioTranscriptionPort,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import {
  DirectMediaDataUrlStopError,
  prepareDirectMediaDataUrls,
  type DirectMediaResourceResolver,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type {
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import { buildDashScopeAsrRequest, parseDashScopeAsrResponse } from "./asr-codec.js";
import { dashScopeAsrModels } from "./catalog.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID =
  "correlation_00000000000000000000000000";
const ASR_PATH = "/api/v1/services/aigc/multimodal-generation/generation";

interface AsrCodec {
  readonly build: typeof buildDashScopeAsrRequest;
  readonly parse: typeof parseDashScopeAsrResponse;
  readonly maxDecodedBytes: number;
  readonly validateContext?: (request: AudioTranscriptionRequest) => void;
}

export interface DashScopeAsrAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

/** Shared synchronous multimodal transport. Each provider pins its own authority and codec. */
export abstract class MultimodalAsrAdapter implements AudioTranscriptionPort {
  readonly #dependencies: DashScopeAsrAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #codec: AsrCodec;

  protected constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    dependencies: DashScopeAsrAdapterDependencies,
    codec: AsrCodec,
  ) {
    this.#profile = profile;
    this.#model = model;
    this.#dependencies = dependencies;
    this.#codec = codec;
  }

  async transcribe(
    requestValue: AudioTranscriptionRequest,
    signal: AbortSignal,
  ): Promise<AudioTranscriptionResult> {
    const correlationId = safeCorrelationId(requestValue);
    let request: AudioTranscriptionRequest;
    try {
      request = audioTranscriptionRequestSchema.parse(requestValue);
      this.#assertSelection(request);
      this.#codec.validateContext?.(request);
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
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:transcription`,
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
    request: AudioTranscriptionRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<AudioTranscriptionResult> {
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
      headers: {
        accept: "application/json",
        "x-dashscope-sse": "disable",
      },
      json,
      limits: this.#limits(deadlineAtMs, request.correlation_id),
      method: "POST",
      operation: "non-idempotent-submit",
      origin: this.#profile.endpoint.origin,
      path: ASR_PATH,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    }, signal, request.correlation_id);
    this.#throwForStatus(response, request.correlation_id);
    try {
      return this.#codec.parse(this.#profile, response, this.#model.model_id);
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
    request: AudioTranscriptionRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ) {
    const buildJson = (dataUrls: readonly string[]) => {
      if (dataUrls.length !== 1) throw new TypeError();
      const dataUrl = dataUrls[0]!;
      return this.#codec.build(
        request,
        dataUrl,
        dataUrl === "" ? "audio/wav" : contentTypeFromDataUrl(dataUrl),
      );
    };
    try {
      const dataUrls = await prepareDirectMediaDataUrls({
        build_json: buildJson,
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: [{ expected_kind: "audio", resource: request.audio }],
        max_decoded_bytes: this.#codec.maxDecodedBytes,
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

  #assertSelection(request: AudioTranscriptionRequest): void {
    if (
      !this.#profile.enabled ||
      this.#profile.credential_ref === undefined ||
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      request.selection.workflow_id !== undefined
    ) throw new TypeError("Invalid transcription selection");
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

function contentTypeFromDataUrl(value: string): string {
  const match = /^data:([^;,]+);base64,/u.exec(value);
  if (match?.[1] === undefined) throw new TypeError();
  return match[1];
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

export class DashScopeAsrAdapter extends MultimodalAsrAdapter {
  constructor(profileValue: unknown, modelValue: ModelDescriptor, dependencies: DashScopeAsrAdapterDependencies) {
    const profile = safeProviderProfileV4Schema.parse(profileValue);
    const model = dashScopeAsrModels.find(candidate => candidate.model_id === modelValue.model_id);
    if (!model ||
        profile.provider_id !== "dashscope" || profile.template_id !== "dashscope-media" ||
        profile.template_version !== 1 || profile.endpoint.kind !== "https" ||
        profile.credential_kind !== "bearer" ||
        canonicalProviderJson(profile.adapter) !== canonicalProviderJson(model.adapter) ||
        canonicalProviderJson(model) !== canonicalProviderJson(modelValue) ||
        !profile.models.some(selected => canonicalProviderJson(selected) === canonicalProviderJson(model)) ||
        !isProviderModelAvailableForScope(profile, model.model_id, "direct")) {
      throw new TypeError("DashScope ASR adapter configuration is invalid");
    }
    super(profile, model, dependencies, {
      build: buildDashScopeAsrRequest,
      parse: parseDashScopeAsrResponse,
      maxDecodedBytes: bailianTranscriptionInput(model.model_id).maxBytes,
    });
  }
}
