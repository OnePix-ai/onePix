import { z } from "zod";

const encoder = new TextEncoder();

const boundedUtf8 = (maximumBytes: number) => z.string().refine(
  (value) => encoder.encode(value).byteLength <= maximumBytes,
  { message: `Text exceeds ${maximumBytes} UTF-8 bytes` },
);

export const researchDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

export const canonicalResearchUrlSchema = z.string().max(2_048).superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({ code: "custom", message: "Research URL is invalid" });
    return;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    (url.port !== "" && url.port !== "443") ||
    url.toString() !== value
  ) {
    context.addIssue({ code: "custom", message: "Research URL must be canonical HTTPS" });
  }
});

export const webFetchRequestSchema = z.object({
  schema_version: z.literal(1),
  url: canonicalResearchUrlSchema,
}).strict();

export const webSearchRequestSchema = z.object({
  freshness_days: z.number().int().min(1).max(3_650).optional(),
  locale: z.string().regex(/^[A-Za-z]{2}(?:-[A-Za-z]{2})?$/u).optional(),
  max_results: z.number().int().min(1).max(20).default(10),
  query: boundedUtf8(400).min(1),
  safe_search: z.enum(["strict", "moderate"]).default("strict"),
  schema_version: z.literal(1),
}).strict();

export const webSearchResultSchema = z.object({
  canonical_url: canonicalResearchUrlSchema,
  published_at: z.iso.datetime({ offset: true }).nullable(),
  result_id: z.string().regex(/^source_[a-f0-9]{16}$/u),
  snippet: boundedUtf8(2_048),
  title: boundedUtf8(512).min(1),
}).strict();

export const webSearchResultPageSchema = z.object({
  fetched_at: z.iso.datetime({ offset: true }),
  page_digest: researchDigestSchema,
  provider_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
  query: boundedUtf8(400).min(1),
  results: z.array(webSearchResultSchema).max(20),
  schema_version: z.literal(1),
}).strict();

export type WebSearchRequestV1 = z.infer<typeof webSearchRequestSchema>;
export type WebSearchResultV1 = z.infer<typeof webSearchResultSchema>;
export type WebSearchResultPageV1 = z.infer<typeof webSearchResultPageSchema>;

export interface WebSearchPort {
  search(request: WebSearchRequestV1, signal: AbortSignal): Promise<WebSearchResultPageV1>;
}
