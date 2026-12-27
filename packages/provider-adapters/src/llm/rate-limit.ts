import { createHash } from "node:crypto";

import type { ProviderRateLimitDiagnosticV1 } from "@onepix/model-ports";
import { z } from "zod";

import { parseBoundedProviderJson } from "../core/provider-json.js";
import type { ProviderHttpResponse } from "../http/contracts.js";

const MAX_ERROR_BYTES = 16 * 1024;
type Reason = ProviderRateLimitDiagnosticV1["reason"];

// Only exact structured codes are evidence. The generic rate_limit_exceeded code
// and free-form messages do not identify the exhausted limit.
const reasons = new Map<string, Reason>([
  ["insufficient_quota", "quota"],
  ["quota_exceeded", "quota"],
  ["billing_hard_limit_reached", "quota"],
  ["Throttling.AllocationQuota", "quota"],
  ["AllocationQuota.FreeTierOnly", "quota"],
  ["QuotaExceeded.AgentPlanQuotaExceeded", "quota"],
  ["AccountQuotaExceeded", "quota"],
  ["ModelAccountTpdRateLimitExceeded", "quota"],
  ["tokens", "tokens"],
  ["tokens_per_minute", "tokens"],
  ["token_rate_limit_exceeded", "tokens"],
  ["ModelAccountTpmRateLimitExceeded", "tokens"],
  ["RateLimitExceeded.EndpointTPMExceeded", "tokens"],
  ["requests", "requests"],
  ["requests_per_minute", "requests"],
  ["request_rate_limit_exceeded", "requests"],
  ["ModelAccountRpmRateLimitExceeded", "requests"],
  ["APIAccountRpmRateLimitExceeded", "requests"],
  ["RateLimitExceeded.EndpointRPMExceeded", "requests"],
  ["RequestBurstTooFast", "requests"],
  ["concurrency", "concurrency"],
  ["concurrency_limit_exceeded", "concurrency"],
  ["ModelAccountConcurrentRequestsLimitExceeded", "concurrency"],
  ["InflightBatchsizeExceeded", "concurrency"],
]);

const fields = z.object({
  code: z.unknown(),
  type: z.unknown(),
  request_id: z.unknown(),
}).partial();
const envelope = fields.extend({ error: fields.nullish() });

function readEnvelope(body: Uint8Array, size: number) {
  if (size === 0 || size > MAX_ERROR_BYTES) return;
  try {
    const copy = new Uint8Array(size);
    Uint8Array.prototype.set.call(copy, body);
    return envelope.safeParse(parseBoundedProviderJson(copy)).data;
  } catch {
    // An invalid error body does not invalidate the HTTP status or headers.
    return;
  }
}

export function singleHeader(headers: ProviderHttpResponse["headers"], name: string): string | undefined {
  const matches = Object.keys(headers).filter(key => key.toLowerCase() === name);
  return matches.length === 1 ? headers[matches[0]!] : undefined;
}

function requestIdHash(id: unknown): string | undefined {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,128}$/u.test(id) ||
      /^(?:sk[-_]|gh[pousr]_|AKIA|ASIA|AIza|Bearer|api[-_]?key|authorization)/iu.test(id)) return;
  return createHash("sha256").update(id).digest("hex").slice(0, 12);
}

function resetDuration(value: string | undefined): number | undefined {
  if (!value) return;
  // OpenAI reset headers carry a duration, potentially with several units.
  const parts = /^(?:(\d{1,10})h)?(?:(\d{1,12})m)?(?:(\d{1,13})(?:\.(\d{1,3}))?s)?(?:(\d{1,16})ms)?$/u.exec(value);
  if (!parts || (parts[4] && parts[5])) return;
  const ms = Number(parts[1] ?? 0) * 3_600_000 + Number(parts[2] ?? 0) * 60_000 +
    Number(parts[3] ?? 0) * 1_000 + Number((parts[4] ?? "").padEnd(3, "0")) + Number(parts[5] ?? 0);
  return Number.isSafeInteger(ms) ? ms : undefined;
}

export function rateLimitDiagnostic(
  { body, body_byte_length, headers }: Pick<ProviderHttpResponse, "body" | "headers"> & { body_byte_length: number },
): ProviderRateLimitDiagnosticV1 {
  const data = readEnvelope(body, body_byte_length);
  const observed = new Set<Reason>();
  for (const field of [data?.code, data?.type, data?.error?.code, data?.error?.type]) {
    const reason = typeof field === "string" ? reasons.get(field) : undefined;
    if (reason) observed.add(reason);
  }
  const resets: number[] = [];
  const seconds = singleHeader(headers, "ratelimit-reset");
  if (seconds && /^\d{1,13}$/u.test(seconds)) {
    const delta = Number(seconds) * 1_000;
    if (Number.isSafeInteger(delta)) resets.push(delta);
  }
  // A reset for a non-exhausted dimension says nothing about this refusal.
  // Multiple exhausted dimensions all have to recover before another attempt.
  for (const unit of ["tokens", "requests"] as const) {
    if (singleHeader(headers, `x-ratelimit-remaining-${unit}`) === "0") observed.add(unit);
    if (!observed.has(unit)) continue;
    const reset = resetDuration(singleHeader(headers, `x-ratelimit-reset-${unit}`));
    if (reset !== undefined) resets.push(reset);
  }
  // An explicit quota refusal always prevents an automatic retry.
  const reason = observed.has("quota") ? "quota" : observed.size === 1 ? [...observed][0]! : "unknown";
  const hash = requestIdHash(singleHeader(headers, "x-request-id") ?? singleHeader(headers, "request-id") ??
    data?.request_id ?? data?.error?.request_id);
  return {
    schema_version: 1, http_status: 429, reason,
    ...(hash === undefined ? {} : { request_id_hash: hash }),
    ...(resets.length ? { reset_after_ms: Math.max(...resets) } : {}),
  };
}

/** An SSE request can return a plain JSON refusal before the first event. */
export async function readRateLimitStream(body: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const bytes = new Uint8Array(MAX_ERROR_BYTES);
  let size = 0;
  try {
    for await (const chunk of body) {
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > MAX_ERROR_BYTES - size) return new Uint8Array();
      bytes.set(chunk, size);
      size += chunk.byteLength;
    }
    return bytes.subarray(0, size);
  } catch {
    return new Uint8Array();
  }
}
