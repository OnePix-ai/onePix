import { isContextWindowRejection } from "../llm/context-window-rejection.js";
import {observeResponsesOutput,markTextOutputError,readTextOutputDiagnostic} from "../core/text-output-diagnostic.js";
import { encodeProviderTextBody } from "../http/text-request-body.js";
import { textJsonExecutionAllowed, rememberVerifiedTextExecution } from "../capabilities/evidence.js";
import {
  managedTextGenerationRequestSchema,
  ProviderOperationError,
  type ManagedTextGenerationPort,
  type ManagedTextGenerationRequest,
  type ManagedTextGenerationResult,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type {
  CanonicalProviderHttpRequest,
  ProviderHttpLimits,
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "../http/contracts.js";
import { composeProviderRequestTarget } from "../http/request-target.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "../llm/adapter.js";
import {
  parseBoundedProviderJson,
  snapshotLlmHttpResponse,
  snapshotLlmHttpResponseMetadata,
} from "../llm/response.js";
import { pinLlmModel } from "../llm/runtime-snapshot.js";
import { assertTokenPlanProfile } from "./chat-request.js";
import {
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_ORIGIN,
  tokenPlanModelBindingForDescriptor,
} from "./catalog.js";
import {
  decodeAlibabaResponsesResponse,
  encodeAlibabaResponsesRequest,
} from "./responses-codec.js";
import { TokenPlanTextAdapter } from "./text-adapter.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const CORE_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface TokenPlanManagedTextAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: Pick<ProviderHttpTransport, "request">;
  readonly snapshot_id: ProviderSnapshotId;
}

export class TokenPlanManagedTextAdapter implements ManagedTextGenerationPort {
  readonly #dependencies: LlmAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #text: TokenPlanTextAdapter;

  constructor(
    profileValue: unknown,
    modelValue: unknown,
    dependenciesValue: TokenPlanManagedTextAdapterDependencies,
  ) {
    try {
      const profile = assertTokenPlanProfile(profileValue);
      const model = pinLlmModel(modelValue);
      const matches = profile.models.filter(({ model_id }) =>
        model_id === model.model_id
      );
      const binding = tokenPlanModelBindingForDescriptor(model);
      if (
        matches.length !== 1 ||
        canonicalProviderJson(matches[0]) !== canonicalProviderJson(model) ||
        !model.capabilities.includes("text") ||
        model.managed_tools === undefined ||
        model.managed_tools.length === 0 ||
        !binding.protocols.includes("responses") ||
        canonicalProviderJson(model.managed_tools) !==
          canonicalProviderJson(binding.harness_tools)
      ) throw invalidAdapter();
      this.#profile = profile;
      this.#model = model;
      this.#dependencies = snapshotLlmAdapterDependencies(dependenciesValue);
      this.#text = new TokenPlanTextAdapter(profile, model, dependenciesValue);
    } catch {
      throw invalidAdapter();
    }
  }

  generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    return this.#text.generate(request, signal);
  }

  async generateManaged(
    requestValue: ManagedTextGenerationRequest,
    signal: AbortSignal,
  ): Promise<ManagedTextGenerationResult> {
    let request: ManagedTextGenerationRequest;
    try {
      request = managedTextGenerationRequestSchema.parse(requestValue);
      if (
        !this.#profile.enabled ||
        this.#profile.credential_kind !== "bearer" ||
        this.#profile.credential_ref === undefined ||
        request.selection.profile_id !== this.#profile.profile_id ||
        request.selection.provider_id !== this.#profile.provider_id ||
        request.selection.model_id !== this.#model.model_id ||
        (request.response_format === "json" && !textJsonExecutionAllowed(this.#profile, this.#model, request, "responses"))
      ) throw invalidAdapter();
      encodeAlibabaResponsesRequest(this.#model, request);
    } catch {
      throw this.#failure(
        "CONFIG_INVALID",
        CORE_CORRELATION_ID,
        this.#model.model_id,
        "configure",
        false,
      );
    }
    try {
      const deadlineAtMs = this.#deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:managed-text`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: async () => {
            const startedAt = this.#dependencies.clock.now();
            const input = this.#buildRequest(request, deadlineAtMs);
            const transportResponse = await this.#request(
              input,
              signal,
              request.correlation_id,
              request.selection.model_id,
            );
            let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
            try {
              metadata = snapshotLlmHttpResponseMetadata(transportResponse);
            } catch {
              throw this.#outputInvalid(
                request.correlation_id,
                request.selection.model_id,
              );
            }
            if (isContextWindowRejection(metadata.status, transportResponse)) {
              throw new ProviderOperationError(createProviderFailure({
                ...this.#failure("UPSTREAM_REJECTED", request.correlation_id, request.selection.model_id, "submit", false).failure,
                detail: "context_window_exceeded",
              }));
            }
            this.#throwForStatus(
              metadata,
              request.correlation_id,
              request.selection.model_id,
            );
            let response: ProviderHttpResponse|undefined;
            try {
              response = snapshotLlmHttpResponse(transportResponse);
              const elapsedMs = this.#dependencies.clock.now() - startedAt;
              const body = parseJson(response.body);
              const result = decodeAlibabaResponsesResponse(
                this.#model,
                request,
                body,
                elapsedMs,
                response.body.byteLength,
              );
              rememberVerifiedTextExecution(this.#profile, this.#model, request, result.response, "responses");
              return result;
            } catch (error) {
              throw this.#outputInvalid(
                request.correlation_id,
                request.selection.model_id,
                readTextOutputDiagnostic(error)?error:markTextOutputError(new TypeError("Provider output was invalid"),observeResponsesOutput(request,response?.body.byteLength,undefined)),
              );
            }
          },
          policy: {
            deadline_at_ms: deadlineAtMs,
            initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
            max_attempts: this.#profile.limits.max_attempts,
            max_delay_ms: this.#profile.limits.retry_max_delay_ms,
          },
          semantics: "idempotent-submit",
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

  #buildRequest(
    request: ManagedTextGenerationRequest,
    deadlineAtMs: number,
  ): ProviderHttpRequestInput {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure(
        "TIMEOUT",
        request.correlation_id,
        request.selection.model_id,
        "connect",
        true,
      );
    }
    const limits: ProviderHttpLimits = Object.freeze({
      connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
      first_byte_timeout_ms: Math.min(
        this.#profile.limits.first_byte_timeout_ms,
        remainingMs,
      ),
      idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
      total_timeout_ms: remainingMs,
    });
    const built: CanonicalProviderHttpRequest = {
      body: encodeProviderTextBody(encodeAlibabaResponsesRequest(this.#model, request)),
      credential: Object.freeze({
        credential_ref: this.#profile.credential_ref!,
        placements: Object.freeze([{ kind: "bearer" as const }]),
        purpose: Object.freeze({
          authorization: "bearer" as const,
          kind: "provider-http" as const,
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        }),
      }),
      headers: Object.freeze({
        accept: "application/json",
        "content-type": "application/json",
      }),
      limits,
      method: "POST",
      operation: "non-idempotent-submit",
      proxy: null,
      redirectPolicy: "reject",
      target: composeProviderRequestTarget(
        TOKEN_PLAN_ORIGIN,
        TOKEN_PLAN_CHAT_BASE_PATH,
        "/responses",
      ),
    };
    return Object.freeze(built);
  }

  async #request(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
    correlationId: string,
    modelId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (this.#isAdapterFailure(value)) throw value;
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
    response: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>,
    correlationId: string,
    modelId: string,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.#failure(
        "AUTHENTICATION_FAILED",
        correlationId,
        modelId,
        "submit",
        false,
      );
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
      throw this.#failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        modelId,
        "submit",
        true,
      );
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, modelId, "submit", false);
  }

  #outputInvalid(correlationId: string, modelId: string,cause?:unknown): ProviderOperationError {
    const output_diagnostic=readTextOutputDiagnostic(cause);
    return new ProviderOperationError(createProviderFailure({
      ...(output_diagnostic?{output_diagnostic}:{}),
      adapter: this.#profile.adapter,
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
      adapter: this.#profile.adapter,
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

  #remapStopFailure(value: unknown, correlationId: string, modelId: string): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    return value.failure.code === "CANCELLED"
      ? this.#failure("CANCELLED", correlationId, modelId, "cancel", false)
      : this.#failure("TIMEOUT", correlationId, modelId, "connect", true);
  }

  #deadlineAtMs(correlationId: string, modelId: string): number {
    const deadlineAtMs =
      this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", correlationId, modelId, "configure", false);
    }
    return deadlineAtMs;
  }

  #isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
  }
}

function parseJson(bytes: Uint8Array): unknown {
  return parseBoundedProviderJson(bytes);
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
  const retryAtMs = Date.parse(value);
  if (!Number.isFinite(retryAtMs)) return undefined;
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
    value.failure.correlation_id === CORE_CORRELATION_ID &&
    (value.failure.code === "CANCELLED" || value.failure.code === "TIMEOUT");
}

function invalidAdapter(): TypeError {
  return new TypeError("Token Plan managed Text adapter is invalid");
}
