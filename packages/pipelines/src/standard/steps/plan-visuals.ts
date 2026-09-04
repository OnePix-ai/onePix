import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardVisualPromptArraySchema } from "../safety.js";
import type { StandardServices } from "../services.js";
import { parseStandardSetupContext } from "./state.js";

const visualFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Visual prompt planning failed",
  retryable: false,
});

const cjkCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const lexicalCharacter = /[\p{L}\p{N}]/u;
const lexicalJoiner = /['’-]/u;

function lexicalUnitCount(value: string): number {
  const characters = [...value.trim()];
  let count = 0;
  let insideNonCjkWord = false;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index]!;
    if (cjkCharacter.test(character)) {
      count += 1;
      insideNonCjkWord = false;
    } else if (lexicalCharacter.test(character)) {
      if (!insideNonCjkWord) count += 1;
      insideNonCjkWord = true;
    } else {
      const next = characters[index + 1];
      insideNonCjkWord = insideNonCjkWord &&
        lexicalJoiner.test(character) &&
        next !== undefined &&
        lexicalCharacter.test(next) &&
        !cjkCharacter.test(next);
    }
  }
  return count;
}

function clipLexicalUnits(value: string, maximum: number): string {
  const characters = [...value.trim()];
  let acceptedEnd = 0;
  let count = 0;
  let insideNonCjkWord = false;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index]!;
    const isCjk = cjkCharacter.test(character);
    const isLexical = lexicalCharacter.test(character);
    const startsUnit = isCjk || (isLexical && !insideNonCjkWord);
    if (startsUnit && count >= maximum) break;
    if (startsUnit) count += 1;

    if (isCjk) {
      insideNonCjkWord = false;
      acceptedEnd = index + 1;
    } else if (isLexical) {
      insideNonCjkWord = true;
      acceptedEnd = index + 1;
    } else {
      const next = characters[index + 1];
      insideNonCjkWord = insideNonCjkWord &&
        lexicalJoiner.test(character) &&
        next !== undefined &&
        lexicalCharacter.test(next) &&
        !cjkCharacter.test(next);
      if (insideNonCjkWord) acceptedEnd = index + 1;
    }
  }
  return characters.slice(0, acceptedEnd).join("");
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
  const minimum = context.input.visual.min_prompt_words ?? 0;
  const maximum = context.input.visual.max_prompt_words ?? 0;
  if (prompts.length !== context.narrations.length) {
    throw visualFailure;
  }
  const boundedPrompts = prompts.map((prompt) => {
    const count = lexicalUnitCount(prompt);
    if (count < minimum) throw visualFailure;
    return count > maximum ? clipLexicalUnits(prompt, maximum) : prompt;
  });
  const parsed = standardContextSchema.safeParse({
    ...context,
    visual_prompts: boundedPrompts.map(
      (prompt) => `${context.template.visual_prompt_prefix}${prompt}`,
    ),
  });
  if (!parsed.success) throw visualFailure;
  return parsed.data;
}
