import { onePixErrorRecordSchema, type OnePixErrorRecord } from "@onepix/domain";

const cancelledRecord = Object.freeze(
  onePixErrorRecordSchema.parse({
    code: "TASK_CANCELLED",
    message: "Pipeline execution cancelled",
    retryable: false,
  }),
);

export class CancellationController {
  readonly #controller = new AbortController();

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  cancel(): void {
    this.#controller.abort();
  }
}

export function cancellationError(): OnePixErrorRecord {
  return { ...cancelledRecord };
}

export function isCancellation(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw cancellationError();
  }
}
