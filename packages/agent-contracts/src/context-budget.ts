import { textOutputTokenAllowance } from '@onepix/model-ports/text-reasoning';
import { z } from 'zod';

const DEFAULT_CONTEXT_WINDOW_TOKENS = 131_072;
const BYTES_PER_ESTIMATED_TOKEN = 2;

const tokens = z.number().int().safe().positive().max(2_097_152);
export const contextBudgetSchema = z.object({
  schema_version: z.literal(1),
  context_window_tokens: tokens,
  max_output_tokens: tokens.max(32_768),
  safety_margin_tokens: z.number().int().safe().nonnegative().max(32_768),
}).strict().refine(value => value.context_window_tokens > value.max_output_tokens + value.safety_margin_tokens,
  'Output reservation and safety margin must leave input capacity');
export type ContextBudgetV1 = z.infer<typeof contextBudgetSchema>;
export const contextMeasurementSchema = z.object({
  schema_version: z.literal(1), input_bytes: z.number().int().safe().nonnegative(),
  input_tokens_estimate: z.number().int().safe().nonnegative(), input_budget_tokens: tokens,
  utilization: z.number().finite().nonnegative(), fits: z.boolean(),
  band: z.enum(['normal', 'prepare', 'compact', 'overflow']),
  estimation: z.literal('utf8-conservative-v1'),
}).strict();
export type ContextMeasurementV1 = z.infer<typeof contextMeasurementSchema>;

export function resolveAgentContextBudget(maxOutputTokens: number, contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS): ContextBudgetV1 {
  return contextBudgetSchema.parse({
    schema_version: 1,
    context_window_tokens: contextWindowTokens,
    max_output_tokens: textOutputTokenAllowance(maxOutputTokens, contextWindowTokens),
    safety_margin_tokens: Math.min(8192, Math.floor(contextWindowTokens / 8)),
  });
}

export function effectiveInputTokenBudget(budget: ContextBudgetV1): number {
  const promptByteLimit = (budget.context_window_tokens >= 400_000 ? 1024 : 512) * 1024;
  return Math.min(
    budget.context_window_tokens - budget.max_output_tokens - budget.safety_margin_tokens,
    promptByteLimit / BYTES_PER_ESTIMATED_TOKEN,
  );
}

/** Deliberately conservative shared estimate, not a vendor tokenizer or billable usage. */
export function estimateTextTokens(text: string): number { return Math.ceil(new TextEncoder().encode(text).byteLength / BYTES_PER_ESTIMATED_TOKEN); }
export function measurePromptContext(prompt: string, rawBudget: ContextBudgetV1): ContextMeasurementV1 {
  const budget = contextBudgetSchema.parse(rawBudget);
  const input_bytes = new TextEncoder().encode(prompt).byteLength;
  const input_tokens_estimate = Math.ceil(input_bytes / BYTES_PER_ESTIMATED_TOKEN);
  const input_budget_tokens = effectiveInputTokenBudget(budget);
  const utilization = input_tokens_estimate / input_budget_tokens;
  const fits = input_tokens_estimate <= input_budget_tokens;
  return { schema_version: 1, input_bytes, input_tokens_estimate, input_budget_tokens, utilization, fits,
    band: !fits ? 'overflow' : utilization >= .8 ? 'compact' : utilization >= .7 ? 'prepare' : 'normal',
    estimation: 'utf8-conservative-v1' };
}
