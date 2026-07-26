import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import type { StandardServices } from "../services.js";

const visualFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Visual prompt planning failed",
  retryable: false,
});

function hasBoundedWordCount(value: string, min: number, max: number): boolean {
  const text = value.trim();
  if (text.length === 0) return false;
  const count = text.split(/\s+/u).length;
  return count >= min && count <= max;
}

export async function planVisuals(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = standardContextSchema.parse(contextValue);
  if (context.template_category === "static") {
    return standardContextSchema.parse({ ...context, visual_prompts: context.narrations.map(() => null) });
  }
  if (context.template_category === null || context.template === null) {
    throw visualFailure;
  }
  const prompts = await services.content.visualPrompts({
    category: context.template_category,
    max_words: context.input.visual.max_prompt_words ?? 0,
    min_words: context.input.visual.min_prompt_words ?? 0,
    narrations: context.narrations,
    source_text: context.input.text,
  }, signal);
  if (
    prompts.length !== context.narrations.length ||
    prompts.some((prompt) => !hasBoundedWordCount(
      prompt,
      context.input.visual.min_prompt_words ?? 0,
      context.input.visual.max_prompt_words ?? 0,
    ))
  ) {
    throw visualFailure;
  }
  return standardContextSchema.parse({
    ...context,
    visual_prompts: prompts.map((prompt) => `${context.template!.visual_prompt_prefix}${prompt}`),
  });
}
