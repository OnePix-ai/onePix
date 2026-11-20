import { AuthoredCompositionPlanError } from "../../authoring-plan.js";
import {explicitSilentNarrations} from "../silence.js";
import {standardAuthoringPlan} from "../authoring-plan.js";
import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardNarrationArraySchema } from "../safety.js";
import type { StandardServices } from "../services.js";
import { splitFixedText } from "../split.js";
import { parseStandardSetupContext } from "./state.js";

const narrationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Narration planning failed",
  retryable: false,
});

export async function generateContent(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = parseStandardSetupContext(contextValue);
  const { input } = context;
  const silence=explicitSilentNarrations(input);
  if(silence){
    const parsed=standardContextSchema.safeParse({...context,narrations:silence,visual_prompts:silence.map(()=>null)});
    if(!parsed.success)throw narrationFailure;
    try { standardAuthoringPlan(parsed.data); }
    catch (error) {
      throw { code: "WORKFLOW_FAILED", message: error instanceof AuthoredCompositionPlanError ? error.message : "Invalid authored composition", retryable: false };
    }
    return parsed.data;
  }
  if (input.mode === "fixed") {
    const narrations = splitFixedText(input.text, input.split_mode);
    const parsed = standardContextSchema.safeParse({
      ...context,
      narrations,
      visual_prompts: narrations.map(() => null),
    });
    if (!parsed.success) throw narrationFailure;
    return parsed.data;
  }
  const generated = standardNarrationArraySchema.safeParse(
    await services.content.narrations({
      task_id: context.task_id,
      max_words: input.narration_max_words,
      min_words: input.narration_min_words,
      n_scenes: input.n_scenes,
      source_text: input.text,
      selection: input.text_selection,
    }, signal),
  );
  if (!generated.success) throw narrationFailure;
  const narrations = generated.data.slice(0, input.n_scenes);
  if (narrations.length !== input.n_scenes) throw narrationFailure;
  const parsed = standardContextSchema.safeParse({
    ...context,
    narrations,
    visual_prompts: narrations.map(() => null),
  });
  if (!parsed.success) throw narrationFailure;
  return parsed.data;
}
