import { createHash } from "node:crypto";

import {
  canonicalResearchUrlSchema,
  webSearchResultPageSchema,
  type WebSearchRequestV1,
  type WebSearchResultPageV1,
} from "@onepix/research";

import { canonicalProviderJson } from "../core/canonical-json.js";

export type ExternalSearchFailureCode =
  | "billing"
  | "cancelled"
  | "forbidden"
  | "invalid_credential"
  | "invalid_response"
  | "network"
  | "quota"
  | "rate_limited"
  | "timeout"
  | "unsafe_url"
  | "upstream";

export class ExternalSearchError extends Error {
  readonly code: ExternalSearchFailureCode;

  constructor(code: ExternalSearchFailureCode) {
    super("External search request failed");
    this.code = code;
    this.name = "ExternalSearchError";
  }
}

export interface ExternalSearchTransportRequest {
  readonly body: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: "POST";
  readonly url: string;
}

export interface ExternalSearchTransportResponse {
  readonly body: unknown;
  readonly status: number;
}

export interface ExternalSearchTransport {
  request(
    request: ExternalSearchTransportRequest,
    signal: AbortSignal,
    acceptResponseBytes?: (bytes: number) => Promise<void>,
  ): Promise<ExternalSearchTransportResponse>;
}

export interface ExternalSearchClock {
  now(): Date;
}

export interface ExternalSearchAdapterDependencies {
  readonly clock: ExternalSearchClock;
  credential(): Promise<string>;
  readonly transport: ExternalSearchTransport;
}

export interface ExternalSearchCandidate {
  readonly publishedAt?: string | null;
  readonly snippet: string;
  readonly title: string;
  readonly url: string;
}

export async function requestExternalSearch(
  dependencies: ExternalSearchAdapterDependencies,
  request: ExternalSearchTransportRequest,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  let response: ExternalSearchTransportResponse;
  try {
    response = await dependencies.transport.request(request, signal);
  } catch (error) {
    if (error instanceof ExternalSearchError) throw error;
    if (signal.aborted) throw new ExternalSearchError("cancelled");
    throw new ExternalSearchError("network");
  }
  if (response.status >= 200 && response.status < 300) return response.body;
  throw new ExternalSearchError(statusFailure(response.status));
}

export function normalizeExternalSearchPage(input: {
  readonly candidates: readonly ExternalSearchCandidate[];
  readonly clock: ExternalSearchClock;
  readonly providerId: "exa" | "tavily";
  readonly request: WebSearchRequestV1;
}): WebSearchResultPageV1 {
  const seen = new Set<string>();
  const results = [];
  for (const candidate of input.candidates) {
    const canonicalUrl = canonicalExternalUrl(candidate.url);
    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    const title = truncateUtf8(
      candidate.title.trim() || (input.providerId === "exa" ? new URL(canonicalUrl).hostname : ""),
      512,
    );
    if (title === "") throw new ExternalSearchError("invalid_response");
    results.push({
      canonical_url: canonicalUrl,
      published_at: normalizePublishedAt(candidate.publishedAt),
      result_id: `source_${sha256(canonicalUrl).slice(0, 16)}`,
      snippet: truncateUtf8(candidate.snippet.trim(), 2_048),
      title,
    });
    if (results.length >= input.request.max_results) break;
  }
  const pageWithoutDigest = {
    fetched_at: input.clock.now().toISOString(),
    provider_id: input.providerId,
    query: input.request.query,
    results,
    schema_version: 1 as const,
  };
  try {
    return webSearchResultPageSchema.parse({
      ...pageWithoutDigest,
      page_digest: sha256(canonicalProviderJson(pageWithoutDigest)),
    });
  } catch (error) {
    if (error instanceof ExternalSearchError) throw error;
    throw new ExternalSearchError("invalid_response");
  }
}

function canonicalExternalUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    const parsed = canonicalResearchUrlSchema.safeParse(url.toString());
    if (!parsed.success) throw new ExternalSearchError("unsafe_url");
    return parsed.data;
  } catch (error) {
    if (error instanceof ExternalSearchError) throw error;
    throw new ExternalSearchError("unsafe_url");
  }
}

function normalizePublishedAt(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function statusFailure(status: number): ExternalSearchFailureCode {
  if (status === 401) return "invalid_credential";
  if (status === 402) return "billing";
  if (status === 403) return "forbidden";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "rate_limited";
  if (status === 432) return "quota";
  if (status === 433) return "billing";
  if (status >= 500) return "upstream";
  return "invalid_response";
}

function truncateUtf8(value: string, maximumBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maximumBytes) return value;
  let result = "";
  for (const character of value) {
    if (encoder.encode(result + character).byteLength > maximumBytes) break;
    result += character;
  }
  return result;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
