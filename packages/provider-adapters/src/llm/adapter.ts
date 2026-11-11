import { isContextWindowRejection } from "./context-window-rejection.js";
import {readTextOutputDiagnostic} from "../core/text-output-diagnostic.js";
import { isUnsupportedModelCatalogId } from "../catalog/unsupported-models.js";
import { textJsonExecutionAllowed } from "../capabilities/evidence.js";
import {
  modelIdSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  textGenerationStreamEventSchema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
  type TextGenerationStreamEvent,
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
  ProviderHttpStreamResponse,
} from "../http/contracts.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  llmStreamingDialect,
  type LlmProtocolBinding,
} from "./binding.js";
import {
  assertBindingMatchesAdapterProfile,
  buildLlmChatRequest,
  buildLlmChatStreamRequest,
  buildLlmModelsRequest,
} from "./request.js";
import {
  openAiModelsListSchema,
  parseBoundedProviderJson,
  parseLlmChatResponse,
  snapshotLlmHttpResponse,
  snapshotLlmHttpResponseMetadata,
} from "./response.js";
import { decodeOpenAiChatCompletionSse } from "./sse.js";
import {
  pinLlmBinding,
  pinLlmModel,
  pinLlmProfile,
  pinLlmTextRequest,
} from "./runtime-snapshot.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const PROBE_CORRELATION_ID = "correlation_00000000000000000000000000";
const PROBE_TASK_ID = "task_00000000000000000000000000";

export interface LlmAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: Pick<ProviderHttpTransport, "request"> &
    Partial<Pick<ProviderHttpTransport, "consumeStream">>;
  readonly snapshot_id: ProviderSnapshotId;
}

export function snapshotLlmAdapterDependencies(
  value: LlmAdapterDependencies,
): LlmAdapterDependencies {
  try {
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null)
    ) {
      throw invalidAdapter();
    }
    const expected = ["clock", "concurrency", "http", "snapshot_id"] as const;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== expected.length ||
      keys.some((key) =>
        typeof key !== "string" ||
        !expected.some((name) => name === key)
      )
    ) {
      throw invalidAdapter();
    }
    const clock = ownEnumerableData(value, "clock");
    const concurrency = ownEnumerableData(value, "concurrency");
    const http = ownEnumerableData(value, "http");
    const snapshotId = ownEnumerableData(value, "snapshot_id");
    if (
      !isProviderClock(clock) ||
      !(concurrency instanceof ProviderConcurrencyRegistry) ||
      !isProviderHttp(http)
    ) {
      throw invalidAdapter();
    }
    return Object.freeze({
      clock,
      concurrency,
      http,
      snapshot_id: providerSnapshotIdSchema.parse(snapshotId),
    });
  } catch {
    throw invalidAdapter();
  }
}

