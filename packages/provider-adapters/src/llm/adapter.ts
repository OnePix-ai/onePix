import { isContextWindowRejection } from "./context-window-rejection.js";
import { resolveModelCapability, textJsonExecutionAllowed } from "../capabilities/evidence.js";
import {
  MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES,
  ProviderOperationError,
  TextGenerationImagesUnavailableError,
  textGenerationStreamEventSchema,
  type GenerationResourceRef,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationImageRequest,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextGenerationResult,
  type TextGenerationStreamEvent,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import {
  DirectMediaDataUrlStopError,
  prepareDirectMediaDataUrls,
  type DirectMediaResourceResolver,
} from "../direct-media/index.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpStreamResponse,
} from "../http/contracts.js";
import {
  llmStreamingDialect,
  supportsLlmImageInput,
  type LlmProtocolBinding,
} from "./binding.js";
import {
  assertBindingMatchesAdapterProfile,
  buildLlmChatRequest,
  buildLlmChatStreamRequest,
  buildLlmImageChatRequest,
} from "./request.js";
import {
  parseLlmChatResponse,
  snapshotLlmHttpResponse,
  snapshotLlmHttpResponseMetadata,
} from "./response.js";
import { LlmModelCatalogClient } from "./model-catalog.js";
import {
  createAbortableSleeper,
  invalidAdapter,
  LlmProviderOperations,
  PROBE_CORRELATION_ID,
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "./operations.js";
import { decodeOpenAiChatCompletionSse } from "./sse.js";
import {
  pinLlmBinding,
  pinLlmModel,
  pinLlmProfile,
  pinLlmTextImageRequest,
  pinLlmTextRequest,
} from "./runtime-snapshot.js";

export {
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "./operations.js";

export class LlmTextAdapter implements TextGenerationPort {
  declare readonly generateWithImages?: NonNullable<TextGenerationPort["generateWithImages"]>;
  readonly #binding: LlmProtocolBinding;
  readonly #dependencies: LlmAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #operations: LlmProviderOperations;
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
      this.#operations = new LlmProviderOperations(profile, pinnedDependencies);
      const resources = pinnedDependencies.resources;
      if (resources !== undefined && supportsLlmImageInput(binding) &&
          model.catalog_status !== "pending" && model.capabilities.includes("text")) {
        const vision = resolveModelCapability(profile, model, "vision");
        if (vision === "supported" || vision === "unknown" && model.verified && model.input_modalities.includes("image")) {
          this.generateWithImages = (request, signal) => this.#generateWithImages(request, resources, signal);
        }
      }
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
      throw this.#operations.failure(
        "CONFIG_INVALID",
        PROBE_CORRELATION_ID,
        this.#model.model_id,
        "configure",
        false,
      );
    }
    return this.#generate(request, signal);
  }

  async #generateWithImages(
    requestValue: TextGenerationImageRequest,
    resources: DirectMediaResourceResolver,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    let pinned: TextGenerationImageRequest;
    try {
      pinned = pinLlmTextImageRequest(requestValue);
    } catch {
      throw new TextGenerationImagesUnavailableError();
    }
    const { images, ...request } = pinned;
    return this.#generate(request, signal, { images, resources });
  }

  async #generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
    inline?: { images: readonly GenerationResourceRef[]; resources: DirectMediaResourceResolver },
  ): Promise<TextGenerationResult> {
    try {
      this.#assertSelection(request);
      const deadlineAtMs = this.#operations.deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
      return await this.#dependencies.concurrency.run(
        this.#operations.concurrencyKey(),
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        async () => {
          const prepared = inline === undefined ? undefined : await this.#prepareImageRequest(
            request,
            inline.images,
            inline.resources,
            signal,
            deadlineAtMs,
          );
          return executeProviderOperation({
            clock: this.#dependencies.clock,
            operation: () => this.#generateAttempt(request, signal, deadlineAtMs, prepared),
            policy: {
              deadline_at_ms: deadlineAtMs,
              initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
              max_attempts: this.#profile.limits.max_attempts,
              max_delay_ms: this.#profile.limits.retry_max_delay_ms,
            },
            semantics: "non-idempotent-submit",
            signal,
            sleeper: createAbortableSleeper(this.#dependencies.clock),
          });
        },
      );
    } catch (value) {
      throw this.#operations.remapStopFailure(
        value,
        request.correlation_id,
        request.selection.model_id,
      );
    }
  }

  async #prepareImageRequest(
    request: TextGenerationRequest,
    images: readonly GenerationResourceRef[],
    resources: DirectMediaResourceResolver,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<ProviderHttpRequestInput> {
    let urls: readonly string[];
    try {
      urls = await prepareDirectMediaDataUrls({
        build_json: data => ({ prompt: request.prompt, images: [...data] }),
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: images.map(resource => ({ expected_kind: "image", resource })),
        max_total_decoded_bytes: MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES,
        resources,
        signal,
        task_id: request.task_id,
      });
    } catch (error) {
      if (signal.aborted || error instanceof DirectMediaDataUrlStopError && error.reason === "cancel") {
        throw this.#operations.failure("CANCELLED", request.correlation_id, request.selection.model_id, "cancel", false);
      }
      if (error instanceof DirectMediaDataUrlStopError) {
        throw this.#operations.failure("TIMEOUT", request.correlation_id, request.selection.model_id, "connect", true);
      }
      throw new TextGenerationImagesUnavailableError();
    }
    try {
      return buildLlmImageChatRequest(this.#binding, this.#profile, request,
        { deadline_at_ms: deadlineAtMs, now_ms: this.#dependencies.clock.now() }, urls);
    } catch (error) {
      if (error instanceof TextGenerationImagesUnavailableError) throw error;
      throw this.#operations.failure("CONFIG_INVALID", request.correlation_id, request.selection.model_id, "configure", false);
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
      throw this.#operations.failure(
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
        queue.fail(this.#operations.remapStopFailure(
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
      const deadlineAtMs = this.#operations.deadlineAtMs(
        request.correlation_id,
        request.selection.model_id,
      );
      const result = await this.#dependencies.concurrency.run(
        this.#operations.concurrencyKey(),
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

  testConnection(signal: AbortSignal): Promise<void> {
    return new LlmModelCatalogClient(this.#profile, this.#binding, this.#dependencies)
      .testConnection(signal);
  }

  refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    return new LlmModelCatalogClient(this.#profile, this.#binding, this.#dependencies)
      .refreshModels(signal);
  }

  #assertSelection(request: TextGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      this.#model.provider_id !== this.#profile.provider_id ||
      !this.#model.capabilities.includes("text")
    ) {
      throw this.#operations.failure(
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
      throw this.#operations.failure(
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
    prepared?: ProviderHttpRequestInput,
  ): Promise<TextGenerationResult> {
    let input: ProviderHttpRequestInput;
    try {
      input = prepared ?? buildLlmChatRequest(
        this.#binding,
        this.#profile,
        request,
        { deadline_at_ms: deadlineAtMs, now_ms: this.#dependencies.clock.now() },
      );
    } catch {
      throw this.#operations.failure(
        "CONFIG_INVALID",
        request.correlation_id,
        request.selection.model_id,
        "configure",
        false,
      );
    }
    const transportResponse = await this.#operations.request(
      input,
      signal,
      request.correlation_id,
      request.selection.model_id,
    );
    let metadata: Readonly<Pick<ProviderHttpResponse, "headers" | "status">>;
    try {
      metadata = snapshotLlmHttpResponseMetadata(transportResponse);
    } catch {
      throw this.#operations.outputInvalid(request.correlation_id, request.selection.model_id);
    }
    if (isContextWindowRejection(metadata.status, transportResponse)) {
      throw new ProviderOperationError(createProviderFailure({
        ...this.#operations.failure("UPSTREAM_REJECTED", request.correlation_id, request.selection.model_id, "submit", false).failure,
        detail: "context_window_exceeded",
      }));
    }
    this.#operations.throwForStatus(metadata, request.correlation_id, request.selection.model_id);
    let response: ProviderHttpResponse;
    try {
      response = snapshotLlmHttpResponse(transportResponse);
    } catch {
      throw this.#operations.outputInvalid(request.correlation_id, request.selection.model_id);
    }
    try {
      return parseLlmChatResponse(this.#binding, this.#profile, request, response);
    } catch (error) {
      throw this.#operations.outputInvalid(request.correlation_id, request.selection.model_id,error);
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
      throw this.#operations.failure(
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
          throw this.#operations.outputInvalid(request.correlation_id, request.selection.model_id);
        }
        this.#operations.throwForStatus(metadata, request.correlation_id, request.selection.model_id);
        let reportedModel: string | undefined;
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
              reportedModel = event.reported_model_id;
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
                model: reportedModel,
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
            throw this.#operations.failure(
              "CANCELLED",
              request.correlation_id,
              request.selection.model_id,
              "cancel",
              false,
            );
          }
          throw this.#operations.outputInvalid(request.correlation_id, request.selection.model_id,value);
        }
      },
    );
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
        throw this.#operations.failure(
          "CAPABILITY_UNAVAILABLE",
          correlationId,
          modelId,
          "configure",
          false,
        );
      }
      return await this.#dependencies.http.consumeStream(input, signal, consumer);
    } catch (value) {
      if (this.#operations.isAdapterFailure(value)) throw value;
      if (signal.aborted) {
        throw this.#operations.failure("CANCELLED", correlationId, modelId, "cancel", false);
      }
      if (value instanceof ProviderOperationError) {
        throw this.#operations.transportFailure(value, correlationId, modelId);
      }
      throw this.#operations.failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        modelId,
        "connect",
        true,
      );
    }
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
