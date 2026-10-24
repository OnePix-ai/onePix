import { describe, expect, test } from 'vitest';
import { contextBudgetSchema, estimateTextTokens, measurePromptContext } from '../src/context-budget.js';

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
  test('keeps the independent byte guard even with a very large declared context window', () => {
    expect(measurePromptContext('x'.repeat(512 * 1024 + 1), { ...budget, context_window_tokens: 2_000_000 })).toMatchObject({ fits: false, band: 'overflow' });
  });
  test('rejects impossible output reservations instead of silently producing a negative budget', () => {
    expect(contextBudgetSchema.safeParse({ ...budget, max_output_tokens: 9_500 }).success).toBe(false);
  });
});
