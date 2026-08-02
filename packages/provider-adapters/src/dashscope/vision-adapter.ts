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
  type DirectMediaResolvedResource,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import {
  MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import { dashScopeVisionResponseSchema, parseDashScopeJsonText, parseDashScopeProviderJson } from "./schemas.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const DASH_SCOPE_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const VISION_MODEL_ID = "qwen3.5-plus-2026-02-15";
const VISION_MODEL_VERSION = "2026-02-15";

export interface DashScopeVisionAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderMediaHttpTransport;
  readonly resources: DirectMediaResourceResolver;
  readonly snapshot_id: ProviderSnapshotId;
}

type DashScopeVisionParameters = {
  enable_thinking: boolean;
  max_tokens: number;
  result_format: "message";
  temperature: number;
};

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
    const parameters = this.#parameters(request);
    const content = await this.#content(request, parameters, signal, deadlineAtMs);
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
        parameters,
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
    parameters: DashScopeVisionParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<Array<{ text: string } | { image: string } | { video: string }>> {
    const resolvedInputs: Array<{ kind: "image" | "video"; resolved: DirectMediaResolvedResource }> = [];
    let content: Array<{ text: string } | { image: string } | { video: string }> = [{ text: request.prompt }];
    for (const input of request.inputs) {
      this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
      try {
        const resolved = await this.#withStop(
          (childSignal) => this.#dependencies.resources.resolve({
            expected_kind: input.kind,
            resource: input.resource,
            task_id: request.task_id,
          }, childSignal),
          signal,
          deadlineAtMs,
        );
        if (!matchesResource(input.kind, resolved)) throw new TypeError();
        resolvedInputs.push({ kind: input.kind, resolved });
        content = [
          { text: request.prompt },
          ...resolvedInputs.map(({ kind }) => kind === "image" ? { image: "" } : { video: "" }),
        ];
        if (!fitsJsonBudget(request, parameters, content, resolvedInputs)) {
          throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
        }
      } catch (value) {
        if (value instanceof MediaStopError) throw this.#stopFailure(value, request.correlation_id);
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
    }

    for (let index = 0; index < resolvedInputs.length; index += 1) {
      const input = resolvedInputs[index]!;
      try {
        const bytes = await readGrant(
          input.resolved.grant,
          input.resolved.size,
          signal,
          deadlineAtMs,
          this.#dependencies.clock,
        );
        const value = `data:${input.resolved.content_type};base64,${Buffer.from(bytes).toString("base64")}`;
        content[index + 1] = input.kind === "image" ? { image: value } : { video: value };
      } catch (value) {
        if (value instanceof MediaStopError) throw this.#stopFailure(value, request.correlation_id);
        throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
      }
    }
    return content;
  }

  async #withStop<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<T> {
    const scope = createMediaStopScope(signal, deadlineAtMs, this.#dependencies.clock);
    try {
      return await raceWithMediaStop(scope, () => operation(scope.signal));
    } finally {
      scope.cleanup();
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

  #parameters(request: VisionAnalysisRequest): DashScopeVisionParameters {
    const defaults = this.#binding.parameters.parse({});
    return {
      enable_thinking: defaults.enable_thinking as boolean,
      max_tokens: request.max_output_tokens,
      result_format: "message",
      temperature: request.temperature,
    };
  }

  #stopFailure(error: MediaStopError, correlationId: string): ProviderOperationError {
    return this.#failure(
      error.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
      correlationId,
      error.reason === "cancel" ? "cancel" : "connect",
      error.reason !== "cancel",
    );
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

class MediaStopError extends Error {
  readonly reason: "cancel" | "timeout";

  constructor(reason: "cancel" | "timeout") {
    super("Direct media operation stopped");
    this.reason = reason;
  }
}

function matchesResource(kind: "image" | "video", resource: DirectMediaResolvedResource): boolean {
  const grant = resource.grant;
  return (
    Number.isSafeInteger(resource.size) &&
    resource.size > 0 &&
    resource.size <= MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES &&
    resource.size === grant.byte_length &&
    resource.content_type === grant.content_type &&
    resource.filename === grant.filename &&
    (kind === "image" ? IMAGE_MIME_TYPES.has(resource.content_type) : VIDEO_MIME_TYPES.has(resource.content_type))
  );
}

