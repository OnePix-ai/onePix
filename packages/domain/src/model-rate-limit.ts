import { z } from "zod";

const milliseconds = z.number().int().safe().nonnegative();
const attempt = z.number().int().safe().positive();

/** Only structured HTTP 429 evidence. Never retain provider messages or raw identifiers. */
const observation = z.object({
  schema_version: z.literal(1),
  http_status: z.literal(429),
  reason: z.enum(["quota", "tokens", "requests", "concurrency", "unknown"]),
  request_id_hash: z.string().regex(/^[a-f0-9]{12}$/u).optional(),
  reset_after_ms: milliseconds.optional(),
}).strict();
export const providerRateLimitDiagnosticV1Schema = observation.readonly();
export type ProviderRateLimitDiagnosticV1 = z.infer<typeof providerRateLimitDiagnosticV1Schema>;

/** Model identifiers are copied into public diagnostics. Reject URLs, credentials and arbitrary text. */
const modelId = z.string().max(128)
  .regex(/^[a-z0-9][a-z0-9._+@:-]*(?:\/[a-z0-9][a-z0-9._+@:-]*)?$/iu)
  .refine(value => !value.includes(":/") &&
    !/(?:^|[^a-z0-9])(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|Bearer|api[_-]?key|authorization|eyJ[\w-]+\.)/iu.test(value));

export const creationModelRateLimitSchema = observation.partial({http_status:true}).extend({
  model_id: modelId.optional(),
  attempt,
  retry_after_ms: milliseconds.optional(),
  delay_ms: milliseconds.optional(),
  retry_at: z.iso.datetime({offset:true}).optional(),
  outcome: z.enum(["retrying", "paused"]),
});
export type CreationModelRateLimit = z.infer<typeof creationModelRateLimitSchema>;

// A historical retry reason alone proves neither an HTTP status nor a scheduled retry.
export const conversationModelRateLimitSchema = creationModelRateLimitSchema.extend({
  outcome: z.enum(["limited", "retrying", "paused"]),
});
export type ConversationModelRateLimit = z.infer<typeof conversationModelRateLimitSchema>;
