import {
  ProviderOperationError,
  strictJsonValueSchema,
  textGenerationResultSchema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  openAiChatCompletionSchema,
  openAiModelsListSchema,
  parseBoundedProviderJson,
} from "./schemas.js";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const PROBE_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface OpenAiCompatibleAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: Pick<ProviderHttpTransport, "request">;
  readonly snapshot_id: ProviderSnapshotId;
}

export class OpenAiCompatibleTextAdapter implements TextGenerationPort {
  readonly #dependencies: OpenAiCompatibleAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    dependencies: OpenAiCompatibleAdapterDependencies,
  ) {
    this.#profile = profile;
    this.#model = model;
    this.#dependencies = dependencies;
  }

  async generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    try {
      this.#assertSelection(request);
      const deadlineAtMs = this.#deadlineAtMs(request.correlation_id, request.selection.model_id);
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#generateAttempt(request, signal, deadlineAtMs),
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
      throw this.#remapStopFailure(
        value,
        request.correlation_id,
        request.selection.model_id,
      );
    }
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    const modelId = this.#profile.models[0]?.model_id ?? this.#model.model_id;
    try {
      const deadlineAtMs = this.#deadlineAtMs(PROBE_CORRELATION_ID, modelId);
      await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#probeAttempt(signal, deadlineAtMs),
          policy: {
            deadline_at_ms: deadlineAtMs,
            initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
            max_attempts: this.#profile.limits.max_attempts,
            max_delay_ms: this.#profile.limits.retry_max_delay_ms,
          },
          semantics: "read",
          signal,
          sleeper: createAbortableSleeper(this.#dependencies.clock),
        }),
      );
    } catch (value) {
      throw this.#remapStopFailure(value, PROBE_CORRELATION_ID, modelId);
    }
  }

  #assertSelection(request: TextGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      this.#model.provider_id !== this.#profile.provider_id ||
      !this.#model.capabilities.includes("text")
    ) {
      throw this.#failure(
        "CAPABILITY_UNAVAILABLE",
        request.correlation_id,
        request.selection.model_id,
        "configure",
        false,
      );
    }
    if (
      request.response_format === "json" &&
      (!this.#model.verified || !this.#model.output_modalities.includes("json"))
    ) {
      throw this.#failure(
        "CAPABILITY_UNAVAILABLE",
        request.correlation_id,
        request.selection.model_id,
        "configure",
        false,
      );
    }
  }

  async #generateAttempt(
    request: TextGenerationRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<TextGenerationResult> {
    const body = new TextEncoder().encode(JSON.stringify({
      max_tokens: request.max_output_tokens,
      messages: [{ content: request.prompt, role: "user" }],
      model: request.selection.model_id,
      n: 1,
      ...(request.response_format === "json"
        ? { response_format: { type: "json_object" } }
        : {}),
      stream: false,
      temperature: request.temperature,
    }));
    const response = await this.#request({
      ...this.#requestBase(
        deadlineAtMs,
        request.correlation_id,
        request.selection.model_id,
      ),
      body,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      method: "POST",
      operation: "non-idempotent-submit",
      path: "/v1/chat/completions",
    }, signal, request.correlation_id, request.selection.model_id);
    this.#throwForStatus(response, request.correlation_id, request.selection.model_id);

    try {
      const parsed = openAiChatCompletionSchema.parse(
        parseBoundedProviderJson(response.body),
      );
      const [choice] = parsed.choices;
      if (choice === undefined) throw new TypeError("Provider output was invalid");
      const content = choice.message.content;
      const result = {
        adapter: ADAPTER,
        diagnostics: [],
        response: request.response_format === "json"
          ? strictJsonValueSchema.parse(parseBoundedProviderJson(new TextEncoder().encode(content)))
          : content,
        response_format: request.response_format,
        ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
      };
      return textGenerationResultSchema.parse(result);
    } catch {
      throw this.#outputInvalid(request.correlation_id, request.selection.model_id);
    }
  }

  async #probeAttempt(signal: AbortSignal, deadlineAtMs: number): Promise<void> {
    const modelId = this.#profile.models[0]?.model_id ?? this.#model.model_id;
    const response = await this.#request({
      ...this.#requestBase(deadlineAtMs, PROBE_CORRELATION_ID, modelId),
      headers: { accept: "application/json" },
      method: "GET",
      operation: "read",
      path: "/v1/models",
    }, signal, PROBE_CORRELATION_ID, modelId);
    this.#throwForStatus(response, PROBE_CORRELATION_ID, modelId);

    let parsed: ReturnType<typeof openAiModelsListSchema.parse>;
    try {
      parsed = openAiModelsListSchema.parse(parseBoundedProviderJson(response.body));
    } catch {
      throw this.#outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    const ids = new Set(parsed.data.map(({ id }) => id));
    const missing = this.#profile.models.find(({ model_id }) => !ids.has(model_id));
    if (missing !== undefined) {
      throw this.#failure(
        "CAPABILITY_UNAVAILABLE",
        PROBE_CORRELATION_ID,
        missing.model_id,
        "configure",
        false,
      );
    }
  }

  #requestBase(
    deadlineAtMs: number,
    correlationId: string,
    modelId: string,
  ): Pick<
    ProviderHttpRequest,
    "credential" | "limits" | "origin" | "proxy"
  > {
    if (
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_ref === undefined
    ) {
      throw this.#failure(
        "CONFIG_INVALID",
        correlationId,
        modelId,
        "configure",
        false,
      );
    }
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure(
        "TIMEOUT",
        correlationId,
        modelId,
        "connect",
        true,
      );
    }
    return {
      credential: {
        credential_ref: this.#profile.credential_ref,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        },
      },
      limits: {
        connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
        first_byte_timeout_ms: Math.min(this.#profile.limits.first_byte_timeout_ms, remainingMs),
        idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
        total_timeout_ms: remainingMs,
      },
      origin: this.#profile.endpoint.origin,
      proxy: this.#profile.endpoint.proxy,
    };
  }

  async #request(
    input: ProviderHttpRequest,
    signal: AbortSignal,
    correlationId: string,
    modelId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (isOpenAiCompatibleFailure(value)) throw value;
      if (signal.aborted) {
        throw this.#failure("CANCELLED", correlationId, modelId, "cancel", false);
      }
      if (value instanceof ProviderOperationError) {
        const code = transportFailureCode(value.failure.code);
        throw this.#failure(
          code,
          correlationId,
          modelId,
          code === "CANCELLED" ? "cancel" : "connect",
          value.failure.retryable,
        );
      }
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        modelId,
        "connect",
        true,
      );
    }
  }

  #throwForStatus(
    response: ProviderHttpResponse,
    correlationId: string,
    modelId: string,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.#failure("AUTHENTICATION_FAILED", correlationId, modelId, "submit", false);
    }
    if (response.status === 403) {
      throw this.#failure("PERMISSION_DENIED", correlationId, modelId, "submit", false);
    }
    if (response.status === 429) {
      throw this.#failure(
        "RATE_LIMITED",
        correlationId,
        modelId,
        "submit",
        true,
        parseRetryAfter(response.headers["retry-after"], this.#dependencies.clock.now()),
      );
    }
    if (response.status >= 500 && response.status <= 599) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, modelId, "submit", true);
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, modelId, "submit", false);
  }

  #outputInvalid(correlationId: string, modelId: string): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER,
      code: "OUTPUT_INVALID",
      correlation_id: correlationId,
      detail: "Provider output was invalid",
      model_id: modelId,
      phase: "decode",
      provider_id: this.#profile.provider_id,
      retryable: false,
    }));
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    modelId: string,
    phase: "cancel" | "configure" | "connect" | "submit",
    retryable: boolean,
    retryAfterMs?: number,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER,
      code,
      correlation_id: correlationId,
      detail: "Provider operation failed",
      model_id: modelId,
      phase,
      provider_id: this.#profile.provider_id,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
      retryable,
    }));
  }

  #remapStopFailure(
    value: unknown,
    correlationId: string,
    modelId: string,
  ): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    if (value.failure.code === "CANCELLED") {
      return this.#failure("CANCELLED", correlationId, modelId, "cancel", false);
    }
    return this.#failure("TIMEOUT", correlationId, modelId, "connect", true);
  }

  #deadlineAtMs(correlationId: string, modelId: string): number {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", correlationId, modelId, "configure", false);
    }
    return deadlineAtMs;
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:text` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:text`;
  }
}

function isOpenAiCompatibleFailure(value: unknown): value is ProviderOperationError {
  return value instanceof ProviderOperationError &&
    value.failure.adapter.id === ADAPTER.id &&
    value.failure.adapter.version === ADAPTER.version;
}

function isProviderCoreStopFailure(value: unknown): value is ProviderOperationError {
  return value instanceof ProviderOperationError &&
    value.failure.adapter.id === CORE_ADAPTER.id &&
    value.failure.adapter.version === CORE_ADAPTER.version &&
    value.failure.provider_id === CORE_PROVIDER_ID &&
    value.failure.correlation_id === PROBE_CORRELATION_ID &&
    (value.failure.code === "CANCELLED" || value.failure.code === "TIMEOUT");
}

function createAbortableSleeper(clock: ProviderSemaphoreClock): {
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
} {
  return {
    sleep(delayMs, signal) {
      if (signal.aborted) return Promise.reject(new Error("Provider backoff was cancelled"));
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