function fitsJsonBudget(
  request: VisionAnalysisRequest,
  parameters: DashScopeVisionParameters,
  content: readonly ({ text: string } | { image: string } | { video: string })[],
  resolvedInputs: readonly { readonly kind: "image" | "video"; readonly resolved: DirectMediaResolvedResource }[],
): boolean {
  try {
    let byteLength = new TextEncoder().encode(canonicalProviderJson({
      input: { messages: [{ content, role: "user" }] },
      model: request.selection.model_id,
      parameters,
    })).byteLength;
    for (const { resolved } of resolvedInputs) {
      const base64Length = Math.ceil(resolved.size / 3) * 4;
      const dataUrlLength = "data:".length + resolved.content_type.length + ";base64,".length + base64Length;
      byteLength += dataUrlLength;
      if (!Number.isSafeInteger(byteLength) || byteLength > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readGrant(
  grant: DirectMediaResolvedResource["grant"],
  size: number,
  signal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(size) || size <= 0 || size !== grant.byte_length) throw new TypeError();
  const scope = createMediaStopScope(signal, deadlineAtMs, clock);
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let completed = false;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const iterable = await raceWithMediaStop(scope, () => grant.open(scope.signal));
    iterator = await raceWithMediaStop(scope, () => iterable[Symbol.asyncIterator]());
    if (iterator === null || typeof iterator !== "object" || typeof iterator.next !== "function") throw new TypeError();
    while (true) {
      const next = await raceWithMediaStop(scope, () => iterator!.next());
      if (next === null || typeof next !== "object" || typeof next.done !== "boolean") throw new TypeError();
      if (next.done) {
        completed = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) throw new TypeError();
      total += next.value.byteLength;
      if (total > size) throw new TypeError();
      chunks.push(new Uint8Array(next.value));
    }
    if (total !== size) throw new TypeError();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally {
    if (!completed && iterator !== undefined) {
      try {
        const iteratorReturn = iterator.return;
        if (typeof iteratorReturn === "function") {
          void Promise.resolve().then(() => iteratorReturn.call(iterator)).catch(() => undefined);
        }
      } catch {
        // Iterator cleanup is best effort and cannot alter the primary outcome.
      }
    }
    scope.cleanup();
  }
}

function createMediaStopScope(
  parentSignal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
): {
  cleanup(): void;
  readonly signal: AbortSignal;
  readonly stop: Promise<never>;
  stopError(): MediaStopError | undefined;
} {
  const controller = new AbortController();
  let rejectStop!: (reason: MediaStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let reason: "cancel" | "timeout" | undefined;
  let stopError: MediaStopError | undefined;
  let timer: unknown;
  const finish = (next: "cancel" | "timeout") => {
    if (reason !== undefined) return;
    reason = next;
    stopError = new MediaStopError(next);
    rejectStop(stopError);
    controller.abort();
  };
  const abort = () => finish("cancel");
  parentSignal.addEventListener("abort", abort, { once: true });
  const remainingMs = deadlineAtMs - clock.now();
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) finish("timeout");
  else {
    try { timer = clock.setTimeout(() => finish("timeout"), remainingMs); }
    catch { finish("timeout"); }
  }
  if (parentSignal.aborted) abort();
  return {
    signal: controller.signal,
    stop,
    stopError: () => stopError,
    cleanup() {
      parentSignal.removeEventListener("abort", abort);
      if (timer !== undefined) clock.clearTimeout(timer);
    },
  };
}

function raceWithMediaStop<T>(
  scope: ReturnType<typeof createMediaStopScope>,
  operation: () => T | Promise<T>,
): Promise<T> {
  return Promise.race([
    scope.stop,
    Promise.resolve().then(() => {
      const stopError = scope.stopError();
      if (stopError !== undefined) throw stopError;
      return operation();
    }),
  ]);
}

const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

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
