import {
  adapterIdentitySchema,
  ProviderOperationError,
  speechRequestSchema,
  speechSynthesisResultSchema,
  SpeechSynthesisError,
  type AdapterIdentity,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type SpeechDiagnostic,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";

const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const correlationIdPattern = /^correlation_[a-z0-9]{26}$/u;
const providerIdPattern = /^[a-z][a-z0-9.-]{0,63}$/u;

export interface ProviderSpeechAdapterOptions {
  readonly adapter: AdapterIdentity;
  readonly inner: SpeechSynthesisPort;
  readonly model_id: string;
  readonly provider_id: string;
}

export class ProviderSpeechAdapter implements SpeechSynthesisPort {
  readonly #adapter: AdapterIdentity;
  readonly #inner: SpeechSynthesisPort;
  readonly #modelId: string;
  readonly #providerId: string;

  constructor(options: ProviderSpeechAdapterOptions) {
    const adapter = adapterIdentitySchema.safeParse(options?.adapter);
    if (
      !adapter.success ||
      options === null ||
      typeof options !== "object" ||
      options.inner === null ||
      typeof options.inner !== "object" ||
      typeof options.inner.synthesize !== "function" ||
      typeof options.model_id !== "string" ||
      options.model_id.length === 0 ||
      options.model_id.length > 128 ||
      typeof options.provider_id !== "string" ||
      !providerIdPattern.test(options.provider_id)
    ) {
      throw new TypeError("Provider Speech adapter options are invalid");
    }
    this.#adapter = Object.freeze(adapter.data);
    this.#inner = options.inner;
    this.#modelId = options.model_id;
    this.#providerId = options.provider_id;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const parsed = speechRequestSchema.safeParse(untrustedRequest);
    if (!parsed.success || !(signal instanceof AbortSignal)) {
      throw this.#failure(
        "CONFIG_INVALID",
        safeCorrelationId(untrustedRequest),
        "configure",
        false,
        "Speech provider request is invalid",
      );
    }
    const request = parsed.data;
    if (signal.aborted) throw this.#cancelled(request.correlation_id);

    let value: unknown;
    try {
      value = await this.#inner.synthesize(request, signal);
    } catch (error) {
      throw this.#normalizeThrown(error, request, signal);
    }
    if (signal.aborted) throw this.#cancelled(request.correlation_id);
    const result = speechSynthesisResultSchema.safeParse(value);
    if (
      !result.success ||
      result.data.adapter.id !== this.#adapter.id ||
      result.data.adapter.version !== this.#adapter.version ||
      result.data.artifact.task_id !== request.task_id ||
      result.data.format !== request.format ||
      result.data.duration_seconds > request.budget.max_duration_seconds
    ) {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        "Speech provider output is invalid",
      );
    }
    return Object.freeze(result.data);
  }

  #normalizeThrown(
    error: unknown,
    request: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): ProviderOperationError {
    if (signal.aborted) return this.#cancelled(request.correlation_id);
    if (
      error instanceof SpeechSynthesisError &&
      error.diagnostic.correlation_id === request.correlation_id
    ) {
      const mapped = mapSpeechDiagnostic(error.diagnostic);
      return this.#failure(
        mapped.code,
        request.correlation_id,
        mapped.phase,
        mapped.retryable,
        "Speech provider operation failed",
      );
    }
    if (
      error instanceof ProviderOperationError &&
      error.failure.adapter.id === this.#adapter.id &&
      error.failure.adapter.version === this.#adapter.version &&
      error.failure.correlation_id === request.correlation_id &&
      error.failure.model_id === this.#modelId &&
      error.failure.provider_id === this.#providerId
    ) {
      return this.#failure(
        error.failure.code,
        request.correlation_id,
        error.failure.phase,
        error.failure.retryable,
        "Speech provider operation failed",
        error.failure.retry_after_ms,
      );
    }
    return this.#failure(
      "UPSTREAM_UNAVAILABLE",
      request.correlation_id,
      "connect",
      true,
      "Speech provider operation failed",
    );
  }

  #cancelled(correlationId: string): ProviderOperationError {
    return this.#failure(
      "CANCELLED",
      correlationId,
      "cancel",
      false,
      "Speech provider operation failed",
    );
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    detail: string,
    retryAfterMs?: number,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#adapter,
      code,
      correlation_id: correlationId,
      detail,
      model_id: this.#modelId,
      phase,
      provider_id: this.#providerId,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
      retryable,
    }));
  }
}

function mapSpeechDiagnostic(diagnostic: SpeechDiagnostic): {
  readonly code: ProviderFailureCode;
  readonly phase: ProviderFailurePhase;
  readonly retryable: boolean;
} {
  switch (diagnostic.code) {
    case "MEDIA_CANCELLED":
      return { code: "CANCELLED", phase: "cancel", retryable: false };
    case "MEDIA_INPUT_INVALID":
      return { code: "CONFIG_INVALID", phase: "configure", retryable: false };
    case "MEDIA_OUTPUT_INVALID":
      return { code: "OUTPUT_INVALID", phase: "decode", retryable: false };
    case "SPEECH_UNAVAILABLE":
      return {
        code: "NETWORK_UNAVAILABLE",
        phase: "connect",
        retryable: diagnostic.retryable,
      };
  }
}

function safeCorrelationId(value: unknown): string {
  if (value === null || typeof value !== "object") return FALLBACK_CORRELATION_ID;
  const descriptor = Object.getOwnPropertyDescriptor(value, "correlation_id");
  return descriptor !== undefined && "value" in descriptor &&
    typeof descriptor.value === "string" &&
    correlationIdPattern.test(descriptor.value)
    ? descriptor.value
    : FALLBACK_CORRELATION_ID;
}
