import {
  providerSnapshotIdSchema,
  ProviderOperationError,
  speechSynthesisResultSchema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import {
  DirectSpeechAudioFinalizationError,
  DirectSpeechAudioRetrievalError,
  type DirectSpeechAudioFinalizerPort,
  type DirectSpeechAudioRetrieverPort,
} from "../speech/contracts.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import type { DirectTtsHttpTransport } from "./http.js";
import { buildTtsRequest, validateTtsRequestAuthority } from "./request.js";
import {
  decodeTtsResponse,
  MAX_DIRECT_TTS_AUDIO_BYTES,
  safeTtsResponseMetadataFailureDetail,
  safeTtsResponseFailureDetail,
  snapshotTtsHttpResponseMetadata,
} from "./response.js";
import {
  pinTtsBinding,
  pinTtsModel,
  pinTtsProfile,
  pinTtsRequest,
} from "./runtime-snapshot.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface DirectTtsAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly finalizer: DirectSpeechAudioFinalizerPort;
  readonly http: DirectTtsHttpTransport;
  readonly retriever?: DirectSpeechAudioRetrieverPort;
  readonly snapshot_id: ProviderSnapshotId;
}

export function snapshotDirectTtsAdapterDependencies(
  value: DirectTtsAdapterDependencies,
): DirectTtsAdapterDependencies {
  try {
    if (!isPlainRecord(value)) throw invalidAdapter();
    const expected = [
      "clock",
      "concurrency",
      "finalizer",
      "http",
      "retriever",
      "snapshot_id",
    ] as const;
    const keys = Reflect.ownKeys(value);
    if (
      keys.some((key) => typeof key !== "string" || !expected.includes(key as never)) ||
      !["clock", "concurrency", "finalizer", "http", "snapshot_id"].every((key) =>
        keys.includes(key)
      )
    ) {
      throw invalidAdapter();
    }
    const clock = ownEnumerableData(value, "clock");
    const concurrency = ownEnumerableData(value, "concurrency");
    const finalizer = ownEnumerableData(value, "finalizer");
    const http = ownEnumerableData(value, "http");
    const retriever = keys.includes("retriever")
      ? ownEnumerableData(value, "retriever")
      : undefined;
    const snapshotId = ownEnumerableData(value, "snapshot_id");
    if (
      !isProviderClock(clock) ||
      !(concurrency instanceof ProviderConcurrencyRegistry) ||
      !isFinalizer(finalizer) ||
      (retriever !== undefined && !isRetriever(retriever)) ||
      !isHttp(http)
    ) {
      throw invalidAdapter();
    }
    const finalize = finalizer.finalize;
    const request = http.request;
    return Object.freeze({
      clock,
      concurrency,
      finalizer: Object.freeze({
        finalize: (...args: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>) =>
          Reflect.apply(finalize, finalizer, args),
      }),
      http: Object.freeze({
        request: (...args: Parameters<DirectTtsHttpTransport["request"]>) =>
          Reflect.apply(request, http, args),
      }),
      ...(retriever === undefined
        ? {}
        : {
            retriever: Object.freeze({
              retrieve: (...args: Parameters<DirectSpeechAudioRetrieverPort["retrieve"]>) =>
                Reflect.apply(retriever.retrieve, retriever, args),
            }),
          }),
      snapshot_id: providerSnapshotIdSchema.parse(snapshotId),
    });
  } catch {
    throw invalidAdapter();
  }
}