export class LlmTextAdapter implements TextGenerationPort {
  readonly #binding: LlmProtocolBinding;
  readonly #dependencies: LlmAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: SafeProviderProfileV4,
    modelValue: ModelDescriptor,
    bindingValue: LlmProtocolBinding,
    dependencies: LlmAdapterDependencies,
  ) {
    try {
      const pinnedDependencies = snapshotLlmAdapterDependencies(dependencies);
      const profile = pinLlmProfile(profileValue);
      const model = pinLlmModel(modelValue);
      const binding = pinLlmBinding(bindingValue);
      assertBindingMatchesAdapterProfile(binding, profile);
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
      this.#dependencies = pinnedDependencies;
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
        PROBE_CORRELATION_ID,
        this.#model.model_id,
        "configure",
        false,
      );
    }
    try {
      this.#assertSelection(request);
      const deadlineAtMs = this.#deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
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

  stream(
    requestValue: TextGenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TextGenerationStreamEvent> {
    return this.#stream(requestValue, signal);
  }

  async *#stream(
    requestValue: TextGenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TextGenerationStreamEvent> {
    let request: TextGenerationRequest;
    try {
      request = pinLlmTextRequest(requestValue);
      this.#assertSelection(request);
    } catch (value) {
      if (value instanceof ProviderOperationError) throw value;
      throw this.#failure(
        "CONFIG_INVALID",
        PROBE_CORRELATION_ID,
        this.#model.model_id,
        "configure",
        false,
      );
    }
    if (
      llmStreamingDialect(this.#binding) === undefined ||
      this.#dependencies.http.consumeStream === undefined
    ) {
      yield {
        result: await this.generate(request, signal),
        type: "response.completed",
      };
      return;
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) controller.abort();
    const queue = new AsyncEventQueue<TextGenerationStreamEvent>();
    const producer = this.#produceStream(request, controller.signal, queue)
      .catch((value: unknown) => {
        queue.fail(this.#remapStopFailure(
          value,
          request.correlation_id,
          request.selection.model_id,
        ));
      });
    try {
      for await (const event of queue) yield event;
      await producer;
    } finally {
      signal.removeEventListener("abort", onAbort);
      controller.abort();
      await producer.catch(() => undefined);
    }
  }

  async #produceStream(
    request: TextGenerationRequest,
    signal: AbortSignal,
    queue: AsyncEventQueue<TextGenerationStreamEvent>,
  ): Promise<void> {
    try {
      const deadlineAtMs = this.#deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
      const result = await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => this.#streamAttempt(request, signal, deadlineAtMs, (event) => {
          queue.push(textGenerationStreamEventSchema.parse(event));
        }),
      );
      queue.push(textGenerationStreamEventSchema.parse({
        result,
        type: "response.completed",
      }));
      queue.close();
    } catch (value) {
      queue.fail(value);
    }
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    const modelId = this.#profile.models[0]?.model_id ?? this.#model.model_id;
    try {
      if (this.#binding.models_path === null) {
        throw this.#failure(
          "CONFIG_INVALID",
          PROBE_CORRELATION_ID,
          modelId,
          "configure",
          false,
        );
      }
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

  async refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    const modelId = this.#profile.models[0]?.model_id ?? this.#model.model_id;
    try {
      if (this.#binding.models_path === null) {
        throw this.#failure(
          "CONFIG_INVALID",
          PROBE_CORRELATION_ID,
          modelId,
          "configure",
          false,
        );
      }
      const deadlineAtMs = this.#deadlineAtMs(PROBE_CORRELATION_ID, modelId);
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock: this.#dependencies.clock,
          operation: () => this.#modelCatalogAttempt(signal, deadlineAtMs),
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
      !textJsonExecutionAllowed(this.#profile, this.#model, request)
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
    let input: ProviderHttpRequestInput;
    try {
      input = buildLlmChatRequest(
        this.#binding,
        this.#profile,
        request,
        { deadline_at_ms: deadlineAtMs, now_ms: this.#dependencies.clock.now() },
      );
    } catch {
      throw this.#failure(
        "CONFIG_INVALID",
        request.correlation_id,
        request.selection.model_id,
        "configure",
        false,
      );
    }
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
      throw this.#outputInvalid(request.correlation_id, request.selection.model_id);
    }
    if (isContextWindowRejection(metadata.status, transportResponse)) {
      throw new ProviderOperationError(createProviderFailure({
        ...this.#failure("UPSTREAM_REJECTED", request.correlation_id, request.selection.model_id, "submit", false).failure,
        detail: "context_window_exceeded",
      }));
    }
    this.#throwForStatus(metadata, request.correlation_id, request.selection.model_id);
    let response: ProviderHttpResponse;
    try {
      response = snapshotLlmHttpResponse(transportResponse);
    } catch {
      throw this.#outputInvalid(request.correlation_id, request.selection.model_id);
    }
    try {
      return parseLlmChatResponse(this.#binding, this.#profile, request, response);
    } catch (error) {
      throw this.#outputInvalid(request.correlation_id, request.selection.model_id,error);
    }
  }

  async #streamAttempt(
    request: TextGenerationRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
    emit: (event: TextGenerationStreamEvent) => void,
  ): Promise<TextGenerationResult> {
    let input: ProviderHttpRequestInput;
    try {
      input = buildLlmChatStreamRequest(
        this.#binding,
        this.#profile,
        request,
        { deadline_at_ms: deadlineAtMs, now_ms: this.#dependencies.clock.now() },
      );
    } catch {
      throw this.#failure(
        "CONFIG_INVALID",
        request.correlation_id,
        request.selection.model_id,
        "configure",
        false,
      );
    }
    let sequence = 0;
    let content = "";
    return await this.#consumeStream(
      input,
      signal,
      request.correlation_id,
      request.selection.model_id,
      async (transportResponse) => {
        let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
        try {
          metadata = snapshotLlmHttpResponseMetadata({
            body: new Uint8Array(),
            headers: transportResponse.headers,
            status: transportResponse.status,
          });
        } catch {
          throw this.#outputInvalid(request.correlation_id, request.selection.model_id);
        }
        this.#throwForStatus(metadata, request.correlation_id, request.selection.model_id);
        let usage: TextGenerationResult["usage"];
        let completed = false;
        try {
          for await (const event of decodeOpenAiChatCompletionSse(
            transportResponse.body,
            signal,
          )) {
            if (event.type === "content.delta") {
              content += event.content;
              emit({ sequence, text: event.content, type: "text.delta" });
              sequence += 1;
            } else {
              completed = true;
              usage = event.usage;
            }
          }
          if (!completed) throw new TypeError("Missing stream completion");
          return parseLlmChatResponse(
            this.#binding,
            this.#profile,
            request,
            {
              body: new TextEncoder().encode(JSON.stringify({
                choices: [{
                  finish_reason: "stop",
                  index: 0,
                  message: { content, role: "assistant" },
                }],
                model: this.#model.model_id,
                ...(usage === undefined ? {} : {
                  usage: {
                    completion_tokens: usage.output_tokens,
                    prompt_tokens: usage.input_tokens,
                    total_tokens: usage.total_tokens,
                  },
                }),
              })),
              headers: transportResponse.headers,
              status: transportResponse.status,
            },
            null,
          );
        } catch (value) {
          if (value instanceof ProviderOperationError) throw value;
          if (signal.aborted) {
            throw this.#failure(
              "CANCELLED",
              request.correlation_id,
              request.selection.model_id,
              "cancel",
              false,
            );
          }
          throw this.#outputInvalid(request.correlation_id, request.selection.model_id,value);
        }
      },
    );
  }

  async #probeAttempt(signal: AbortSignal, deadlineAtMs: number): Promise<void> {
    const models = await this.#modelCatalogAttempt(signal, deadlineAtMs);
    const ids = new Set(models.map(({ model_id }) => model_id));
    const missing = this.#profile.models.find(({ model_id: current }) => !ids.has(current));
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

  async #modelCatalogAttempt(
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<readonly ModelDescriptor[]> {
    const modelId = this.#profile.models[0]?.model_id ?? this.#model.model_id;
    const request: TextGenerationRequest = {
      correlation_id: PROBE_CORRELATION_ID,
      max_output_tokens: 1,
      prompt: "connection probe",
      response_format: "text",
      selection: {
        model_id: modelId,
        profile_id: this.#profile.profile_id,
        provider_id: this.#profile.provider_id,
      },
      task_id: PROBE_TASK_ID,
      temperature: 0,
    };
    let input: ProviderHttpRequestInput;
    try {
      input = buildLlmModelsRequest(
        this.#binding,
        this.#profile,
        request,
        { deadline_at_ms: deadlineAtMs, now_ms: this.#dependencies.clock.now() },
      );
    } catch {
      throw this.#failure(
        "CONFIG_INVALID",
        PROBE_CORRELATION_ID,
        modelId,
        "configure",
        false,
      );
    }
    const transportResponse = await this.#request(
      input,
      signal,
      PROBE_CORRELATION_ID,
      modelId,
    );
    let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
    try {
      metadata = snapshotLlmHttpResponseMetadata(transportResponse);
    } catch {
      throw this.#outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    this.#throwForStatus(metadata, PROBE_CORRELATION_ID, modelId);
    let response: ProviderHttpResponse;
    try {
      response = snapshotLlmHttpResponse(transportResponse);
    } catch {
      throw this.#outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    let parsed: ReturnType<typeof openAiModelsListSchema.parse>;
    try {
      parsed = openAiModelsListSchema.parse(parseBoundedProviderJson(response.body));
    } catch {
      throw this.#outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    const ids = [...new Set(parsed.data.flatMap(({ id }) => {
      const candidate = modelIdSchema.safeParse(id);
      return candidate.success && !isUnsupportedModelCatalogId(candidate.data) ? [candidate.data] : [];
    }))].sort();
    const canonical = this.#profile.models[0];
    if (canonical === undefined || ids.length === 0) {
      throw this.#outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    const { capability_observations: _observations, context_window_tokens: _context, reasoning_capability: _reasoning, ...catalogHints } = canonical;
    const configuredModels = new Map(this.#profile.models.map(model => [model.model_id, model]));
    return Object.freeze(ids.map((id) => {
      const configured = configuredModels.get(id);
      return Object.freeze({
        ...catalogHints,
        model_id: id,
        ...(configured?.context_window_tokens === undefined ? {} : { context_window_tokens: configured.context_window_tokens }),
        ...(configured?.reasoning_capability === undefined ? {} : { reasoning_capability: configured.reasoning_capability }),
      });
    }));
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

  async #consumeStream<T>(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
    correlationId: string,
    modelId: string,
    consumer: (response: ProviderHttpStreamResponse) => Promise<T>,
  ): Promise<T> {
    try {
      if (this.#dependencies.http.consumeStream === undefined) {
        throw this.#failure(
          "CAPABILITY_UNAVAILABLE",
          correlationId,
          modelId,
          "configure",
          false,
        );
      }
      return await this.#dependencies.http.consumeStream(input, signal, consumer);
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

  #isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
  }
}

class AsyncEventQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  readonly #items: T[] = [];
  readonly #waiters: Array<{
    reject(reason: unknown): void;
    resolve(result: IteratorResult<T>): void;
  }> = [];
  #closed = false;
  #failure: unknown;

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this;
  }

  next(): Promise<IteratorResult<T>> {
    const item = this.#items.shift();
    if (item !== undefined) return Promise.resolve({ done: false, value: item });
    if (this.#failure !== undefined) return Promise.reject(this.#failure);
    if (this.#closed) return Promise.resolve({ done: true, value: undefined });
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      this.#waiters.push({ reject, resolve });
    });
  }

  push(item: T): void {
    if (this.#closed || this.#failure !== undefined) return;
    const waiter = this.#waiters.shift();
    if (waiter === undefined) this.#items.push(item);
    else waiter.resolve({ done: false, value: item });
  }

  close(): void {
    if (this.#closed || this.#failure !== undefined) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  fail(reason: unknown): void {
    if (this.#closed || this.#failure !== undefined) return;
    this.#failure = reason;
    for (const waiter of this.#waiters.splice(0)) waiter.reject(reason);
  }
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw invalidAdapter();
  }
  return descriptor.value;
}

function isProviderClock(value: unknown): value is ProviderSemaphoreClock {
  return value !== null &&
    typeof value === "object" &&
    hasDataMethod(value, "now") &&
    hasDataMethod(value, "setTimeout") &&
    hasDataMethod(value, "clearTimeout");
}

function isProviderHttp(
  value: unknown,
): value is Pick<ProviderHttpTransport, "request"> {
  return value !== null && typeof value === "object" && hasDataMethod(value, "request");
}

function hasDataMethod(value: object, name: string): boolean {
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

function invalidAdapter(): TypeError {
  return new TypeError("LLM adapter configuration is invalid");
}
