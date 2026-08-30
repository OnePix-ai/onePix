import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardVisualPromptArraySchema } from "../safety.js";
import type { StandardServices } from "../services.js";
import { parseStandardSetupContext } from "./state.js";

const visualFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Visual prompt planning failed",
  retryable: false,
});

function hasBoundedWordCount(value: string, min: number, max: number): boolean {
  const text = value.trim();
  if (text.length === 0) return false;
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const cjkCount = text.match(cjk)?.length ?? 0;
  const nonCjkWords = text
    .replace(cjk, " ")
    .match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const count = cjkCount + nonCjkWords;
  return count >= min && count <= max;
}

export async function planVisuals(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = parseStandardSetupContext(contextValue);
  if (context.template_category === "static") {
    return standardContextSchema.parse({ ...context, visual_prompts: context.narrations.map(() => null) });
  }
  const generated = standardVisualPromptArraySchema.safeParse(
    await services.content.visualPrompts({
      category: context.template_category,
      max_words: context.input.visual.max_prompt_words ?? 0,
      min_words: context.input.visual.min_prompt_words ?? 0,
      narrations: context.narrations,
      source_text: context.input.text,
      selection: context.input.text_selection,
    }, signal),
  );
  if (!generated.success) throw visualFailure;
  const prompts = generated.data;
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
  const parsed = standardContextSchema.safeParse({
    ...context,
    visual_prompts: prompts.map(
      (prompt) => `${context.template.visual_prompt_prefix}${prompt}`,
    ),
  });
  if (!parsed.success) throw visualFailure;
  return parsed.data;
}
