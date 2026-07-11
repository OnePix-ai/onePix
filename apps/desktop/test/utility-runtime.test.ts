import {
  utilityEventSchema,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  createUtilityRuntime,
  type UtilityPort,
} from "../src/utility/runtime.js";

class FakeUtilityPort implements UtilityPort {
  readonly posted: UtilityEvent[] = [];
  private readonly listeners = new Set<(value: unknown) => void>();

  emit(value: unknown): void {
    for (const listener of this.listeners) {
      listener(value);
    }
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  onMessage(listener: (value: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  postMessage(message: UtilityEvent): void {
    this.posted.push(message);
  }
}

describe("createUtilityRuntime", () => {
  const clock = { now: () => new Date("2026-07-11T12:34:56.000Z") };

  it("announces readiness and answers health.check with a strict health.pong", () => {
    const port = new FakeUtilityPort();
    createUtilityRuntime(port, clock);

    expect(port.posted[0]).toMatchObject({
      request_id: "utility_startup",
      type: "health.ready",
    });

    port.emit({
      request_id: "request_health",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "health.check",
    });

    expect(port.posted[1]).toEqual({
      request_id: "request_health",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.pong",
    });
    expect(port.posted.every((event) => utilityEventSchema.safeParse(event).success)).toBe(
      true,
    );
  });

  it("turns malformed unknown messages into a strict utility.error", () => {
    const port = new FakeUtilityPort();
    createUtilityRuntime(port, clock);

    port.emit({
      request_id: "request_bad",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "health.check",
      unexpected: "provider-secret",
    });

    const error = port.posted.at(-1);
    expect(error).toEqual({
      error: {
        code: "INVALID_COMMAND",
        message: "Malformed utility command",
      },
      request_id: "request_bad",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "utility.error",
    });
    expect(utilityEventSchema.safeParse(error).success).toBe(true);
    expect(JSON.stringify(error)).not.toContain("provider-secret");
  });

  it("uses a valid fallback request ID and removes its listener on dispose", () => {
    const port = new FakeUtilityPort();
    const runtime = createUtilityRuntime(port, clock);

    port.emit({ type: "health.check" });
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "invalid_command",
      type: "utility.error",
    });
    expect(utilityEventSchema.safeParse(port.posted.at(-1)).success).toBe(true);

    runtime.dispose();
    runtime.dispose();
    expect(port.listenerCount()).toBe(0);
  });
});
