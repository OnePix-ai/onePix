import { describe, expect, it, vi } from "vitest";

import { ExternalSearchFetchTransport } from "../src/main/external-search-fetch-transport.js";

describe("ExternalSearchFetchTransport", () => {
  it("rejects an oversized streamed response before buffering the full body", async () => {
    const first = new Uint8Array(1_100_000);
    const second = new Uint8Array(1_100_000);
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(first);
        controller.enqueue(second);
        controller.close();
      },
    }), { status: 200 });
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    Object.defineProperty(response, "arrayBuffer", { value: arrayBuffer });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    const transport = new ExternalSearchFetchTransport();
    await expect(transport.request({
      body: { query: "bounded" },
      headers: { "content-type": "application/json" },
      method: "POST",
      url: "https://api.exa.ai/search",
    }, new AbortController().signal)).rejects.toMatchObject({ code: "invalid_response" });
    expect(arrayBuffer).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});
