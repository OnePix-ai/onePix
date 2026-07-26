import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import type { StandardServices } from "../services.js";
import { splitFixedText } from "../split.js";

const narrationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Narration planning failed",
  retryable: false,
});

function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

export async function generateContent(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = standardContextSchema.parse(contextValue);
  const { input } = context;
  if (input.mode === "fixed") {
    const narrations = splitFixedText(input.text, input.split_mode);
    return standardContextSchema.parse({ ...context, narrations, visual_prompts: narrations.map(() => null) });
  }
  const generated = await services.content.narrations({
    max_words: input.narration_max_words,
    min_words: input.narration_min_words,
    n_scenes: input.n_scenes,
    source_text: input.text,
  }, signal);
  const narrations = [...generated].slice(0, input.n_scenes);
  if (narrations.length !== input.n_scenes || narrations.some(isBlank)) {
    throw narrationFailure;
  }
  return standardContextSchema.parse({ ...context, narrations, visual_prompts: narrations.map(() => null) });
}