export class DirectTtsAdapter implements SpeechSynthesisPort {
  readonly #binding: DirectTtsProtocolBinding;
  readonly #dependencies: DirectTtsAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: SafeProviderProfileV4,
    modelValue: ModelDescriptor,
    bindingValue: DirectTtsProtocolBinding,
    dependenciesValue: DirectTtsAdapterDependencies,
  ) {
    try {
      const profile = pinTtsProfile(profileValue);
      const model = pinTtsModel(modelValue);
      const binding = pinTtsBinding(bindingValue);
      const dependencies = snapshotDirectTtsAdapterDependencies(dependenciesValue);
      const matches = profile.models.filter(({ model_id }) => model_id === model.model_id);
      if (
        matches.length !== 1 ||
        canonicalProviderJson(matches[0]) !== canonicalProviderJson(model)
      ) {
        throw invalidAdapter();
      }
      this.#profile = profile;
      this.#model = model;
      this.#binding = binding;
      this.#dependencies = dependencies;
    } catch {
      throw invalidAdapter();
    }
  }

  async synthesize(
    requestValue: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    let request: SpeechSynthesisRequest;
    let providerRequest: SpeechSynthesisRequest;
    try {
      request = pinTtsRequest(requestValue);
      providerRequest = pinTtsRequest({
        ...request,
        format: this.#binding.formats.includes(request.format)
          ? request.format
          : this.#binding.formats[0],
      });
      if (!(signal instanceof AbortSignal)) throw invalidAdapter();
      validateTtsRequestAuthority(
        this.#binding,
        this.#profile,
        providerRequest,
        this.#model,
      );
    } catch {
      throw this.#failure(
        "CONFIG_INVALID",
        safeCorrelationId(requestValue),
        "configure",
        false,
      );
    }
    try {
      const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#synthesizeAttempt(
            request,
            providerRequest,
            signal,
            deadlineAtMs,
          ),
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
      throw this.#remapStopFailure(value, request.correlation_id);
    }
  }

  async #synthesizeAttempt(
    request: SpeechSynthesisRequest,
    providerRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<SpeechSynthesisResult> {
    let input;
    try {
      input = buildTtsRequest(this.#binding, this.#profile, providerRequest, {
        deadline_at_ms: deadlineAtMs,
        now_ms: this.#dependencies.clock.now(),
      }, this.#model);
    } catch {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const response = await this.#request(input, signal, request.correlation_id);
    let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
    try {
      metadata = snapshotTtsHttpResponseMetadata(response);
    } catch {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        undefined,
        safeTtsResponseMetadataFailureDetail(response),
      );
    }
    this.#throwForStatus(metadata, request.correlation_id);
    let decoded;
    try {
      decoded = decodeTtsResponse(this.#binding, response);
    } catch {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        undefined,
        safeTtsResponseFailureDetail(response) ??
          `TTS_RESPONSE_DECODE_INVALID:${safeTtsContentType(metadata.headers)}`,
      );
    }
    let ownedBytes: Uint8Array | undefined;
    try {
      if (decoded.kind === "bytes") {
        ownedBytes = decoded.bytes;
      } else {
        const retriever = this.#dependencies.retriever;
        if (retriever === undefined) {
          throw this.#failure(
            "OUTPUT_INVALID",
            request.correlation_id,
            "decode",
            false,
            undefined,
            "TTS_AUDIO_RETRIEVAL_FAILED",
          );
        }
        try {
          const retrieved = await retriever.retrieve({
            correlation_id: request.correlation_id,
            source: decoded.source,
            task_id: request.task_id,
          }, signal);
          ownedBytes = snapshotRetrievedAudioBytes(retrieved);
        } catch (error) {
          if (signal.aborted) {
            throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
          }
          if (this.#isAdapterFailure(error, request.correlation_id)) throw error;
          const detail = error instanceof DirectSpeechAudioRetrievalError
            ? error.kind === "policy-denied" &&
                safeTtsTargetHost(error.target_host) !== undefined
              ? `TTS_AUDIO_RETRIEVAL_FAILED:policy-denied:host=${safeTtsTargetHost(error.target_host)}`
              : `TTS_AUDIO_RETRIEVAL_FAILED:${error.kind}`
            : "TTS_AUDIO_RETRIEVAL_FAILED";
          throw this.#failure(
            "OUTPUT_INVALID",
            request.correlation_id,
            "decode",
            false,
            undefined,
            detail,
          );
        }
      }
      let finalized;
      try {
        finalized = await this.#dependencies.finalizer.finalize({
          budget: request.budget,
          bytes: ownedBytes,
          correlation_id: request.correlation_id,
          requested_format: request.format,
          source_audio_format: decoded.source_audio_format,
          task_id: request.task_id,
        }, signal);
      } catch (error) {
        if (signal.aborted) {
          throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
        }
        throw this.#failure(
          "OUTPUT_INVALID",
          request.correlation_id,
          "decode",
          false,
          undefined,
          error instanceof DirectSpeechAudioFinalizationError
            ? `TTS_AUDIO_FINALIZATION_FAILED:${error.kind}`
            : "TTS_AUDIO_FINALIZATION_FAILED",
        );
      }
      const result = speechSynthesisResultSchema.safeParse({
        adapter: this.#profile.adapter,
        ...finalized,
        ...(decoded.reported_model_id ? { reported_model_id: decoded.reported_model_id } : {}),
        diagnostics: [],
      });
      if (!result.success) {
        throw this.#failure(
          "OUTPUT_INVALID",
          request.correlation_id,
          "decode",
          false,
          undefined,
          "TTS_FINALIZED_RESULT_INVALID:schema",
        );
      }
      const data = result.data;
      const invalidResultKind = data.artifact.task_id !== request.task_id
        ? "task"
        : data.format !== request.format
        ? "format"
        : data.duration_seconds > request.budget.max_duration_seconds
        ? "duration-budget"
        : undefined;
      if (invalidResultKind !== undefined) {
        throw this.#failure(
          "OUTPUT_INVALID",
          request.correlation_id,
          "decode",
          false,
          undefined,
          `TTS_FINALIZED_RESULT_INVALID:${invalidResultKind}`,
        );
      }
      return Object.freeze(data);
    } finally {
      ownedBytes?.fill(0);
    }
  }

  async #request(
    input: Parameters<DirectTtsHttpTransport["request"]>[0],
    signal: AbortSignal,
    correlationId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (this.#isAdapterFailure(value, correlationId)) throw value;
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
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
    }
  }

  #throwForStatus(
    response: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>,
    correlationId: string,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    const detail = `HTTP ${String(response.status)}`;
    if (response.status === 401) {
      throw this.#failure(
        "AUTHENTICATION_FAILED",
        correlationId,
        "submit",
        false,
        undefined,
        detail,
      );
    }
    if (response.status === 403) {
      throw this.#failure(
        "PERMISSION_DENIED",
        correlationId,
        "submit",
        false,
        undefined,
        detail,
      );
    }
    if (response.status === 429) {
      throw this.#failure(
        "RATE_LIMITED",
        correlationId,
        "submit",
        true,
        parseRetryAfter(response.headers["retry-after"], this.#dependencies.clock.now()),
        detail,
      );
    }
    if (response.status >= 500 && response.status <= 599) {
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        "submit",
        true,
        undefined,
        detail,
      );
    }
    throw this.#failure(
      "UPSTREAM_REJECTED",
      correlationId,
      "submit",
      false,
      undefined,
      detail,
    );
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    retryAfterMs?: number,
    detail = "Speech provider operation failed",
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: correlationId,
      detail,
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
      retryable,
    }));
  }

  #remapStopFailure(value: unknown, correlationId: string): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    return value.failure.code === "CANCELLED"
      ? this.#failure("CANCELLED", correlationId, "cancel", false)
      : this.#failure("TIMEOUT", correlationId, "connect", true);
  }

  #deadlineAtMs(correlationId: string): number {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return deadlineAtMs;
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:speech` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:speech`;
  }

  #isAdapterFailure(
    value: unknown,
    correlationId: string,
  ): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version &&
      value.failure.correlation_id === correlationId &&
      value.failure.model_id === this.#model.model_id &&
      value.failure.provider_id === this.#profile.provider_id &&
      value.failure.detail === "Speech provider operation failed";
  }
}

