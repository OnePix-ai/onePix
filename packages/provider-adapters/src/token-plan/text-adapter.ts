import {
  ProviderOperationError,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationPort,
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
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "../http/contracts.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "../llm/adapter.js";
import {
  snapshotLlmHttpResponse,
  snapshotLlmHttpResponseMetadata,
} from "../llm/response.js";
import {
  pinLlmModel,
  pinLlmTextRequest,
} from "../llm/runtime-snapshot.js";
import {
  assertTokenPlanProfile,
  buildTokenPlanChatRequest,
  validateTokenPlanTextAuthority,
} from "./chat-request.js";
import { parseTokenPlanChatResponse } from "./chat-response.js";
import {
  parseTokenPlanModelCatalogPage,
  TOKEN_PLAN_PENDING_MODEL_ID,
} from "./catalog.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const CORE_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface TokenPlanTextAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: Pick<ProviderHttpTransport, "request">;
  readonly snapshot_id: ProviderSnapshotId;
}

export class TokenPlanModelCatalogClient {
  readonly #dependencies: LlmAdapterDependencies;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: unknown,
    dependenciesValue: TokenPlanTextAdapterDependencies,
  ) {
    try {
      this.#profile = assertTokenPlanProfile(profileValue);
      this.#dependencies = snapshotLlmAdapterDependencies(dependenciesValue);
    } catch {
      throw invalidAdapter();
    }
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    await this.refreshModels(signal);
  }

  async refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    const modelId = this.#profile.models[0]?.model_id ?? TOKEN_PLAN_PENDING_MODEL_ID;
    try {
      if (
        this.#profile.credential_kind !== "bearer" ||
        this.#profile.credential_ref === undefined
      ) {
        throw this.#failure("CONFIG_INVALID", modelId, "configure", false);
      }
      const deadlineAtMs = this.#deadlineAtMs(modelId);
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:model-catalog`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#modelCatalogAttempt(signal, deadlineAtMs, modelId),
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
      throw this.#remapStopFailure(value, modelId);
    }
  }

  async #modelCatalogAttempt(
    signal: AbortSignal,
    deadlineAtMs: number,
    modelId: string,
  ): Promise<readonly ModelDescriptor[]> {
    const models = new Map<string, ModelDescriptor>();
    const seenIds = new Set<string>();
    let pageNo = 1;
    let pageSize: number | undefined;
    let received = 0;
    let total: number | undefined;
    while (total === undefined || received < total) {
      const transportResponse = await this.#request(
        this.#catalogRequest(pageNo, deadlineAtMs, modelId),
        signal,
        modelId,
      );
      let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
      try {
        metadata = snapshotLlmHttpResponseMetadata(transportResponse);
      } catch {
        throw this.#outputInvalid(modelId);
      }
      this.#throwForStatus(metadata, modelId);
      let response: ProviderHttpResponse;
      try {
        response = snapshotLlmHttpResponse(transportResponse);
      } catch {
        throw this.#outputInvalid(modelId);
      }
      try {
        const page = parseTokenPlanModelCatalogPage(response.body);
        if (
          page.page_no !== pageNo ||
          (total !== undefined && page.total !== total) ||
          (pageSize !== undefined && page.page_size !== pageSize)
        ) throw new TypeError();
        total = page.total;
        pageSize ??= page.page_size;
        const offset = (pageNo - 1) * pageSize;
        const expectedCount = Math.max(0, Math.min(pageSize, total - offset));
        if (
          received !== offset ||
          page.received !== expectedCount ||
          page.model_ids.length !== page.received ||
          page.model_ids.some((id) => seenIds.has(id))
        ) throw new TypeError();
        for (const id of page.model_ids) seenIds.add(id);
        received += page.received;
        if (received > total || total > 10_000) throw new TypeError();
        for (const model of page.models) models.set(model.model_id, model);
        pageNo += 1;
        if (received < total && pageNo > Math.ceil(total / pageSize)) {
          throw new TypeError();
        }
      } catch {
        throw this.#outputInvalid(modelId);
      }
    }
    if (models.size === 0) throw this.#outputInvalid(modelId);
    return Object.freeze([...models.values()].sort((left, right) =>
      left.model_id.localeCompare(right.model_id, "en")
    ));
  }

  #catalogRequest(
    pageNo: number,
    deadlineAtMs: number,
    modelId: string,
  ): ProviderHttpRequestInput {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (
      !Number.isSafeInteger(remainingMs) ||
      remainingMs <= 0 ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_ref === undefined
    ) throw this.#failure("CONFIG_INVALID", modelId, "configure", false);
    return Object.freeze({
      credential: Object.freeze({
        credential_ref: this.#profile.credential_ref,
        placements: Object.freeze([{ kind: "bearer" as const }]),
        purpose: Object.freeze({
          authorization: "bearer" as const,
          kind: "provider-http" as const,
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        }),
      }),
      headers: Object.freeze({ accept: "application/json" }),
      limits: Object.freeze({
        connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
        first_byte_timeout_ms: Math.min(
          this.#profile.limits.first_byte_timeout_ms,
          remainingMs,
        ),
        idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
        total_timeout_ms: remainingMs,
      }),
      method: "GET" as const,
      operation: "read" as const,
      origin: this.#profile.endpoint.origin,
      path: "/api/v1/models",
      proxy: this.#profile.endpoint.proxy,
      query: Object.freeze({ page_no: String(pageNo), page_size: "100" }),
      redirectPolicy: "reject" as const,
    });
  }

  async #request(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
    modelId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (this.#isAdapterFailure(value)) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", modelId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        const code = transportFailureCode(value.failure.code);
        throw this.#failure(
          code,
          modelId,
          code === "CANCELLED" ? "cancel" : "connect",
          value.failure.retryable,
        );
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", modelId, "connect", true);
    }
  }

  #throwForStatus(
    response: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>,
    modelId: string,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.#failure("AUTHENTICATION_FAILED", modelId, "submit", false);
    }
    if (response.status === 403) {
      throw this.#failure("PERMISSION_DENIED", modelId, "submit", false);
    }
    if (response.status === 429) {
      throw this.#failure(
        "RATE_LIMITED",
        modelId,
        "submit",
        true,
        parseRetryAfter(response.headers["retry-after"], this.#dependencies.clock.now()),
      );
    }
    if (response.status >= 500 && response.status <= 599) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", modelId, "submit", true);
    }
    throw this.#failure("UPSTREAM_REJECTED", modelId, "submit", false);
  }

  #outputInvalid(modelId: string): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      code: "OUTPUT_INVALID",
      correlation_id: CORE_CORRELATION_ID,
      detail: "Provider output was invalid",
      model_id: modelId,
      phase: "decode",
      provider_id: this.#profile.provider_id,
      retryable: false,
    }));
  }

  #failure(
    code: ProviderFailureCode,
    modelId: string,
    phase: "cancel" | "configure" | "connect" | "submit",
    retryable: boolean,
    retryAfterMs?: number,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: CORE_CORRELATION_ID,
      detail: "Provider operation failed",
      model_id: modelId,
      phase,
      provider_id: this.#profile.provider_id,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
      retryable,
    }));
  }

  #deadlineAtMs(modelId: string): number {
    const deadlineAtMs = this.#dependencies.clock.now() +
      this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure("CONFIG_INVALID", modelId, "configure", false);
    }
    return deadlineAtMs;
  }

  #remapStopFailure(value: unknown, modelId: string): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    return value.failure.code === "CANCELLED"
      ? this.#failure("CANCELLED", modelId, "cancel", false)
      : this.#failure("TIMEOUT", modelId, "connect", true);
  }

  #isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
  }
}

export class TokenPlanTextAdapter implements TextGenerationPort {
  readonly #dependencies: LlmAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: unknown,
    modelValue: unknown,
    dependenciesValue: TokenPlanTextAdapterDependencies,
  ) {
    try {
      const profile = assertTokenPlanProfile(profileValue);
      const model = pinLlmModel(modelValue);
      const matches = profile.models.filter(({ model_id }) =>
        model_id === model.model_id
      );
      if (
        matches.length !== 1 ||
        canonicalProviderJson(matches[0]) !== canonicalProviderJson(model) ||
        !model.capabilities.includes("text")
      ) {
        throw invalidAdapter();
      }
      this.#profile = profile;
      this.#model = model;
      this.#dependencies = snapshotLlmAdapterDependencies(dependenciesValue);
    } catch {
      throw invalidAdapter();
    }
  }

  async generate(
    requestValue: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    let request: TextGenerationRequest;
    try {
      request = pinLlmTextRequest(requestValue);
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
      const authority = validateTokenPlanTextAuthority(
        this.#profile,
        this.#model,
        request,
      );
      const deadlineAtMs = this.#deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:text`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: async () => {
            const input = buildTokenPlanChatRequest(
              authority.profile,
              authority.model,
              authority.request,
              {
                deadline_at_ms: deadlineAtMs,
                now_ms: this.#dependencies.clock.now(),
              },
            );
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
            this.#throwForStatus(
              metadata,
              request.correlation_id,
              request.selection.model_id,
            );
            let response: ProviderHttpResponse;
            try {
              response = snapshotLlmHttpResponse(transportResponse);
            } catch {
              throw this.#outputInvalid(
                request.correlation_id,
                request.selection.model_id,
              );
            }
            try {
              return parseTokenPlanChatResponse(authority, response);
            } catch {
              throw this.#outputInvalid(
                request.correlation_id,
                request.selection.model_id,
              );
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
      throw this.#remapStopFailure(
        value,
        request.correlation_id,
        request.selection.model_id,
      );
    }
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    await this.refreshModels(signal);
  }

  async refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    const modelId = this.#profile.models[0]?.model_id ?? TOKEN_PLAN_PENDING_MODEL_ID;
    try {
      if (
        this.#profile.credential_kind !== "bearer" ||
        this.#profile.credential_ref === undefined
      ) {
        throw this.#failure(
          "CONFIG_INVALID",
          CORE_CORRELATION_ID,
          modelId,
          "configure",
          false,
        );
      }
      const deadlineAtMs = this.#deadlineAtMs(CORE_CORRELATION_ID, modelId);
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:model-catalog`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#modelCatalogAttempt(signal, deadlineAtMs, modelId),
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
      throw this.#remapStopFailure(value, CORE_CORRELATION_ID, modelId);
    }
  }

  async #modelCatalogAttempt(
    signal: AbortSignal,
    deadlineAtMs: number,
    modelId: string,
  ): Promise<readonly ModelDescriptor[]> {
    const models = new Map<string, ModelDescriptor>();
    const seenIds = new Set<string>();
    let pageNo = 1;
    let pageSize: number | undefined;
    let received = 0;
    let total: number | undefined;
    while (total === undefined || received < total) {
      const transportResponse = await this.#request(
        this.#catalogRequest(pageNo, deadlineAtMs, modelId),
        signal,
        CORE_CORRELATION_ID,
        modelId,
      );
      let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
      try {
        metadata = snapshotLlmHttpResponseMetadata(transportResponse);
      } catch {
        throw this.#outputInvalid(CORE_CORRELATION_ID, modelId);
      }
      this.#throwForStatus(metadata, CORE_CORRELATION_ID, modelId);
      let response: ProviderHttpResponse;
      try {
        response = snapshotLlmHttpResponse(transportResponse);
      } catch {
        throw this.#outputInvalid(CORE_CORRELATION_ID, modelId);
      }
      try {
        const page = parseTokenPlanModelCatalogPage(response.body);
        if (
          page.page_no !== pageNo ||
          (total !== undefined && page.total !== total) ||
          (pageSize !== undefined && page.page_size !== pageSize)
        ) {
          throw new TypeError();
        }
        total = page.total;
        pageSize ??= page.page_size;
        const offset = (pageNo - 1) * pageSize;
        const expectedCount = Math.max(0, Math.min(pageSize, total - offset));
        if (
          received !== offset ||
          page.received !== expectedCount ||
          page.model_ids.length !== page.received ||
          page.model_ids.some((id) => seenIds.has(id))
        ) throw new TypeError();
        for (const id of page.model_ids) seenIds.add(id);
        received += page.received;
        if (received > total || total > 10_000) throw new TypeError();
        for (const model of page.models) {
          const current = models.get(model.model_id);
          if (
            current !== undefined &&
            canonicalProviderJson(current) !== canonicalProviderJson(model)
          ) {
            throw new TypeError();
          }
          models.set(model.model_id, model);
        }
        pageNo += 1;
        if (received < total && pageNo > Math.ceil(total / pageSize)) {
          throw new TypeError();
        }
      } catch {
        throw this.#outputInvalid(CORE_CORRELATION_ID, modelId);
      }
    }
    if (models.size === 0) {
      throw this.#outputInvalid(CORE_CORRELATION_ID, modelId);
    }
    return Object.freeze([...models.values()].sort((left, right) =>
      left.model_id.localeCompare(right.model_id, "en")
    ));
  }

  #catalogRequest(
    pageNo: number,
    deadlineAtMs: number,
    modelId: string,
  ): ProviderHttpRequestInput {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (
      !Number.isSafeInteger(remainingMs) ||
      remainingMs <= 0 ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_ref === undefined
    ) {
      throw this.#failure(
        "CONFIG_INVALID",
        CORE_CORRELATION_ID,
        modelId,
        "configure",
        false,
      );
    }
    return Object.freeze({
      credential: Object.freeze({
        credential_ref: this.#profile.credential_ref,
        placements: Object.freeze([{ kind: "bearer" as const }]),
        purpose: Object.freeze({
          authorization: "bearer" as const,
          kind: "provider-http" as const,
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        }),
      }),
      headers: Object.freeze({ accept: "application/json" }),
      limits: Object.freeze({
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
      }),
      method: "GET" as const,
      operation: "read" as const,
      origin: this.#profile.endpoint.origin,
      path: "/api/v1/models",
      proxy: this.#profile.endpoint.proxy,
      query: Object.freeze({
        page_no: String(pageNo),
        page_size: "100",
      }),
      redirectPolicy: "reject" as const,
    });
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
        parseRetryAfter(
          response.headers["retry-after"],
          this.#dependencies.clock.now(),
        ),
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
    throw this.#failure(
      "UPSTREAM_REJECTED",
      correlationId,
      modelId,
      "submit",
      false,
    );
  }

  #outputInvalid(correlationId: string, modelId: string): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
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

  #remapStopFailure(
    value: unknown,
    correlationId: string,
    modelId: string,
  ): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    return value.failure.code === "CANCELLED"
      ? this.#failure("CANCELLED", correlationId, modelId, "cancel", false)
      : this.#failure("TIMEOUT", correlationId, modelId, "connect", true);
  }

  #deadlineAtMs(correlationId: string, modelId: string): number {
    const deadlineAtMs =
      this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.#failure(
        "CONFIG_INVALID",
        correlationId,
        modelId,
        "configure",
        false,
      );
    }
    return deadlineAtMs;
  }

  #isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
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
  return new TypeError("Token Plan Text adapter is invalid");
}
