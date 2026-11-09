import { describe, expect, it, vi } from "vitest";
import { ExternalSearchError, SearchDispatcher } from "@onepix/provider-adapters";

import { ExternalSearchBridgeClient } from "../../src/utility/agent/external-search-client.js";
import type { ExternalSearchMessagePort } from "../../src/shared/external-search-bridge.js";
import { ExternalSearchBridgeHost } from "../../src/main/external-search-bridge-host.js";

class Port implements ExternalSearchMessagePort {
  peer?: Port;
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
  postMessage(message: unknown): void { this.posted.push(message); this.peer?.emit("message", message); }
  start(): void {}
  emit(event: "close" | "message", value?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener({ data: value });
  }
}

describe("ExternalSearchBridgeClient", () => {
  it("allows the default desktop search to finish a fallback after the first connector times out", async () => {
    vi.useFakeTimers();
    const clientPort = new Port(), hostPort = new Port();
    clientPort.peer = hostPort; hostPort.peer = clientPort;
    const client = new ExternalSearchBridgeClient({ nextRequestId: () => `search_${"c".repeat(32)}` });
    const dispatcher = new SearchDispatcher([
      { id: "exa", async search() { await new Promise(resolve => setTimeout(resolve, 20_000)); throw new ExternalSearchError("timeout"); } },
      { id: "tavily", async search(request) { await new Promise(resolve => setTimeout(resolve, 15_000)); return { fetched_at: "2026-09-01T00:00:00.000Z", page_digest: "d".repeat(64), provider_id: "tavily", query: request.query, results: [], schema_version: 1 as const }; } },
    ]);
    const host = new ExternalSearchBridgeHost({ availableConnectors: async () => ["exa", "tavily"], search: (request, signal) => dispatcher.search(request, signal) });
    try {
      host.attach(hostPort);
      client.attach({ request_id: "search_bridge_00000000000000000000000000", schema_version: 1, timestamp: "2026-09-01T00:00:00.000Z", type: "external.search.bridge" }, clientPort);
      const pending = client.search({ max_results: 1, query: "onePix", safe_search: "strict", schema_version: 1 }, new AbortController().signal).catch(error => error);
      await vi.advanceTimersByTimeAsync(35_000);
      expect(await pending).toMatchObject({ provider_id: "tavily" });
    } finally { client.dispose(); host.dispose(); vi.useRealTimers(); }
  });

  it("cancels the default desktop search immediately during a connector fallback", async () => {
    vi.useFakeTimers();
    const port = new Port();
    const client = new ExternalSearchBridgeClient({ nextRequestId: () => `search_${"c".repeat(32)}` });
    try {
      client.attach({ request_id: "search_bridge_00000000000000000000000000", schema_version: 1, timestamp: "2026-09-01T00:00:00.000Z", type: "external.search.bridge" }, port);
      const controller = new AbortController();
      const pending = client.search({ max_results: 1, query: "onePix", safe_search: "strict", schema_version: 1 }, controller.signal).catch(error => error);
      await vi.advanceTimersByTimeAsync(35_000);
      controller.abort();
      expect(await pending).toMatchObject({ name: "AbortError" });
      expect(port.posted.at(-1)).toMatchObject({ type: "cancel" });
    } finally { client.dispose(); vi.useRealTimers(); }
  });

  it("bounds an unresponsive default desktop search after both connector allowances", async () => {
    vi.useFakeTimers();
    const port = new Port();
    const client = new ExternalSearchBridgeClient({ nextRequestId: () => `search_${"c".repeat(32)}` });
    try {
      client.attach({ request_id: "search_bridge_00000000000000000000000000", schema_version: 1, timestamp: "2026-09-01T00:00:00.000Z", type: "external.search.bridge" }, port);
      let completed = false;
      const pending = client.search({ max_results: 1, query: "onePix", safe_search: "strict", schema_version: 1 }, new AbortController().signal).catch(error => { completed = true; return error; });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(completed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({ message: "External search operation timed out" });
      expect(port.posted.at(-1)).toMatchObject({ type: "cancel" });
    } finally { client.dispose(); vi.useRealTimers(); }
  });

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
