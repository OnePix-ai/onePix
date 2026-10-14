import { standardAuthoringPlan } from "../authoring-plan.js";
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
  const plan = standardAuthoringPlan(context);
  const prompts: (string | null)[] = context.narrations.map(() => null);
  for (const category of ["image", "video"] as const) {
    const indices = plan.shots.flatMap((shot, index) => shot.visual_kind === category && !shot.source && !shot.source_artifact && !shot.source_work ? [index] : []);
    if (!indices.length) continue;
    const generated = standardVisualPromptArraySchema.safeParse(await services.content.visualPrompts({
      task_id: context.task_id,
      category, max_words: context.input.visual.max_prompt_words ?? 0, min_words: context.input.visual.min_prompt_words ?? 0,
      narrations: indices.map(index => context.narrations[index]!), source_text: context.input.text, selection: context.input.text_selection,
    }, signal));
    if (!generated.success || generated.data.length !== indices.length) throw visualFailure;
    for (const [position, prompt] of generated.data.entries()) {
      const minimum = context.input.visual.min_prompt_words ?? 0, maximum = context.input.visual.max_prompt_words ?? 0;
      const count = lexicalUnitCount(prompt);
      if (count < minimum) throw visualFailure;
      prompts[indices[position]!] = count > maximum ? clipLexicalUnits(prompt, maximum) : prompt;
    }
  }
  return standardContextSchema.parse({ ...context, visual_prompts: prompts });
}
