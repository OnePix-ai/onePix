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

const exaResponseSchema = z.object({
  results: z.array(z.object({
    publishedDate: z.string().nullable().optional(),
    text: z.string().optional(),
    title: z.string().nullable().optional(),
    url: z.string(),
  }).passthrough()).max(100),
}).passthrough();

export class ExaSearchAdapter implements WebSearchPort {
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
        contents: { text: { maxCharacters: 2_048 } },
        moderation: true,
        numResults: request.max_results,
        query: request.query,
        type: "auto",
        ...(request.freshness_days === undefined
          ? {}
          : { startPublishedDate: freshnessDate(this.dependencies.clock.now(), request.freshness_days) }),
      },
      headers: { "content-type": "application/json", "x-api-key": credential },
      method: "POST",
      url: "https://api.exa.ai/search",
    }, signal);
    const parsed = exaResponseSchema.safeParse(body);
    if (!parsed.success) throw new ExternalSearchError("invalid_response");
    return normalizeExternalSearchPage({
      candidates: parsed.data.results.map((result) => ({
        publishedAt: result.publishedDate ?? null,
        snippet: result.text ?? "",
        title: result.title ?? "",
        url: result.url,
      })),
      clock: this.dependencies.clock,
      providerId: "exa",
      request,
    });
  }
}

function freshnessDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}
