import { describe, expect, it } from "vitest";

import { ExternalSearchBridgeHost } from "../src/main/external-search-bridge-host.js";
import type { ExternalSearchMessagePort } from "../src/shared/external-search-bridge.js";

class Port implements ExternalSearchMessagePort {
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  readonly posted: unknown[] = [];
  close(): void { this.emit("close"); }
  off(event: "close" | "message", listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }
  on(event: "close" | "message", listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }
  postMessage(message: unknown): void { this.posted.push(message); }
  start(): void {}
  emit(event: "close" | "message", value?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener({ data: value });
  }
}

describe("ExternalSearchBridgeHost", () => {
  it("returns only the normalized provider-neutral result", async () => {
    const port = new Port();
    const host = new ExternalSearchBridgeHost({
      async availableConnectors() { return ["exa"]; },
      async search(request) {
        return {
          fetched_at: "2026-09-01T00:00:00.000Z",
          page_digest: "a".repeat(64),
          provider_id: "exa",
          query: request.query,
          results: [],
          schema_version: 1,
        };
      },
    });
    host.attach(port);
    port.emit("message", {
      request: { max_results: 1, query: "onePix", safe_search: "strict", schema_version: 1 },
      sequence: 1,
      request_id: `search_${"b".repeat(32)}`,
      schema_version: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(port.posted).toEqual([expect.objectContaining({
      result: expect.objectContaining({ provider_id: "exa" }),
      status: "completed",
    })]);
    expect(JSON.stringify(port.posted)).not.toMatch(/api.?key|authorization|credential/iu);
    host.dispose();
  });

  it("projects only enabled connector identifiers for Agent routing", async () => {
    const port = new Port();
    const host = new ExternalSearchBridgeHost({
      async availableConnectors() { return ["tavily", "exa"]; },
      async search() { throw new Error("not used"); },
    });
    host.attach(port);
    port.emit("message", {
      sequence: 1,
      request_id: `search_${"e".repeat(32)}`,
      schema_version: 1,
      type: "availability",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(port.posted).toEqual([{
      connectors: ["tavily", "exa"],
      sequence: 1,
      request_id: `search_${"e".repeat(32)}`,
      schema_version: 1,
      status: "available",
    }]);
    host.dispose();
  });

  it("forwards only the planning-run admitted connector order", async () => {
    const port = new Port();
    const admitted: unknown[] = [];
    const host = new ExternalSearchBridgeHost({
      async availableConnectors() { return ["exa", "tavily"]; },
      async search() { throw new Error("unscoped search must not run"); },
      async searchAdmitted(connectors, request) {
        admitted.push(connectors);
        return {
          fetched_at: "2026-09-01T00:00:00.000Z",
          page_digest: "a".repeat(64),
          provider_id: connectors[0]!,
          query: request.query,
          results: [],
          schema_version: 1,
        };
      },
    });
    host.attach(port);
    port.emit("message", {
      connectors: ["tavily"],
      request: { max_results: 1, query: "onePix", safe_search: "strict", schema_version: 1 },
      sequence: 1,
      request_id: `search_${"f".repeat(32)}`,
      schema_version: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(admitted).toEqual([["tavily"]]);
    expect(port.posted).toEqual([expect.objectContaining({ status: "completed" })]);
    host.dispose();
  });
});
