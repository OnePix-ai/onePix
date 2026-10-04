import {
  correlationIdSchema,
  ProviderOperationError,
} from "@onepix/model-ports";

import type { ProviderSemaphoreClock } from "../core/semaphore.js";
import type { ResolvedWorkflowResource } from "../workflow/contracts.js";
import { failure } from "./metadata.js";
import { MAX_RUNNINGHUB_UPLOAD_BYTES } from "./schemas.js";

const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";

export function validResource(
  resource: ResolvedWorkflowResource,
  expectedKind: "audio" | "image" | "video" | undefined,
): boolean {
  if (
    expectedKind === undefined ||
    typeof resource.filename !== "string" ||
    resource.filename.length === 0 ||
    resource.filename.length > 1_024 ||
    !Number.isSafeInteger(resource.size) ||
    resource.size <= 0 ||
    resource.size > MAX_RUNNINGHUB_UPLOAD_BYTES
  ) return false;
  return mediaKindForContentType(resource.content_type) === expectedKind;
}

function mediaKindForContentType(contentType: string): "audio" | "image" | "video" | undefined {
  switch (contentType) {
    case "image/jpeg":
    case "image/png":
    case "image/webp": return "image";
    case "video/mp4":
    case "video/quicktime":
    case "video/x-matroska":
    case "video/x-msvideo": return "video";
    case "audio/flac":
    case "audio/mpeg":
    case "audio/wav": return "audio";
    default: return undefined;
  }
}

export async function consumeResource(
  resource: ResolvedWorkflowResource,
  signal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
  correlationId: string,
): Promise<Uint8Array> {
  const iterator = resource.stream[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let complete = false;
  try {
    for (;;) {
      const item = await raceWithStop(iterator.next(), signal, deadlineAtMs, clock, correlationId);
      if (item.done) {
        complete = true;
        break;
      }
      if (!(item.value instanceof Uint8Array)) throw failure("CONFIG_INVALID", "configure", false, correlationId);
      bytes += item.value.byteLength;
      if (bytes > MAX_RUNNINGHUB_UPLOAD_BYTES || bytes > resource.size) {
        throw failure("CONFIG_INVALID", "configure", false, correlationId);
      }
      chunks.push(item.value);
    }
    if (bytes !== resource.size) throw failure("CONFIG_INVALID", "configure", false, correlationId);
    return new Uint8Array(Buffer.concat(chunks, bytes));
  } finally {
    if (!complete) closeIteratorBestEffort(iterator);
  }
}

function closeIteratorBestEffort(iterator: AsyncIterator<Uint8Array>): void {
  if (iterator.return === undefined) return;
  try {
    void Promise.resolve(iterator.return()).then(
      () => undefined,
      () => undefined,
    );
  } catch {
    // Preserve the operation failure that caused cleanup.
  }
}

export async function raceWithStop<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  deadlineAtMs: number,
  clock: ProviderSemaphoreClock,
  correlationId: string,
): Promise<T> {
  let handle: unknown;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(failure("CANCELLED", "cancel", false, correlationId));
    signal.addEventListener("abort", onAbort, { once: true });
    const remaining = deadlineAtMs - clock.now();
    if (remaining <= 0) {
      reject(failure("TIMEOUT", "connect", true, correlationId));
      return;
    }
    handle = clock.setTimeout(
      () => reject(failure("TIMEOUT", "connect", true, correlationId)),
      remaining,
    );
  });
  void operation.then(() => undefined, () => undefined);
  try {
    if (signal.aborted) throw failure("CANCELLED", "cancel", false, correlationId);
    return await Promise.race([operation, stopped]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    if (handle !== undefined) clock.clearTimeout(handle);
  }
}

export function isTerminalFailure(error: ProviderOperationError): boolean {
  return ![
    "CANCELLED",
    "NETWORK_UNAVAILABLE",
    "RATE_LIMITED",
    "TIMEOUT",
    "UPSTREAM_UNAVAILABLE",
  ].includes(error.failure.code);
}

export function remapFailure(
  error: ProviderOperationError,
  correlationId: string,
  phase: "poll" | "submit",
): ProviderOperationError {
  return failure(
    error.failure.code,
    error.failure.code === "CANCELLED" ? "cancel" : phase,
    error.failure.retryable,
    correlationId,
  );
}

export function safeCorrelationId(value: unknown): string {
  if (value !== null && typeof value === "object" && "correlation_id" in value) {
    const parsed = correlationIdSchema.safeParse((value as { correlation_id?: unknown }).correlation_id);
    if (parsed.success) return parsed.data;
  }
  return FALLBACK_CORRELATION_ID;
}

export function createAbortableSleeper(clock: ProviderSemaphoreClock): {
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
} {
  return {
    sleep(delayMs, signal) {
      if (signal.aborted) return Promise.reject(new Error("RunningHub sleep cancelled"));
      return new Promise<void>((resolve, reject) => {
        let handle: unknown;
        let settled = false;
        const finish = (outcome: "abort" | "resolve") => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          if (handle !== undefined) clock.clearTimeout(handle);
          if (outcome === "resolve") resolve();
          else reject(new Error("RunningHub sleep cancelled"));
        };
        const onAbort = () => finish("abort");
        signal.addEventListener("abort", onAbort, { once: true });
        handle = clock.setTimeout(() => finish("resolve"), delayMs);
        if (settled) clock.clearTimeout(handle);
        if (signal.aborted) onAbort();
      });
    },
  };
}

export function deferred<T>(): {
  readonly promise: Promise<T>;
  reject(reason: unknown): void;
  resolve(value: T): void;
} {
  let settled = false;
  let rejectPromise!: (reason: unknown) => void;
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve, reject) => {
    rejectPromise = reject;
    resolvePromise = resolve;
  });
  return {
    promise,
    reject(reason) {
      if (settled) return;
      settled = true;
      rejectPromise(reason);
    },
    resolve(value) {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    },
  };
}
