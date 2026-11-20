import { standardAuthoringPlan } from "../authoring-plan.js";
import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardVisualPromptArraySchema } from "../safety.js";
import type { StandardServices } from "../services.js";
import { parseStandardSetupContext } from "./state.js";
import { compileStylePrompt } from "@onepix/application";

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
  const stylePlan = context.resolved_style_plan ?? await services.composition?.resolveStylePlan?.({ task_id: context.task_id, pipeline_id: "standard", context,
    shots: plan.shots.map(shot => ({ id: shot.id, kind: shot.visual_kind, existing: Boolean(shot.source || shot.source_artifact || shot.source_work), locked: false, ...(shot.visual_motion ? { visual_motion: shot.visual_motion } : {}) })),
  }, signal);
  if (stylePlan?.shots.some(shot => shot.guidance) && !services.composition?.recordStyleExecution) throw Error("Style generation requires its original execution evidence owner");
  const prompts: (string | null)[] = context.narrations.map(() => null);
  for (const category of ["image", "video"] as const) {
    const indices = plan.shots.flatMap((shot, index) => {
      if (shot.visual_kind !== category || shot.source || shot.source_artifact || shot.source_work) return [];
      // The authored video prompt can contain the exact lines performed in its own soundtrack.
      if (category === "video" && shot.source_audio && shot.source_audio.gain > 0 && shot.visual_intent) {
        prompts[index] = compileStylePrompt(shot.visual_intent, stylePlan, shot.id);
        return [];
      }
      return [index];
    });
    if (!indices.length) continue;
    const visualIntents = indices.map(index => ({ shot_id: plan.shots[index]!.id, intent: plan.shots[index]!.visual_intent ?? "" }));
    const generated = standardVisualPromptArraySchema.safeParse(await services.content.visualPrompts({
      task_id: context.task_id,
      category, max_words: context.input.visual.max_prompt_words ?? 0, min_words: context.input.visual.min_prompt_words ?? 0,
      narrations: indices.map(index => context.narrations[index]!), source_text: context.input.text, selection: context.input.text_selection,
      ...(visualIntents.some(shot => shot.intent.length > 0) ? { visual_intents: visualIntents } : {}),
      ...(stylePlan ? { style_guidance: indices.map(index => ({ shot_id: plan.shots[index]!.id, guidance: stylePlan.shots.find(shot => shot.shot_id === plan.shots[index]!.id)?.guidance ?? "" })) } : {}),
    }, signal));
    if (!generated.success || generated.data.length !== indices.length) throw visualFailure;
    for (const [position, prompt] of generated.data.entries()) {
      const minimum = context.input.visual.min_prompt_words ?? 0, maximum = context.input.visual.max_prompt_words ?? 0;
      const count = lexicalUnitCount(prompt);
      if (count < minimum) throw visualFailure;
      prompts[indices[position]!] = compileStylePrompt(count > maximum ? clipLexicalUnits(prompt, maximum) : prompt, stylePlan, plan.shots[indices[position]!]!.id);
    }
  }
  return standardContextSchema.parse({ ...context, visual_prompts: prompts, ...(stylePlan ? { resolved_style_plan: stylePlan } : {}) });
}
