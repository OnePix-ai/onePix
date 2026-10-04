import {
  sanitizeJsonObject,
  type Clock,
  type JsonObject,
  type TraceSink,
} from "@onepix/application";
import { traceEventSchema, type TraceEventV1 } from "@onepix/domain";

export class SinkDeliveryError extends Error {
  constructor(channel: "Pipeline event" | "Trace") {
    super(`${channel} delivery failed`);
    this.name = "SinkDeliveryError";
  }
}

export function isSinkDeliveryError(error: unknown): error is SinkDeliveryError {
  return error instanceof SinkDeliveryError;
}

export class TraceWriter {
  #appendQueue: Promise<void> = Promise.resolve();
  readonly #clock: Clock;
  readonly #sink: TraceSink;
  #sequence = 0;

  constructor(clock: Clock, sink: TraceSink) {
    this.#clock = clock;
    this.#sink = sink;
  }

  append(name: string, attributes: JsonObject): Promise<void> {
    const delivery = this.#appendQueue.then(() => this.#deliver(name, attributes));
    this.#appendQueue = delivery.catch(() => undefined);
    return delivery;
  }

  async #deliver(name: string, attributes: JsonObject): Promise<void> {
    const event: TraceEventV1 = traceEventSchema.parse({
      attributes: sanitizeJsonObject(attributes),
      name,
      schema_version: 1,
      sequence: this.#sequence,
      timestamp: this.#clock.now().toISOString(),
    });
    try {
      await this.#sink.emit(event);
    } catch {
      throw new SinkDeliveryError("Trace");
    }
    this.#sequence += 1;
  }
}
