import { describe, expect, it } from "vitest";

import {
  webSearchRequestSchema,
  webSearchResultPageSchema,
} from "../src/index.js";

describe("web research contracts", () => {
  it("normalizes one attributable search result page", () => {
    const page = webSearchResultPageSchema.parse({
      fetched_at: "2026-08-30T00:00:00.000Z",
      page_digest: "a".repeat(64),
      provider_id: "token-plan",
      query: "onePix planning",
      results: [{
        canonical_url: "https://example.com/article",
        published_at: null,
        result_id: "source_0123456789abcdef",
        snippet: "A bounded result.",
        title: "Example",
      }],
      schema_version: 1,
    });

    expect(page.results[0]?.canonical_url).toBe("https://example.com/article");
  });

  it("accepts bounded search controls", () => {
    expect(webSearchRequestSchema.parse({
      freshness_days: 30,
      locale: "zh-CN",
      max_results: 10,
      query: "onePix planning",
      safe_search: "strict",
      schema_version: 1,
    })).toMatchObject({ max_results: 10, safe_search: "strict" });
  });

  it("rejects oversized queries and unsafe result URLs", () => {
    expect(() => webSearchRequestSchema.parse({
      query: "界".repeat(134),
      schema_version: 1,
    })).toThrow();
    expect(() => webSearchResultPageSchema.parse({
      fetched_at: "2026-08-30T00:00:00.000Z",
      page_digest: "a".repeat(64),
      provider_id: "token-plan",
      query: "q",
      results: [{
        canonical_url: "https://user:pass@example.com/article",
        published_at: null,
        result_id: "source_0123456789abcdef",
        snippet: "Evidence",
        title: "Example",
      }],
      schema_version: 1,
    })).toThrow();
  });
});
