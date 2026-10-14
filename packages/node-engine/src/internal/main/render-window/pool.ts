import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import {
  mediaLimits,
  parseRenderTextMeasurements,
  renderRequestSchema,
  renderResultSchema,
  type RenderRequest,
  type RenderResult,
} from "@onepix/media";

import type { ActiveRenderGrant } from "../protocols/index.js";
import type {
  RenderCapture,
  RenderWindowExecutor,
} from "./create-render-window.js";

export type { RenderWindowExecutor } from "./create-render-window.js";

interface QueueEntry {
  readonly calledAt: number;
  readonly controller: AbortController;
  readonly grant: ActiveRenderGrant;
  readonly reject: (error: unknown) => void;
  readonly request: RenderRequest;
  readonly resolve: (result: RenderResult) => void;
  readonly sourceSignal: AbortSignal;
  readonly sourceSignalListener: () => void;
  state: "active" | "done" | "queued";
  terminal: boolean;
  timeout: ReturnType<typeof setTimeout> | undefined;
}

const maxConcurrency = snapshotConcurrencyLimit();

export class RenderWindowPool {
  #active = 0;
  readonly #executor: RenderWindowExecutor;
  readonly #queue: QueueEntry[] = [];

  constructor(executor: RenderWindowExecutor) {
    if (
      executor === null ||
      typeof executor !== "object" ||
      typeof executor.execute !== "function" ||
      typeof executor.revoke !== "function"
    ) {
      throw new TypeError("Invalid RenderWindow executor");
    }
    this.#executor = executor;
  }

  render(
    input: RenderRequest,
    grant: ActiveRenderGrant,
    signal: AbortSignal,
  ): Promise<RenderResult> {
    const calledAt = performance.now();
    let request: RenderRequest;
    try {
      request = renderRequestSchema.parse(input);
      if (!(signal instanceof AbortSignal)) {
        throw new TypeError("Invalid render AbortSignal");
      }
    } catch (error) {
      return Promise.reject(
        revokeBeforeExecution(this.#executor, grant, error),
      );
    }
    if (signal.aborted) {
      return Promise.reject(
        revokeBeforeExecution(this.#executor, grant, abortReason(signal)),
      );
    }

    return new Promise<RenderResult>((resolve, reject) => {
      const controller = new AbortController();
      const entry = {} as QueueEntry;
      const sourceSignalListener = (): void => {
        this.#rejectEntry(entry, abortReason(signal));
      };
      Object.assign(entry, {
        calledAt,
        controller,
        grant,
        reject,
        request,
        resolve,
        sourceSignal: signal,
        sourceSignalListener,
        state: "queued",
        terminal: false,
        timeout: undefined,
      } satisfies QueueEntry);
      signal.addEventListener("abort", sourceSignalListener, { once: true });
      if (signal.aborted) {
        sourceSignalListener();
        return;
      }
      const elapsed = Math.max(0, performance.now() - calledAt);
      const remaining = Math.max(0, request.timeout_ms - elapsed);
      entry.timeout = setTimeout(
        () =>
          this.#rejectEntry(
            entry,
            new DOMException("Render timed out", "TimeoutError"),
          ),
        remaining,
      );
      this.#queue.push(entry);
      this.#pump();
    });
  }

  #pump(): void {
    while (this.#active < maxConcurrency && this.#queue.length > 0) {
      const entry = this.#queue.shift()!;
      if (entry.state !== "queued" || entry.terminal) {
        continue;
      }
      entry.state = "active";
      this.#active += 1;
      void this.#run(entry);
    }
  }

  async #run(entry: QueueEntry): Promise<void> {
    try {
      const capture = await this.#executor.execute(
        entry.request,
        entry.grant,
        entry.controller.signal,
      );
      if (!entry.terminal) {
        const result = createRenderResult(entry, capture);
        entry.terminal = true;
        this.#releasePublicOwnership(entry);
        entry.resolve(result);
      }
    } catch (error) {
      if (!entry.terminal) {
        entry.terminal = true;
        this.#releasePublicOwnership(entry);
        entry.reject(error);
      }
    } finally {
      entry.state = "done";
      this.#active -= 1;
      this.#pump();
    }
  }

  #rejectEntry(entry: QueueEntry, error: Error): void {
    if (entry.terminal) {
      return;
    }
    entry.terminal = true;
    if (entry.state === "queued") {
      const index = this.#queue.indexOf(entry);
      if (index >= 0) {
        this.#queue.splice(index, 1);
      }
      entry.state = "done";
      error = asError(
        revokeBeforeExecution(this.#executor, entry.grant, error),
      );
    } else if (entry.state === "active" && !entry.controller.signal.aborted) {
      entry.controller.abort(error);
    }
    this.#releasePublicOwnership(entry);
    entry.reject(error);
    this.#pump();
  }

  #releasePublicOwnership(entry: QueueEntry): void {
    if (entry.timeout !== undefined) {
      clearTimeout(entry.timeout);
      entry.timeout = undefined;
    }
    entry.sourceSignal.removeEventListener(
      "abort",
      entry.sourceSignalListener,
    );
  }
}

function revokeBeforeExecution(
  executor: RenderWindowExecutor,
  grant: ActiveRenderGrant,
  terminal: unknown,
): unknown {
  try {
    executor.revoke(grant);
    return terminal;
  } catch (error) {
    return new Error("Render grant revocation failed", { cause: error });
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("Render failed");
}

function createRenderResult(
  entry: QueueEntry,
  capture: RenderCapture,
): RenderResult {
  if (
    capture === null ||
    typeof capture !== "object" ||
    typeof capture.hasAlpha !== "boolean" ||
    capture.width !== entry.request.expected_canvas.width ||
    capture.height !== entry.request.expected_canvas.height ||
    !(capture.png instanceof ArrayBuffer) ||
    capture.png instanceof SharedArrayBuffer ||
    capture.png.byteLength === 0 ||
    capture.png.byteLength > entry.request.max_png_bytes ||
    capture.png.byteLength > mediaLimits.maxPngBytes
  ) {
    throw new TypeError("Invalid RenderWindow capture");
  }
  const png = copyArrayBuffer(capture.png);
  const measurements = parseRenderTextMeasurements(entry.request, capture.textMeasurements);
  const result = renderResultSchema.parse({
    correlation_id: entry.request.correlation_id,
    diagnostics: [],
    has_alpha: capture.hasAlpha,
    height: capture.height,
    png,
    png_sha256: createHash("sha256")
      .update(new Uint8Array(png))
      .digest("hex"),
    render_duration_ms: Math.max(
      0,
      Math.floor(performance.now() - entry.calledAt),
    ),
    schema_version: 1,
    task_id: entry.request.task_id,
    ...(measurements === undefined ? {} : { text_measurements: measurements }),
    width: capture.width,
  });
  return {
    ...result,
    png: copyArrayBuffer(result.png),
  };
}

function copyArrayBuffer(value: ArrayBuffer): ArrayBuffer {
  const copy = new Uint8Array(value.byteLength);
  copy.set(new Uint8Array(value));
  return copy.buffer;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Render was cancelled", "AbortError");
}

function snapshotConcurrencyLimit(): number {
  const value = mediaLimits.maxRenderConcurrency;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Invalid media-resources render concurrency limit");
  }
  return value;
}
