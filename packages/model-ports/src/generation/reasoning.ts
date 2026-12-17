import { z } from "zod";

export const textReasoningModeSchema = z.enum(["auto", "fast", "deep"]);
export type TextReasoningMode = z.infer<typeof textReasoningModeSchema>;
export const textReasoningRequestV1Schema = z.object({
  schema_version: z.literal(1),
  mode: textReasoningModeSchema,
  effort: z.enum(["low", "high"]).optional(),
}).strict();
export type TextReasoningRequestV1 = z.infer<typeof textReasoningRequestV1Schema>;

const jsonMode = z.enum(["unknown", "supported", "requires-disabled"]);
const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const modelReasoningCapabilityV1Schema = z.discriminatedUnion("dialect", [
  z.object({ schema_version: z.literal(1), dialect: z.literal("provider-default") }).strict(),
  z.object({ schema_version: z.literal(1), dialect: z.literal("reasoning-effort"), json_mode: jsonMode,
    efforts: z.array(effort).min(1).max(7).readonly().refine(values => new Set(values).size === values.length, "Reasoning efforts must be unique") }).strict(),
  z.object({ schema_version: z.literal(1), dialect: z.literal("enable-thinking"), json_mode: jsonMode }).strict(),
  z.object({ schema_version: z.literal(1), dialect: z.literal("thinking-budget"), json_mode: jsonMode,
    minimum_budget_tokens: z.number().int().positive().max(32767), maximum_budget_tokens: z.number().int().positive().max(32767) }).strict()
    .refine(value => value.minimum_budget_tokens <= value.maximum_budget_tokens, "Thinking budget range is invalid"),
]);
export type ModelReasoningCapabilityV1 = z.infer<typeof modelReasoningCapabilityV1Schema>;
export const DEFAULT_TEXT_CONTEXT_WINDOW_TOKENS = 524_288;
export const MAX_TEXT_GENERATION_PROMPT_BYTES = 2 * 1_024 * 1_024;
export const modelContextWindowTokensSchema = z.number().int().positive().max(2_097_152);
/** Native-selected request combination. No arbitrary wire parameters cross this boundary. */
export const textExecutionConfigV1Schema = z.object({
  schema_version: z.literal(1),
  protocol: z.enum(["chat-completions", "responses"]),
  response_format: z.enum(["text", "json"]),
  reasoning: textReasoningRequestV1Schema.optional(),
  max_output_tokens: z.number().int().positive().max(32768).optional(),
}).strict();
export type TextExecutionConfigV1 = z.infer<typeof textExecutionConfigV1Schema>;

export const modelTextSettingsSchema = z.object({
  model_id: z.string().min(1).max(128),
  vision_override: z.boolean().nullable().optional(),
  context_window_tokens: modelContextWindowTokensSchema.nullable().optional(),
  reasoning_capability: modelReasoningCapabilityV1Schema.nullable().optional(),
}).strict();
export type ModelTextSettings = z.infer<typeof modelTextSettingsSchema>;
export const textReasoningEffectiveV1Schema = z.object({
  schema_version: z.literal(1), mode: textReasoningModeSchema, effort: z.enum(["low", "high"]),
  effective: z.string().min(1).max(64).regex(/^[a-z0-9-]+$/u), fallback: z.enum(["provider-default", "json-disabled"]).optional(),
}).strict();
export type TextReasoningEffectiveV1 = z.infer<typeof textReasoningEffectiveV1Schema>;

const planningVerification = z.object({
  state: z.enum(["unknown", "supported", "unsupported"]),
  execution_fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  reasoning_effective: textReasoningEffectiveV1Schema.optional(),
  rejection_reason: z.literal("parameter-rejected").optional(),
}).strict();
export const planningVerificationConfigurationsSchema = z.object({ auto: planningVerification, fast: planningVerification, deep: planningVerification }).strict();
export type PlanningVerificationConfigurations = z.infer<typeof planningVerificationConfigurationsSchema>;

/** Shared selection for protocol encoders and the model settings preview. */
export function selectTextReasoningEffort(
  capability: Extract<ModelReasoningCapabilityV1, { dialect: "reasoning-effort" }>,
  request: Pick<TextReasoningRequestV1, "mode" | "effort">,
): Extract<ModelReasoningCapabilityV1, { dialect: "reasoning-effort" }>["efforts"][number] {
  const ranked = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
  const supported = ranked.filter(effort => capability.efforts.includes(effort));
  if (supported.length === 0) throw new TypeError("Reasoning declaration has no supported effort");
  if (request.mode === "deep") return supported.at(-1)!;
  const target = request.mode === "fast" || request.effort === "low" ? "low" : "high";
  return supported.sort((left, right) =>
    Math.abs(ranked.indexOf(left) - ranked.indexOf(target)) - Math.abs(ranked.indexOf(right) - ranked.indexOf(target)),
  )[0]!;
}

/** The same output reserve must bound verification and the actual model call. */
export function textOutputTokenAllowance(maxOutputTokens: number, contextWindowTokens = DEFAULT_TEXT_CONTEXT_WINDOW_TOKENS): number {
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 ||
      !Number.isSafeInteger(contextWindowTokens) || contextWindowTokens <= 0) {
    throw new TypeError("Text context allowance is invalid");
  }
  return Math.min(maxOutputTokens, 32_768, Math.max(1, Math.floor(contextWindowTokens / 4)));
}
