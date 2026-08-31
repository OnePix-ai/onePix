import { describe, expect, it } from "vitest";

import {
  ExaSearchAdapter,
  ExternalSearchError,
  type ExternalSearchTransport,
} from "../src/research/index.js";

describe("ExaSearchAdapter", () => {
  it("authenticates with x-api-key and normalizes public HTTPS results", async () => {
    const requests: Parameters<ExternalSearchTransport["request"]>[0][] = [];
    const adapter = new ExaSearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "exa-fixture",
      transport: {
        async request(request) {
          requests.push(request);
          return {
            body: {
              results: [{
                publishedDate: "2026-08-31T08:00:00.000Z",
                text: "Verified source snippet",
                title: "Verified source",
                url: "https://example.com/a#section",
              }],
            },
            status: 200,
          };
        },
      },
    });

    const page = await adapter.search({
      max_results: 5,
      query: "onePix research",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal);

    expect(requests[0]).toMatchObject({
      headers: { "content-type": "application/json", "x-api-key": "exa-fixture" },
      method: "POST",
      url: "https://api.exa.ai/search",
    });
    expect(requests[0]?.body).toMatchObject({
      moderation: true,
      numResults: 5,
      query: "onePix research",
    });
    expect(page).toMatchObject({
      provider_id: "exa",
      results: [{ canonical_url: "https://example.com/a" }],
    });
  });

  it("classifies the documented 429 response as rate limited", async () => {
    const adapter = new ExaSearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "exa-fixture",
      transport: {
        async request() {
          return {
            body: { error: "You've exceeded your Exa rate limit of 10 requests per second." },
            status: 429,
          };
        },
      },
    });

    await expect(adapter.search({
      max_results: 1,
      query: "onePix research",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal)).rejects.toEqual(
      expect.objectContaining<Partial<ExternalSearchError>>({ code: "rate_limited" }),
    );
  });
});
