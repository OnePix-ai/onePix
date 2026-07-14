import type { RetryPolicy } from "@onepix/application";
import { z } from "zod";

const retryDecisionSchema = z.discriminatedUnion("retry", [
  z.object({ retry: z.literal(false) }).strict(),
  z
    .object({ delay_ms: z.number().int().min(0).max(2_000), retry: z.literal(true) })
    .strict(),
]);

export const defaultRetryPolicy = Object.freeze<RetryPolicy>({
  decide: (error, failedAttempt) => {
    if (
      failedAttempt < 1 ||
      failedAttempt >= 3 ||
      !error.retryable ||
      error.code === "AUTH_FAILED" ||
      error.code === "INPUT_INVALID"
    ) {
      return { retry: false };
    }

    return {
      delay_ms: Math.min(100 * 2 ** (failedAttempt - 1), 2_000),
      retry: true,
    };
  },
});

export function decideRetry(
  policy: RetryPolicy,
  error: Parameters<RetryPolicy["decide"]>[0],
  failedAttempt: number,
): ReturnType<RetryPolicy["decide"]> {
  if (
    failedAttempt >= 3 ||
    !error.retryable ||
    error.code === "AUTH_FAILED" ||
    error.code === "INPUT_INVALID" ||
    error.code === "TASK_CANCELLED" ||
    error.code === "TASK_INTERRUPTED"
  ) {
    return { retry: false };
  }
  return retryDecisionSchema.parse(policy.decide(error, failedAttempt));
}

export type { RetryPolicy } from "@onepix/application";
