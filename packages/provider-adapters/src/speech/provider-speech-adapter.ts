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
    if (!result.success) {
      throw this.#failure(
        "OUTPUT_INVALID",
        request.correlation_id,
        "decode",
        false,
        "SPEECH_WRAPPER_RESULT_INVALID:schema",
      );
    }
    const data = result.data;
    const invalidResultKind = data.adapter.id !== this.#adapter.id ||
          data.adapter.version !== this.#adapter.version
      ? "adapter"
      : data.artifact.task_id !== request.task_id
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
        `SPEECH_WRAPPER_RESULT_INVALID:${invalidResultKind}`,
      );
    }
    return Object.freeze(data);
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
        mapped.code === "OUTPUT_INVALID"
          ? "SPEECH_OUTPUT_FAILURE_CLASS:diagnostic"
          : "Speech provider operation failed",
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
        isSafeSpeechFailureDetail(error.failure.detail)
          ? error.failure.detail
          : error.failure.code === "OUTPUT_INVALID"
          ? classifyUnsafeSpeechOutputFailure(error.failure.detail)
          : "Speech provider operation failed",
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

function isSafeSpeechFailureDetail(detail: string): boolean {
  return /^HTTP [1-5][0-9]{2}$/u.test(detail) ||
    detail === "TTS_AUDIO_FINALIZATION_FAILED" ||
    /^TTS_AUDIO_FINALIZATION_FAILED:(?:input-invalid|output-(?:candidate|duration|integrity|probe-output|probe-process|probe|spec)-invalid|output-invalid|process-failed|storage-failed|timeout)$/u
      .test(detail) ||
    detail === "TTS_AUDIO_RETRIEVAL_FAILED" ||
    /^TTS_AUDIO_RETRIEVAL_FAILED:(?:input-invalid|integrity|policy-denied|timeout)$/u
      .test(detail) ||
    safeAliyunSpeechOutputDetail(detail) ||
    detail === "TTS_JSON_RESPONSE_AUDIO_DATA" ||
    /^TTS_JSON_RESPONSE_AUDIO_URL:output(?:\.audio_url|\.url|\.audio(?:\.url|\.audio_url)?|\.choices\.message\.content\.audio(?:\.url|\.audio_url)?):(?:credentials|http|https-nondefault-port|https-valid|invalid|too-long|unsupported-protocol)$/u
      .test(detail) ||
    detail === "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE" ||
    detail === "TTS_JSON_RESPONSE_PROVIDER_ERROR" ||
    /^TTS_FINALIZED_RESULT_INVALID:(?:duration-budget|format|schema|task)$/u
      .test(detail) ||
    /^SPEECH_WRAPPER_RESULT_INVALID:(?:adapter|duration-budget|format|schema|task)$/u
      .test(detail) ||
    /^SPEECH_OUTPUT_FAILURE_CLASS:(?:diagnostic|other|provider-generic|tts|tts-finalization|tts-response|tts-retrieval|workflow)$/u
      .test(detail) ||
    /^TTS_RESPONSE_DECODE_INVALID:(?:application\/(?:json|octet-stream)|audio\/(?:mpeg|mp3|wav|x-wav)|missing|other)$/u
      .test(detail) ||
    /^TTS_RESPONSE_METADATA_INVALID:(?:body|headers|keys|response|status|unknown)$/u
      .test(detail);
}

function classifyUnsafeSpeechOutputFailure(
  detail: string,
): "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied" |
  `SPEECH_OUTPUT_FAILURE_CLASS:${"other" | "provider-generic" | "tts" | "tts-finalization" | "tts-response" | "tts-retrieval" | "workflow"}` {
  if (detail === "Speech provider operation failed") {
    return "SPEECH_OUTPUT_FAILURE_CLASS:provider-generic";
  }
  if (detail.startsWith("TTS_AUDIO_RETRIEVAL_FAILED:policy-denied:host=")) {
    return "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied";
  }
  if (detail.startsWith("TTS_AUDIO_RETRIEVAL_FAILED")) {
    return "SPEECH_OUTPUT_FAILURE_CLASS:tts-retrieval";
  }
  if (
    detail.startsWith("TTS_JSON_RESPONSE_") ||
    detail.startsWith("TTS_RESPONSE_")
  ) {
    return "SPEECH_OUTPUT_FAILURE_CLASS:tts-response";
  }
  if (
    detail.startsWith("TTS_AUDIO_FINALIZATION_") ||
    detail.startsWith("TTS_FINALIZED_RESULT_")
  ) {
    return "SPEECH_OUTPUT_FAILURE_CLASS:tts-finalization";
  }
  if (detail.startsWith("TTS_")) return "SPEECH_OUTPUT_FAILURE_CLASS:tts";
  if (detail.startsWith("Workflow ")) {
    return "SPEECH_OUTPUT_FAILURE_CLASS:workflow";
  }
  return "SPEECH_OUTPUT_FAILURE_CLASS:other";
}

function safeAliyunSpeechOutputDetail(detail: string): boolean {
  const prefix = "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied:host=";
  if (!detail.startsWith(prefix)) return false;
  const hostname = detail.slice(prefix.length);
  if (
    hostname.length < 1 ||
    hostname.length > 253 ||
    !hostname.includes(".oss-") ||
    !hostname.endsWith(".aliyuncs.com") ||
    !/^[a-z0-9.-]+$/u.test(hostname)
  ) return false;
  try {
    return new URL(`https://${hostname}`).hostname === hostname;
  } catch {
    return false;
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