function safeTtsContentType(headers: Readonly<Record<string, string>>): string {
  const mediaType = headers["content-type"]?.split(";", 1)[0]?.trim()
    .toLowerCase();
  switch (mediaType) {
    case "application/json":
    case "application/octet-stream":
    case "audio/mpeg":
    case "audio/mp3":
    case "audio/wav":
    case "audio/x-wav":
      return mediaType;
    case undefined:
    case "":
      return "missing";
    default:
      return "other";
  }
}

function safeTtsTargetHost(value: string | undefined): string | undefined {
  if (
    value === undefined ||
    value.length > 253 ||
    !value.includes(".oss-") ||
    !value.endsWith(".aliyuncs.com") ||
    !/^[a-z0-9.-]+$/u.test(value)
  ) return undefined;
  try {
    return new URL(`https://${value}`).hostname === value ? value : undefined;
  } catch {
    return undefined;
  }
}

function createAbortableSleeper(clock: ProviderSemaphoreClock): {
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
} {
  return {
    sleep(delayMs, signal) {
      if (signal.aborted) return Promise.reject(new Error("Provider backoff cancelled"));
      return new Promise<void>((resolve, reject) => {
        let handle: unknown;
        let settled = false;
        const finish = (outcome: "abort" | "reject" | "resolve") => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          if (handle !== undefined) clock.clearTimeout(handle);
          if (outcome === "resolve") resolve();
          else reject(new Error("Provider backoff failed"));
        };
        const onAbort = () => finish("abort");
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          handle = clock.setTimeout(() => finish("resolve"), delayMs);
          if (settled) clock.clearTimeout(handle);
          if (signal.aborted) onAbort();
        } catch {
          finish("reject");
        }
      });
    },
  };
}

