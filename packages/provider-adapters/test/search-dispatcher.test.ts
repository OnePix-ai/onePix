import { describe, expect, it } from "vitest";

import {
  ExternalSearchError,
  SearchDispatcher,
  TavilySearchAdapter,
} from "../src/research/index.js";

const request = {
  max_results: 2,
  query: "evidence",
  safe_search: "strict" as const,
  schema_version: 1 as const,
};
const page = (provider_id: string) => ({
  fetched_at: "2026-09-01T00:00:00.000Z",
  page_digest: "a".repeat(64),
  provider_id,
  query: request.query,
  results: [],
  schema_version: 1 as const,
});

describe("SearchDispatcher", () => {
  it.each(["timeout", "network", "rate_limited", "upstream"] as const)(
    "falls back after %s",
    async (code) => {
      const dispatcher = new SearchDispatcher([
        { id: "exa", search: async () => { throw new ExternalSearchError(code); } },
        { id: "tavily", search: async () => page("tavily") },
      ]);
      await expect(dispatcher.search(request, new AbortController().signal))
        .resolves.toMatchObject({ provider_id: "tavily" });
    },
  );

  it.each([
    "invalid_credential",
    "forbidden",
    "quota",
    "billing",
    "invalid_response",
    "unsafe_url",
  ] as const)("does not fall back after %s", async (code) => {
    let fallbackCalls = 0;
    const dispatcher = new SearchDispatcher([
      { id: "exa", search: async () => { throw new ExternalSearchError(code); } },
      { id: "tavily", search: async () => { fallbackCalls += 1; return page("tavily"); } },
    ]);
    await expect(dispatcher.search(request, new AbortController().signal))
      .rejects.toMatchObject({ code });
    expect(fallbackCalls).toBe(0);
  });

  it("does not fall back after Tavily's documented usage-limit response", async () => {
    let fallbackCalls = 0;
    const tavily = new TavilySearchAdapter({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      credential: async () => "tvly-fixture",
      transport: {
        async request() {
          return {
            body: {
              detail: {
                error: "This request exceeds your plan's set usage limit.",
              },
            },
            status: 432,
          };
        },
      },
    });
    const dispatcher = new SearchDispatcher([
      { id: "tavily", search: (input, signal) => tavily.search(input, signal) },
      { id: "exa", search: async () => { fallbackCalls += 1; return page("exa"); } },
    ]);

    await expect(dispatcher.search(request, new AbortController().signal))
      .rejects.toMatchObject({ code: "quota" });
    expect(fallbackCalls).toBe(0);
  });
});
