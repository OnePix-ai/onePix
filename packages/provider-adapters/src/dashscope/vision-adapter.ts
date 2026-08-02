import {
  modelDescriptorSchema,
  ProviderOperationError,
  safeProviderProfileSchema,
  visionAnalysisRequestSchema,
  visionAnalysisResultSchema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfile,
  type VisionAnalysisPort,
  type VisionAnalysisRequest,
  type VisionAnalysisResult,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import {
  directMediaModelBindingMatchesModel,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderMediaHttpRequest, ProviderMediaHttpTransport } from "../node/media-http-transport.js";
import { dashScopeVisionResponseSchema, parseDashScopeJsonText, parseDashScopeProviderJson } from "./schemas.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const DASH_SCOPE_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const VISION_MODEL_ID = "qwen3.5-plus-2026-02-15";
const VISION_MODEL_VERSION = "2026-02-15";
const MAX_DATA_URL_DECODED_BYTES = 20 * 1024 * 1024;
const MAX_DATA_URL_TOTAL_BYTES = 64 * 1024 * 1024;

export interface DashScopeVisionAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

export class DashScopeVisionAdapter implements VisionAnalysisPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: DashScopeVisionAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfile;

  constructor(
    profile: SafeProviderProfile,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: DashScopeVisionAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = binding;
      this.#dependencies = dependencies;
      this.#assertConfiguration();
    } catch {
      throw new TypeError("DashScope Vision adapter configuration is invalid");
    }
  }

  async analyze(untrusted: VisionAnalysisRequest, signal: AbortSignal): Promise<VisionAnalysisResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: VisionAnalysisRequest;
    try {
      request = visionAnalysisRequestSchema.parse(untrusted);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    try {
      this.#assertSelection(request);
    } catch {
      throw this.#failure("CAPABILITY_UNAVAILABLE", request.correlation_id, "configure", false);
    }
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    try {
      return await this.#dependencies.concurrency.run(
        this.#concurrencyKey(),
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
    const content = await this.#content(request, signal, deadlineAtMs);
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
      json: {
        input: { messages: [{ content, role: "user" }] },
        model: request.selection.model_id,
        parameters: {
          enable_thinking: this.#binding.parameters.parse({}).enable_thinking as boolean,
          max_tokens: request.max_output_tokens,
          result_format: "message",
          temperature: request.temperature,
        },
      },
      limits: this.#limits(deadlineAtMs, request.correlation_id),
      method: "POST",
      operation: "non-idempotent-submit",
      origin: this.#profile.endpoint.origin,
      path: DASH_SCOPE_PATH,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    }, signal, request.correlation_id);
    this.#throwForStatus(response, request.correlation_id);
    try {
      const parsed = dashScopeVisionResponseSchema.parse(parseDashScopeProviderJson(response.body));
      const text = parsed.output.choices[0]!.message.content[0]!.text;
      return visionAnalysisResultSchema.parse({
        adapter: ADAPTER,
        diagnostics: [],
        response: request.response_format === "text" ? text : parseDashScopeJsonText(text),
        response_format: request.response_format,
        ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false, "Provider output was invalid");
    }
  }

  async #content(
    request: VisionAnalysisRequest,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<Array<{ text: string } | { image: string } | { video: string }>> {
    const content: Array<{ text: string } | { image: string } | { video: string }> = [{ text: request.prompt }];
    let totalMediaBytes = 0;
    for (const input of request.inputs) {
      this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
      let resolved;
      try {
        resolved = await this.#awaitWithStop(this.#dependencies.resources.resolve({
          expected_kind: input.kind,
          resource: input.resource,
          task_id: request.task_id,
        }, signal), signal, deadlineAtMs, request.correlation_id);
      } catch (value) {
        if (value instanceof ProviderOperationError) throw value;
        if (signal.aborted) throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
      try {
        if (
          !Number.isSafeInteger(resolved.size) ||
          resolved.size <= 0 ||
          resolved.size > MAX_DATA_URL_DECODED_BYTES ||
          totalMediaBytes + resolved.size > MAX_DATA_URL_TOTAL_BYTES
        ) throw new TypeError();
        const bytes = await readGrant(resolved.grant, resolved.size, signal, deadlineAtMs, this.#dependencies.clock);
        const value = `data:${resolved.content_type};base64,${Buffer.from(bytes).toString("base64")}`;
        content.push(input.kind === "image" ? { image: value } : { video: value });
        totalMediaBytes += resolved.size;
      } catch (value) {
        if (value instanceof ProviderOperationError) throw value;
        if (signal.aborted) throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
    }
    return content;
  }

  #awaitWithStop<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    deadlineAtMs: number,
    correlationId: string,
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(this.#failure("CANCELLED", correlationId, "cancel", false));
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      return Promise.reject(this.#failure("TIMEOUT", correlationId, "connect", true));
    }
    return new Promise<T>((resolve, reject) => {
      let handle: unknown;
      let settled = false;
      const finish = (value: T | ProviderOperationError, ok: boolean) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        if (handle !== undefined) this.#dependencies.clock.clearTimeout(handle);
        if (ok) resolve(value as T);
        else reject(value);
      };
      const abort = () => finish(this.#failure("CANCELLED", correlationId, "cancel", false), false);
      signal.addEventListener("abort", abort, { once: true });
      promise.then(
        (value) => finish(value, true),
        () => finish(this.#failure("CONFIG_INVALID", correlationId, "configure", false), false),
      );
      try {
        handle = this.#dependencies.clock.setTimeout(
          () => finish(this.#failure("TIMEOUT", correlationId, "connect", true), false),
          remainingMs,
        );
        if (settled) this.#dependencies.clock.clearTimeout(handle);
        if (signal.aborted) abort();
      } catch {
        finish(this.#failure("CONFIG_INVALID", correlationId, "configure", false), false);
      }
    });
  }

  async #request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
    correlationId: string,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (value instanceof ProviderOperationError && value.failure.adapter.id === ADAPTER.id) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        throw this.#failure(transportFailureCode(value.failure.code), correlationId, "connect", value.failure.retryable);
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
    }
  }

  #throwForStatus(response: ProviderHttpResponse, correlationId: string): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) throw this.#failure("AUTHENTICATION_FAILED", correlationId, "submit", false);
    if (response.status === 403) throw this.#failure("PERMISSION_DENIED", correlationId, "submit", false);
    if (response.status === 429) throw this.#failure("RATE_LIMITED", correlationId, "submit", true, "Provider operation failed", retryAfter(response.headers["retry-after"], this.#dependencies.clock.now()));
    if (response.status >= 500 && response.status < 600) throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "submit", true);
    throw this.#failure("UPSTREAM_REJECTED", correlationId, "submit", false);
  }

  #assertConfiguration(): void {
    if (
      this.#profile.adapter.id !== ADAPTER.id ||
      this.#profile.adapter.version !== ADAPTER.version ||
      this.#profile.provider_id !== "dashscope" ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== ADAPTER.id ||
      this.#model.adapter.version !== ADAPTER.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.model_id !== VISION_MODEL_ID ||
      this.#model.version !== VISION_MODEL_VERSION ||
      !this.#model.capabilities.includes("vision") ||
      !directMediaModelBindingMatchesModel(this.#binding, this.#model) ||
      this.#binding.protocol.capability !== "vision" ||
      this.#binding.protocol.operation !== "dashscope-vision" ||
      this.#binding.protocol.output_policy !== "none" ||
      this.#binding.protocol.submission !== "synchronous" ||
      this.#binding.protocol.supports_cancel ||
      this.#binding.protocol.protocol !== "dashscope-vl-sync" ||
      !this.#profile.models.some((model) => canonicalProviderJson(model) === canonicalProviderJson(this.#model))
    ) throw new TypeError();
    const defaults = this.#binding.parameters.parse({});
    if (Object.keys(defaults).length !== 1 || typeof defaults.enable_thinking !== "boolean") throw new TypeError();
  }

  #assertSelection(request: VisionAnalysisRequest): void {
    if (
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id ||
      request.response_format === "json" && (!this.#model.verified || !this.#model.output_modalities.includes("json"))
    ) throw new TypeError();
  }

  #limits(deadlineAtMs: number, correlationId: string) {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
    return {
      connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
      first_byte_timeout_ms: Math.min(this.#profile.limits.first_byte_timeout_ms, remainingMs),
      idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
      total_timeout_ms: remainingMs,
    };
  }

  #deadlineAtMs(correlationId: string): number {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    return deadlineAtMs;
  }

  #throwIfStopped(signal: AbortSignal, deadlineAtMs: number, correlationId: string): void {
    if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
    if (this.#dependencies.clock.now() >= deadlineAtMs) throw this.#failure("TIMEOUT", correlationId, "connect", true);
  }

  #failure(code: ProviderFailureCode, correlationId: string, phase: "cancel" | "configure" | "connect" | "decode" | "submit", retryable: boolean, detail = "Provider operation failed", retryAfterMs?: number): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: ADAPTER, code, correlation_id: correlationId, detail, model_id: this.#model.model_id,
      phase, provider_id: this.#profile.provider_id, retryable,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    }));
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (value instanceof ProviderOperationError && value.failure.adapter.id === ADAPTER.id && value.failure.adapter.version === ADAPTER.version) return value;
    if (value instanceof ProviderOperationError && value.failure.adapter.id === CORE_ADAPTER.id && value.failure.provider_id === CORE_PROVIDER_ID) {
      return this.#failure(value.failure.code === "CANCELLED" ? "CANCELLED" : "TIMEOUT", correlationId, value.failure.code === "CANCELLED" ? "cancel" : "connect", value.failure.code !== "CANCELLED");
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }

  #concurrencyKey(): `${ProviderSnapshotId}:${string}:vision` { return `${this.#dependencies.snapshot_id}:${this.#profile.provider_id}:vision`; }
}

