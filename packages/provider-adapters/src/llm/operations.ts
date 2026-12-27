import {
  MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES,
  providerSnapshotIdSchema,
  providerLocalConfigurationIssueSchema,
  ProviderOperationError,
  TextGenerationImagesUnavailableError,
  type GenerationResourceRef,
  type ProviderFailureCode,
  type ProviderRateLimitDiagnosticV1,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import { readTextOutputDiagnostic } from "../core/text-output-diagnostic.js";
import {
  DirectMediaDataUrlStopError,
  prepareDirectMediaDataUrls,
  type DirectMediaResourceResolver,
} from "../direct-media/index.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type { ProviderHttpRequestInput, ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import { singleHeader } from "./rate-limit.js";
import type { snapshotLlmHttpResponseMetadata } from "./response.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
export const PROBE_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface LlmAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: Pick<ProviderHttpTransport, "request"> &
    Partial<Pick<ProviderHttpTransport, "consumeStream">>;
  readonly snapshot_id: ProviderSnapshotId;
  readonly resources?: DirectMediaResourceResolver;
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
      keys.some((key) =>
        typeof key !== "string" ||
        (key !== "resources" && !expected.some((name) => name === key))
      )
    ) {
      throw invalidAdapter();
    }
    const clock = ownEnumerableData(value, "clock");
    const concurrency = ownEnumerableData(value, "concurrency");
    const http = ownEnumerableData(value, "http");
    const snapshotId = ownEnumerableData(value, "snapshot_id");
    const resources = keys.includes("resources") ? ownEnumerableData(value, "resources") : undefined;
    if (
      !isProviderClock(clock) ||
      !(concurrency instanceof ProviderConcurrencyRegistry) ||
      !isProviderHttp(http) ||
      (resources !== undefined && !isDirectMediaResourceResolver(resources))
    ) {
      throw invalidAdapter();
    }
    return Object.freeze({
      clock,
      concurrency,
      http,
      ...(resources === undefined ? {} : { resources }),
      snapshot_id: providerSnapshotIdSchema.parse(snapshotId),
    });
  } catch {
    throw invalidAdapter();
  }
}

export class LlmProviderOperations {
  readonly #profile: SafeProviderProfileV4;
  readonly #dependencies: LlmAdapterDependencies;

  constructor(profile: SafeProviderProfileV4, dependencies: LlmAdapterDependencies) {
    this.#profile = profile;
    this.#dependencies = dependencies;
  }

