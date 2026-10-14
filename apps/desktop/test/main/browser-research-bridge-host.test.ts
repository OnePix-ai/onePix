import { describe, expect, it, vi } from "vitest";

import {
  BrowserResearchBridgeHost,
  openBrowserResearchBridgeGeneration,
  type BrowserResearchService,
} from "../../src/main/browser-research-bridge-host.js";
import type { BrowserResearchMessagePort } from "../../src/shared/browser-research-bridge.js";

type Listener = (...args: unknown[]) => void;

class FakePort implements BrowserResearchMessagePort {
  closed = false;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly outbound: unknown[] = [];
  close(): void { this.closed = true; }
  off(event: "close" | "message", listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }
  on(event: "close" | "message", listener: Listener): void {
    const current = this.listeners.get(event) ?? new Set();
    current.add(listener);
    this.listeners.set(event, current);
  }
  postMessage(message: unknown): void { this.outbound.push(message); }
  start(): void {}
  emitMessage(data: unknown): void {
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
}

const snapshot = {
  canonical_url: "https://example.com/",
  content_digest: "a".repeat(64),
  links: [],
  page_id: `page_${"b".repeat(32)}`,
  schema_version: 1 as const,
  text: "Evidence",
  title: "Example",
  retrieved_at: "2026-08-30T00:00:00.000Z",
};

function browser() {
  const open = vi.fn<BrowserResearchService["open"]>(async () => snapshot);
  return {
    close: vi.fn(async () => ({ closed: true as const })),
    dispose: vi.fn(),
    find: vi.fn(async () => ({
      matches: [],
      page_id: snapshot.page_id,
      query: "evidence",
      schema_version: 1 as const,
    })),
    follow: vi.fn(async () => snapshot),
    open,
    read: vi.fn(async () => snapshot),
  };
}

describe("BrowserResearchBridgeHost", () => {
  it("dispatches a validated request and returns only the bounded result", async () => {
    const port = new FakePort();
    const service = browser();
    const host = new BrowserResearchBridgeHost(service);
    host.attach(port);

    port.emitMessage({
      operation: {
        request: { schema_version: 1, url: "https://example.com/" },
        type: "open",
      },
      sequence: 1,
      request_id: `browser_${"a".repeat(32)}`,
      schema_version: 1,
    });
    await vi.waitFor(() => expect(port.outbound).toHaveLength(1));

    expect(service.open).toHaveBeenCalledOnce();
    expect(port.outbound[0]).toEqual({
      operation: "open",
      sequence: 1,
      request_id: `browser_${"a".repeat(32)}`,
      result: snapshot,
      schema_version: 1,
      status: "completed",
    });
  });

  it("cancels in-flight work and fails closed on malformed or duplicate messages", async () => {
    const port = new FakePort();
    let receivedSignal: AbortSignal | undefined;
    const service = browser();
    service.open.mockImplementation((_request, signal) => {
      receivedSignal = signal;
      return new Promise(() => undefined);
    });
    const host = new BrowserResearchBridgeHost(service);
    host.attach(port);
    const requestId = `browser_${"c".repeat(32)}`;
    const request = {
      operation: {
        request: { schema_version: 1, url: "https://example.com/" },
        type: "open",
      },
      sequence: 1,
      request_id: requestId,
      schema_version: 1,
    };
    port.emitMessage(request);
    await vi.waitFor(() => expect(receivedSignal).toBeDefined());
    port.emitMessage({ request_id: requestId, sequence: 1, schema_version: 1, type: "cancel" });
    expect(receivedSignal?.aborted).toBe(true);

    port.emitMessage(request);
    expect(port.closed).toBe(true);
    expect(service.dispose).toHaveBeenCalledOnce();
  });

  it("maps internal failures to a generic bounded error", async () => {
    const port = new FakePort();
    const service = browser();
    service.open.mockRejectedValue(new Error("Research URL resolves to a private address"));
    const host = new BrowserResearchBridgeHost(service);
    host.attach(port);
    port.emitMessage({
      operation: {
        request: { schema_version: 1, url: "https://example.com/" },
        type: "open",
      },
      sequence: 1,
      request_id: `browser_${"d".repeat(32)}`,
      schema_version: 1,
    });
    await vi.waitFor(() => expect(port.outbound).toHaveLength(1));
    expect(port.outbound[0]).toEqual({
      error: { code: "unsafe_url", message: "Browser research operation failed" },
      sequence: 1,
      request_id: `browser_${"d".repeat(32)}`,
      schema_version: 1,
      status: "failed",
    });
  });

  it("owns both ports when opening a Utility generation", () => {
    const port1 = new FakePort();
    const port2 = new FakePort();
    const transfer = vi.fn();
    const service = browser();
    const command = {
      request_id: `browser_bridge_${"a".repeat(26)}`,
      schema_version: 1 as const,
      timestamp: "2026-08-30T00:00:00.000Z",
      type: "browser.research.bridge" as const,
    };
    const host = openBrowserResearchBridgeGeneration({
      browser: service,
      command,
      createChannel: () => ({ port1, port2 }),
      transfer,
    });
    expect(transfer).toHaveBeenCalledWith(command, port2);
    host.dispose();
    expect(port1.closed).toBe(true);
    expect(service.dispose).toHaveBeenCalledOnce();
  });
});
