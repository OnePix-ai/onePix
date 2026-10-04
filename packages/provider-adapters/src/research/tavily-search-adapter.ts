import {
  webSearchRequestSchema,
  type WebSearchPort,
  type WebSearchRequestV1,
  type WebSearchResultPageV1,
} from "@onepix/research";
import { z } from "zod";

import {
  ExternalSearchError,
  normalizeExternalSearchPage,
  requestExternalSearch,
  type ExternalSearchAdapterDependencies,
} from "./external-search-common.js";

const tavilyResponseSchema = z.object({
  results: z.array(z.object({
    content: z.string(),
    published_date: z.string().nullable().optional(),
    title: z.string(),
    url: z.string(),
  }).passthrough()).max(100),
}).passthrough();

export class TavilySearchAdapter implements WebSearchPort {
  constructor(private readonly dependencies: ExternalSearchAdapterDependencies) {}

  async search(
    rawRequest: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    const request = webSearchRequestSchema.parse(rawRequest);
    const credential = await this.dependencies.credential();
    if (credential.trim() === "") throw new ExternalSearchError("invalid_credential");
    const body = await requestExternalSearch(this.dependencies, {
      body: {
        include_answer: false,
        include_images: false,
        include_raw_content: false,
        max_results: request.max_results,
        query: request.query,
        safe_search: true,
        search_depth: "basic",
        topic: "general",
        ...(request.freshness_days === undefined
          ? {}
          : { start_date: freshnessDate(this.dependencies.clock.now(), request.freshness_days) }),
      },
      headers: {
        authorization: `Bearer ${credential}`,
        "content-type": "application/json",
      },
      method: "POST",
      url: "https://api.tavily.com/search",
    }, signal);
    const parsed = tavilyResponseSchema.safeParse(body);
    if (!parsed.success) throw new ExternalSearchError("invalid_response");
    return normalizeExternalSearchPage({
      candidates: parsed.data.results.map((result) => ({
        publishedAt: result.published_date ?? null,
        snippet: result.content,
        title: result.title,
        url: result.url,
      })),
      clock: this.dependencies.clock,
      providerId: "tavily",
      request,
    });
  }
}

function freshnessDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}
