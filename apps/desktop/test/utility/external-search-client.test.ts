import { describe, expect, it } from "vitest";

import { ExternalSearchBridgeClient } from "../../src/utility/agent/external-search-client.js";
import type { ExternalSearchMessagePort } from "../../src/shared/external-search-bridge.js";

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

describe("ExternalSearchBridgeClient", () => {
  it("sends one bounded search request and validates the response", async () => {
    const port = new Port();
    const client = new ExternalSearchBridgeClient({
      nextRequestId: () => `search_${"c".repeat(32)}`,
      timeoutMs: 5_000,
    });
    client.attach({
      request_id: "search_bridge_00000000000000000000000000",
      schema_version: 1,
      timestamp: "2026-09-01T00:00:00.000Z",
      type: "external.search.bridge",
    }, port);
    const pending = client.search({
      max_results: 1,
      query: "onePix",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal);
    expect(port.posted).toEqual([expect.objectContaining({
      sequence: 1,
      request_id: `search_${"c".repeat(32)}`,
    })]);
    port.emit("message", {
      sequence: 1,
      request_id: `search_${"c".repeat(32)}`,
      result: {
        fetched_at: "2026-09-01T00:00:00.000Z",
        page_digest: "d".repeat(64),
        provider_id: "tavily",
        query: "onePix",
        results: [],
        schema_version: 1,
      },
      schema_version: 1,
      status: "completed",
    });
    await expect(pending).resolves.toMatchObject({ provider_id: "tavily" });
    client.dispose();
  });

  it("queries current enabled connectors without exposing credentials", async () => {
    const port = new Port();
    const client = new ExternalSearchBridgeClient({
      nextRequestId: () => `search_${"f".repeat(32)}`,
      timeoutMs: 5_000,
    });
    client.attach({
      request_id: "search_bridge_00000000000000000000000000",
      schema_version: 1,
      timestamp: "2026-09-01T00:00:00.000Z",
      type: "external.search.bridge",
    }, port);
    const pending = client.available();
    expect(port.posted).toEqual([{
      sequence: 1,
      request_id: `search_${"f".repeat(32)}`,
      schema_version: 1,
      type: "availability",
    }]);
    port.emit("message", {
      connectors: ["exa"],
      sequence: 1,
      request_id: `search_${"f".repeat(32)}`,
      schema_version: 1,
      status: "available",
    });
    await expect(pending).resolves.toEqual(["exa"]);
    expect(JSON.stringify(port.posted)).not.toMatch(/api.?key|credential|authorization/iu);
    client.dispose();
  });

  it("binds a frozen connector order to an admitted planning search", async () => {
    const port = new Port();
    const client = new ExternalSearchBridgeClient({
      nextRequestId: () => `search_${"a".repeat(32)}`,
      timeoutMs: 5_000,
    });
    client.attach({
      request_id: "search_bridge_00000000000000000000000000",
      schema_version: 1,
      timestamp: "2026-09-01T00:00:00.000Z",
      type: "external.search.bridge",
    }, port);
    const pending = client.searchAdmitted(["tavily"], {
      max_results: 1,
      query: "onePix",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal);

    expect(port.posted).toEqual([expect.objectContaining({ connectors: ["tavily"] })]);
    port.emit("message", {
      sequence: 1,
      request_id: `search_${"a".repeat(32)}`,
      result: {
        fetched_at: "2026-09-01T00:00:00.000Z",
        page_digest: "d".repeat(64),
        provider_id: "tavily",
        query: "onePix",
        results: [],
        schema_version: 1,
      },
      schema_version: 1,
      status: "completed",
    });
    await expect(pending).resolves.toMatchObject({ provider_id: "tavily" });
    client.dispose();
  });
});
