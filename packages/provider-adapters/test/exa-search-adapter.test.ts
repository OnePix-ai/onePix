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
      results: [{ canonical_url: "https://example.com/a", title: "Verified source" }],
    });
  });

  it.each([
    ["empty", ""],
    ["whitespace", " \t\n "],
    ["null", null],
    ["missing", undefined],
  ])("uses the validated hostname for an Exa result with a %s title", async (_kind, title) => {
    const adapter = resultAdapter({
      text: "Verified source snippet",
      ...(title === undefined ? {} : { title }),
      url: "https://EXAMPLE.com/report#section",
    });

    const page = await adapter.search(searchRequest, new AbortController().signal);

    expect(page.results).toEqual([{
      canonical_url: "https://example.com/report",
      published_at: null,
      result_id: expect.stringMatching(/^source_[a-f0-9]{16}$/u),
      snippet: "Verified source snippet",
      title: "example.com",
    }]);
    expect(page.page_digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it.each([
    { text: "snippet", title: 42, url: "https://example.com/report" },
    { text: "snippet", title: false, url: "https://example.com/report" },
    { text: "snippet", title: { title: "source" }, url: "https://example.com/report" },
    { text: 42, title: "", url: "https://example.com/report" },
    { text: "snippet", title: "", url: 42 },
  ])("rejects malformed result field types: %j", async (result) => {
    await expect(resultAdapter(result).search(searchRequest, new AbortController().signal))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it.each([
    "http://example.com/report",
    "https://user:password@example.com/report",
    "https://example.com:8443/report",
    "javascript:alert(1)",
    "not a URL",
  ])("rejects unsafe URLs even when the result title is empty: %s", async (url) => {
    await expect(resultAdapter({ text: "snippet", title: "", url })
      .search(searchRequest, new AbortController().signal))
      .rejects.toMatchObject({ code: "unsafe_url" });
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

const searchRequest = {
  max_results: 1,
  query: "onePix research",
  safe_search: "strict" as const,
  schema_version: 1 as const,
};

function resultAdapter(result: Readonly<Record<string, unknown>>): ExaSearchAdapter {
  return new ExaSearchAdapter({
    clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
    credential: async () => "exa-fixture",
    transport: {
      async request() {
        return { body: { results: [result] }, status: 200 };
      },
    },
  });
}
