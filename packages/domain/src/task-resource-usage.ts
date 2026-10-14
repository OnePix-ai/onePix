import { z } from "zod";

const counterSchema = z.number().int().safe().nonnegative();

export const taskResourceUsageSchema = z.object({
  planning_measurements: z.literal("unavailable").optional(),
  active_execution_ms: counterSchema,
  cache_eligible_lookups: counterSchema.nullable(),
  cache_hits: counterSchema.nullable(),
  first_response_ms: counterSchema.nullable(),
  generation_requests: counterSchema,
  input_tokens: counterSchema.nullable(),
  output_tokens: counterSchema.nullable(),
  schema_version: z.literal(1),
  token_reporting: z.enum(["complete", "partial", "not_applicable"]),
}).strict().superRefine((usage, context) => {
  const cacheUnavailable = usage.cache_hits === null &&
    usage.cache_eligible_lookups === null;
  const cacheAvailable = usage.cache_hits !== null &&
    usage.cache_eligible_lookups !== null;
  if (!cacheUnavailable && !cacheAvailable) {
    context.addIssue({
      code: "custom",
      message: "Cache counters must be available together",
      path: ["cache_hits"],
    });
  }
  if (
    usage.cache_hits !== null &&
    usage.cache_eligible_lookups !== null &&
    usage.cache_hits > usage.cache_eligible_lookups
  ) {
    context.addIssue({
      code: "custom",
      message: "Cache hits cannot exceed eligible lookups",
      path: ["cache_hits"],
    });
  }
  const tokensUnavailable = usage.input_tokens === null && usage.output_tokens === null;
  const tokensAvailable = usage.input_tokens !== null && usage.output_tokens !== null;
  const tokenStateMatches = usage.token_reporting === "not_applicable"
    ? tokensUnavailable
    : usage.token_reporting === "complete"
    ? tokensAvailable
    : tokensUnavailable || tokensAvailable;
  if (!tokenStateMatches) {
    context.addIssue({
      code: "custom",
      message: "Token totals do not match their reporting state",
      path: ["token_reporting"],
    });
  }
  if (usage.generation_requests === 0 && usage.first_response_ms !== null) {
    context.addIssue({
      code: "custom",
      message: "First response requires a generation request",
      path: ["first_response_ms"],
    });
  }
  if (
    usage.generation_requests === 0 &&
    usage.token_reporting !== "not_applicable"
  ) {
    context.addIssue({
      code: "custom",
      message: "Token reporting requires a generation request",
      path: ["token_reporting"],
    });
  }
});

export type TaskResourceUsageV1 = z.infer<typeof taskResourceUsageSchema>;
