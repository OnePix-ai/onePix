import { describe, expect, test } from 'vitest';
import { contextBudgetSchema, estimateTextTokens, measurePromptContext, resolveAgentContextBudget } from '../src/context-budget.js';

describe('complete prompt context budget', () => {
  const budget = { schema_version: 1 as const, context_window_tokens: 10_000, max_output_tokens: 1_000, safety_margin_tokens: 1_000 };
  test('reserves output and safety before using input capacity and applies hysteresis bands', () => {
    expect(measurePromptContext('x'.repeat(8_000), budget)).toMatchObject({ input_budget_tokens: 8_000, input_tokens_estimate: 4_000, band: 'normal', fits: true });
    expect(measurePromptContext('x'.repeat(11_200), budget).band).toBe('prepare');
    expect(measurePromptContext('x'.repeat(12_800), budget).band).toBe('compact');
    expect(measurePromptContext('x'.repeat(16_002), budget)).toMatchObject({ band: 'overflow', fits: false });
  });
  test('counts UTF-8 content rather than assuming Chinese characters equal ASCII bytes', () => {
    expect(estimateTextTokens('视频')).toBe(3);
    expect(measurePromptContext('视频', budget).input_bytes).toBe(6);
  });
  test.each([
    [undefined, 524_288, 483_328],
    [131_072, 131_072, 90_112],
    [262_144, 262_144, 221_184],
    [1_000_000, 1_000_000, 959_040],
    [1_048_576, 1_048_576, 1_007_616],
    [2_000_000, 2_000_000, 1_048_576],
  ])('reserves output and safety within window %s and bounds the complete UTF-8 prompt', (window, expected, input) => {
    const resolved = resolveAgentContextBudget(32_768, window);
    expect(resolved).toMatchObject({ context_window_tokens: expected, max_output_tokens: 32_768, safety_margin_tokens: 8_192 });
    const prompt = 'x'.repeat(input * 2);
    expect(measurePromptContext(prompt, resolved)).toMatchObject({ fits: true, input_budget_tokens: input, band: 'compact' });
    expect(measurePromptContext(prompt + 'x', resolved)).toMatchObject({ fits: false, band: 'overflow' });
  });
  test('rejects impossible output reservations instead of silently producing a negative budget', () => {
    expect(contextBudgetSchema.safeParse({ ...budget, max_output_tokens: 9_500 }).success).toBe(false);
  });
});
