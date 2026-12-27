import { creationModelRateLimitSchema } from "@onepix/domain";
import type { ProviderFailure } from "@onepix/model-ports/provider-failure";

/** Resolved by the host, never supplied by the model. */
export interface CreationRateLimitPolicy {
  readonly maxRetries: number;
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitterRatio: number;
}

// Non-interactive hosts need no SDK. The desktop and CLI supply their shared
// route's resolved policy. The journal always imposes its own tighter limits.
const embeddedPolicy = {maxRetries: 2, initialDelayMs: 15_000, maxDelayMs: 120_000, jitterRatio: 0};

export function modelRateLimit(input: {
  failure: ProviderFailure;
  modelId: string | undefined;
  policy: CreationRateLimitPolicy | undefined;
  attempt: number;
  inputTokens: number;
  canRetry: boolean;
  now: Date;
}) {
  const {failure, attempt} = input;
  const policy = input.policy ?? embeddedPolicy;
  const diagnostic = failure.rate_limit_diagnostic;
  const model = creationModelRateLimitSchema.shape.model_id.safeParse(failure.model_id ?? input.modelId);
  const evidence = {
    schema_version: 1 as const, reason: "unknown" as const, ...diagnostic, attempt,
    ...(model.success && model.data ? {model_id:model.data} : {}),
    ...(failure.retry_after_ms === undefined ? {} : {retry_after_ms:failure.retry_after_ms}),
  };
  const serverWait = Math.max(failure.retry_after_ms ?? 0, diagnostic?.reset_after_ms ?? 0);
  const ceiling = Math.min(policy.maxDelayMs, 120_000);
  // Retrying a very large prompt can consume the entire next token window.
  const large = input.inputTokens >= 128_000;
  const canWait = input.canRetry && failure.retryable && failure.phase === "submit" &&
    evidence.reason !== "quota" && attempt <= Math.min(policy.maxRetries, large ? 1 : 2) &&
    serverWait <= ceiling;
  if (canWait) {
    const base = policy.initialDelayMs * (large ? 2 : 1) * 2 ** (attempt - 1);
    const jitter = 1 + (2 * Math.random() - 1) * policy.jitterRatio;
    const delay_ms = Math.max(serverWait, Math.ceil(Math.min(ceiling, base * jitter)));
    return {...evidence, outcome:"retrying" as const, delay_ms,
      retry_at:new Date(input.now.getTime() + delay_ms).toISOString()};
  }
  // Never truncate the provider's lower bound into an earlier automatic retry.
  const earliest = input.now.getTime() + serverWait;
  return {...evidence, outcome:"paused" as const,
    ...(serverWait > 0 && earliest < Date.UTC(10000, 0, 1) ? {retry_at:new Date(earliest).toISOString()} : {})};
}
