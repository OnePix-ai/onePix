import { describe, expect, it } from "vitest";

import {
  ExternalSearchError,
  TavilySearchAdapter,
  type ExternalSearchTransport,
} from "../src/research/index.js";

describe("TavilySearchAdapter", () => {
  it("uses basic search without answers, images, or raw content", async () => {
    const requests: Parameters<ExternalSearchTransport["request"]>[0][] = [];
    const adapter = new TavilySearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "tvly-fixture",
      transport: {
        async request(request) {
          requests.push(request);
          return {
            body: {
              results: [{
                content: "Verified Tavily snippet",
                title: "Tavily source",
                url: "https://example.org/report",
              }],
            },
            status: 200,
          };
        },
      },
    });

    const page = await adapter.search({
      freshness_days: 7,
      max_results: 3,
      query: "public evidence",
      safe_search: "moderate",
      schema_version: 1,
    }, new AbortController().signal);

    expect(requests[0]).toMatchObject({
      headers: {
        authorization: "Bearer tvly-fixture",
        "content-type": "application/json",
      },
      method: "POST",
      url: "https://api.tavily.com/search",
    });
    expect(requests[0]?.body).toMatchObject({
      include_answer: false,
      include_images: false,
      include_raw_content: false,
      max_results: 3,
      safe_search: true,
      search_depth: "basic",
      start_date: "2026-08-25",
    });
    expect(page.provider_id).toBe("tavily");
  });

  it.each([
    [432, "quota"],
    [433, "billing"],
  ] as const)("classifies Tavily status %s as terminal %s", async (status, code) => {
    const adapter = new TavilySearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "tvly-fixture",
      transport: {
        async request() {
          return {
            body: { detail: { error: "This request exceeds the configured usage limit." } },
            status,
          };
        },
      },
    });

    await expect(adapter.search({
      max_results: 1,
      query: "public evidence",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal)).rejects.toEqual(
      expect.objectContaining<Partial<ExternalSearchError>>({ code }),
    );
  });

  it("continues to reject untitled Tavily results", async () => {
    const adapter = new TavilySearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "tvly-fixture",
      transport: {
        async request() {
          return {
            body: { results: [{ content: "snippet", title: " \t ", url: "https://example.com/report" }] },
            status: 200,
          };
        },
      },
    });

    await expect(adapter.search({
      max_results: 1,
      query: "public evidence",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal)).rejects.toMatchObject({ code: "invalid_response" });
  });
});
