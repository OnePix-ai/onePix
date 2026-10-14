import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { BrowserResearchBridgeClient } from "../../src/utility/agent/browser-research-client.js";
import type { BrowserResearchMessagePort } from "../../src/shared/browser-research-bridge.js";

class FakePort extends EventEmitter implements BrowserResearchMessagePort {
  readonly messages: unknown[] = [];
  closed = false;
  close(): void { this.closed = true; this.emit("close"); }
  postMessage(message: unknown): void { this.messages.push(message); }
  start(): void {}
}

const bridgeCommand = {
  request_id: "browser_bridge_01j00000000000000000000000",
  schema_version: 1 as const,
  timestamp: "2026-08-30T00:00:00.000Z",
  type: "browser.research.bridge" as const,
};
const pageId = `page_${"a".repeat(32)}`;
const snapshot = {
  canonical_url: "https://example.com/",
  content_digest: "c".repeat(64),
  links: [],
  page_id: pageId,
  retrieved_at: "2026-08-30T00:00:00.000Z",
  schema_version: 1 as const,
  text: "Evidence",
  title: "Example",
};

describe("BrowserResearchBridgeClient", () => {
  it("correlates one browser response and removes the pending request", async () => {
    const port = new FakePort();
    const client = new BrowserResearchBridgeClient({
      nextRequestId: () => `browser_${"b".repeat(32)}`,
      timeoutMs: 5_000,
    });
    client.attach(bridgeCommand, port);
    const pending = client.open({ schema_version: 1, url: "https://example.com/" }, new AbortController().signal);
    port.emit("message", { data: {
      operation: "open",
      sequence: 1,
      request_id: `browser_${"b".repeat(32)}`,
      result: snapshot,
      schema_version: 1,
      status: "completed",
    } });

    await expect(pending).resolves.toEqual(snapshot);
    expect(client.pendingCount).toBe(0);
  });

  it("clears pending state when cancelled", async () => {
    const port = new FakePort();
    const controller = new AbortController();
    const client = new BrowserResearchBridgeClient({
      nextRequestId: () => `browser_${"d".repeat(32)}`,
      timeoutMs: 5_000,
    });
    client.attach(bridgeCommand, port);
    const pending = client.read({ page_id: pageId, schema_version: 1 }, controller.signal);
    controller.abort();

    await expect(pending).rejects.toThrow();
    expect(client.pendingCount).toBe(0);
  });
});