async function readGrant(grant: { readonly byte_length: number; open(signal: AbortSignal): AsyncIterable<Uint8Array> }, size: number, signal: AbortSignal, deadlineAtMs: number, clock: ProviderSemaphoreClock): Promise<Uint8Array> {
  if (!Number.isSafeInteger(size) || size <= 0 || size !== grant.byte_length) throw new TypeError();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of grant.open(signal)) {
    if (signal.aborted || clock.now() >= deadlineAtMs || !(chunk instanceof Uint8Array)) throw new TypeError();
    total += chunk.byteLength;
    if (total > size) throw new TypeError();
    chunks.push(new Uint8Array(chunk));
  }
  if (total !== size) throw new TypeError();
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function safeCorrelationId(value: unknown): string {
  const candidate = value !== null && typeof value === "object" ? (value as { correlation_id?: unknown }).correlation_id : undefined;
  return typeof candidate === "string" && /^correlation_[a-z0-9]{26}$/u.test(candidate) ? candidate : FALLBACK_CORRELATION_ID;
}

function createAbortableSleeper(clock: ProviderSemaphoreClock): { sleep(delayMs: number, signal: AbortSignal): Promise<void> } {
  return { sleep(delayMs, signal) {
    if (signal.aborted) return Promise.reject(new Error());
    return new Promise((resolve, reject) => {
      let handle: unknown;
      let settled = false;
      const finish = (ok: boolean) => { if (settled) return; settled = true; signal.removeEventListener("abort", abort); if (handle !== undefined) clock.clearTimeout(handle); ok ? resolve() : reject(new Error()); };
      const abort = () => finish(false);
      signal.addEventListener("abort", abort, { once: true });
      try { handle = clock.setTimeout(() => finish(true), delayMs); } catch { finish(false); }
    });
  } };
}

function retryAfter(value: string | undefined, _now: number): number | undefined {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,14})$/u.test(value)) return undefined;
  const result = Number(value) * 1_000;
  return Number.isSafeInteger(result) ? result : undefined;
}

function transportFailureCode(code: ProviderFailureCode): ProviderFailureCode {
  switch (code) {
    case "AUTHENTICATION_FAILED": case "CANCELLED": case "CONFIG_INVALID": case "NETWORK_UNAVAILABLE": case "TIMEOUT": case "UPSTREAM_REJECTED": return code;
    default: return "UPSTREAM_UNAVAILABLE";
  }
}