  async prepareChatImages(
    request: TextGenerationRequest,
    images: readonly GenerationResourceRef[],
    resources: DirectMediaResourceResolver,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<readonly string[]> {
    try {
      return await prepareDirectMediaDataUrls({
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
        throw this.failure("CANCELLED", request.correlation_id, request.selection.model_id, "cancel", false);
      }
      if (error instanceof DirectMediaDataUrlStopError) {
        throw this.failure("TIMEOUT", request.correlation_id, request.selection.model_id, "connect", true);
      }
      throw new TextGenerationImagesUnavailableError();
    }
  }

  async request(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
    correlationId: string,
    modelId: string | undefined,
  ): Promise<ProviderHttpResponse> {
    try {
      return await this.#dependencies.http.request(input, signal);
    } catch (value) {
      if (this.isAdapterFailure(value)) throw value;
      if (signal.aborted) {
        throw this.failure("CANCELLED", correlationId, modelId, "cancel", false);
      }
      if (value instanceof ProviderOperationError) {
        throw this.transportFailure(value, correlationId, modelId);
      }
      throw this.failure(
        "UPSTREAM_UNAVAILABLE",
        correlationId,
        modelId,
        "connect",
        true,
      );
    }
  }

  transportFailure(error: ProviderOperationError, correlationId: string, modelId: string | undefined): ProviderOperationError {
    const code = transportFailureCode(error.failure.code);
    const issue = code === "CONFIG_INVALID" ? providerLocalConfigurationIssueSchema.safeParse(error.failure.detail) : undefined;
    return this.failure(code, correlationId, modelId, code === "CANCELLED" ? "cancel" : "connect",
      error.failure.retryable, { detail: issue?.success ? issue.data : "Provider operation failed" });
  }

  throwForStatus(
    response: ReturnType<typeof snapshotLlmHttpResponseMetadata>,
    correlationId: string,
    modelId: string | undefined,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.failure("AUTHENTICATION_FAILED", correlationId, modelId, "submit", false);
    }
    if (response.status === 403) {
      throw this.failure("PERMISSION_DENIED", correlationId, modelId, "submit", false);
    }
    if (response.status === 429) {
      const diagnostic = response.rate_limit_diagnostic;
      const delay = parseRetryAfter(singleHeader(response.headers, "retry-after"), this.#dependencies.clock.now());
      throw this.failure("RATE_LIMITED", correlationId, modelId, "submit", diagnostic?.reason !== "quota", {
        ...(diagnostic === undefined ? {} : { rate_limit_diagnostic: diagnostic }),
        ...(delay === undefined ? {} : { retry_after_ms: delay }),
      });
    }
    if (response.status >= 500 && response.status <= 599) {
      throw this.failure("UPSTREAM_UNAVAILABLE", correlationId, modelId, "submit", true);
    }
    throw this.failure("UPSTREAM_REJECTED", correlationId, modelId, "submit", false);
  }

  outputInvalid(correlationId: string, modelId: string | undefined, cause?: unknown): ProviderOperationError {
    const outputDiagnostic = readTextOutputDiagnostic(cause);
    return new ProviderOperationError(createProviderFailure({
      ...(outputDiagnostic === undefined ? {} : { output_diagnostic: outputDiagnostic }),
      adapter: this.#profile.adapter,
      code: "OUTPUT_INVALID",
      correlation_id: correlationId,
      detail: "Provider output was invalid",
      ...(modelId === undefined ? {} : { model_id: modelId }),
      phase: "decode",
      provider_id: this.#profile.provider_id,
      retryable: false,
    }));
  }

  failure(
    code: ProviderFailureCode,
    correlationId: string,
    modelId: string | undefined,
    phase: "cancel" | "configure" | "connect" | "submit",
    retryable: boolean,
    details: {
      detail?: string;
      retry_after_ms?: number;
      rate_limit_diagnostic?: ProviderRateLimitDiagnosticV1;
    } = {},
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: correlationId,
      detail: "Provider operation failed",
      ...details,
      ...(modelId === undefined ? {} : { model_id: modelId }),
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
    }));
  }

  remapStopFailure(
    value: unknown,
    correlationId: string,
    modelId: string | undefined,
  ): unknown {
    if (!isProviderCoreStopFailure(value)) return value;
    if (value.failure.code === "CANCELLED") {
      return this.failure("CANCELLED", correlationId, modelId, "cancel", false);
    }
    return this.failure("TIMEOUT", correlationId, modelId, "connect", true);
  }

  deadlineAtMs(correlationId: string, modelId: string | undefined): number {
    const deadlineAtMs = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadlineAtMs)) {
      throw this.failure("CONFIG_INVALID", correlationId, modelId, "configure", false);
    }
    return deadlineAtMs;
  }

  concurrencyKey(): `${ProviderSnapshotId}:${string}:text` {
    return `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:text`;
  }

  isAdapterFailure(value: unknown): value is ProviderOperationError {
    return value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version;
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

function isDirectMediaResourceResolver(value: unknown): value is DirectMediaResourceResolver {
  return value !== null && typeof value === "object" && hasDataMethod(value, "resolve");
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

export function createAbortableSleeper(clock: ProviderSemaphoreClock): {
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

export function invalidAdapter(): TypeError {
  return new TypeError("LLM adapter configuration is invalid");
}