function parseRetryAfter(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (/^(?:0|[1-9][0-9]{0,14})$/u.test(value)) {
    const milliseconds = Number(value) * 1_000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
  }
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/u.test(value)) {
    return undefined;
  }
  const retryAtMs = Date.parse(value);
  if (!Number.isFinite(retryAtMs) || new Date(retryAtMs).toUTCString() !== value) {
    return undefined;
  }
  const delayMs = retryAtMs - nowMs;
  return Number.isSafeInteger(delayMs) ? Math.max(0, delayMs) : undefined;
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

function isProviderCoreStopFailure(value: unknown): value is ProviderOperationError {
  return value instanceof ProviderOperationError &&
    value.failure.adapter.id === CORE_ADAPTER.id &&
    value.failure.adapter.version === CORE_ADAPTER.version &&
    value.failure.provider_id === CORE_PROVIDER_ID &&
    value.failure.correlation_id === FALLBACK_CORRELATION_ID &&
    (value.failure.code === "CANCELLED" || value.failure.code === "TIMEOUT");
}

function isProviderClock(value: unknown): value is ProviderSemaphoreClock {
  return value !== null && typeof value === "object" &&
    hasDataMethod(value, "now") &&
    hasDataMethod(value, "setTimeout") &&
    hasDataMethod(value, "clearTimeout");
}

function isFinalizer(value: unknown): value is DirectSpeechAudioFinalizerPort {
  return value !== null && typeof value === "object" && hasDataMethod(value, "finalize");
}

function isHttp(value: unknown): value is DirectTtsHttpTransport {
  return value !== null && typeof value === "object" && hasDataMethod(value, "request");
}

function isRetriever(value: unknown): value is DirectSpeechAudioRetrieverPort {
  return value !== null && typeof value === "object" && hasDataMethod(value, "retrieve");
}

function snapshotRetrievedAudioBytes(value: unknown): Uint8Array {
  if (!isPlainRecord(value)) throw invalidAdapter();
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== 2 ||
    !keys.includes("bytes") ||
    !keys.includes("mime_type") ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw invalidAdapter();
  }
  const bytes = ownEnumerableData(value, "bytes");
  const mimeType = ownEnumerableData(value, "mime_type");
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength < 1 ||
    bytes.byteLength > MAX_DIRECT_TTS_AUDIO_BYTES ||
    mimeType !== "audio/mpeg"
  ) {
    if (bytes instanceof Uint8Array) bytes.fill(0);
    throw invalidAdapter();
  }
  return bytes;
}

function hasDataMethod(value: unknown, name: string): boolean {
  if (value === null || typeof value !== "object") return false;
  let current: object | null = value;
  for (let depth = 0; current !== null && depth < 8; depth += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(current, name);
    if (descriptor !== undefined) {
      return "value" in descriptor && typeof descriptor.value === "function";
    }
    current = Object.getPrototypeOf(current);
  }
  return false;
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
    throw invalidAdapter();
  }
  return descriptor.value;
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeCorrelationId(value: unknown): string {
  if (value === null || typeof value !== "object") return FALLBACK_CORRELATION_ID;
  const descriptor = Object.getOwnPropertyDescriptor(value, "correlation_id");
  return descriptor !== undefined && "value" in descriptor &&
    typeof descriptor.value === "string" &&
    /^correlation_[a-z0-9]{26}$/u.test(descriptor.value)
    ? descriptor.value
    : FALLBACK_CORRELATION_ID;
}

function invalidAdapter(): TypeError {
  return new TypeError("Direct TTS adapter configuration is invalid");
}
