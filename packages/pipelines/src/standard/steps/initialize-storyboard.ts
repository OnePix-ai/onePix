import { standardAuthoringPlan } from "../authoring-plan.js";
import { storyboardSchema } from "@onepix/domain";

import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardRegistryIdentitySchema } from "../descriptors.js";
import type { StandardPlanningRuntime } from "../services.js";
import {
  parseStandardSetupContext,
  standardPlanningStateFailure,
} from "./state.js";

function workflowIdentity(input: StandardContextV1["input"]): string | null {
  if (input.speech?.mode !== "workflow") return null;
  if (input.speech.selection.workflow_id === undefined) return null;
  const parsed = standardRegistryIdentitySchema.safeParse(
    input.speech.selection.workflow_id,
  );
  if (!parsed.success) throw standardPlanningStateFailure;
  return parsed.data;
}

export async function initializeStoryboard(
  contextValue: StandardContextV1,
  runtime: StandardPlanningRuntime,
): Promise<StandardContextV1> {
  const context = parseStandardSetupContext(contextValue);
  if (context.title === null) throw standardPlanningStateFailure;
  const template = context.template;
  const createdAt = runtime.clock.now().toISOString();
  const plan = standardAuthoringPlan(context);
  const storyboard = storyboardSchema.parse({
    config: {
      api_video_params: template.default_parameters,
      frame_template: template.frame_template,
      max_image_prompt_words: context.input.visual.max_prompt_words,
      max_narration_words: context.input.mode === "generate" ? context.input.narration_max_words : 0,
      media_height: plan.output.height,
      media_width: plan.output.width,
      media_workflow: template.media_workflow,
      min_image_prompt_words: context.input.visual.min_prompt_words,
      min_narration_words: context.input.mode === "generate" ? context.input.narration_min_words : 0,
      n_storyboard: context.narrations.length,
      ref_audio: context.input.speech?.reference_audio?.id ?? null,
      task_id: context.task_id,
      template_params: context.input.template_params,
      tts_inference_mode: context.input.speech?.mode ?? "none",
      tts_speed: context.input.speech?.speed ?? null,
      tts_workflow: workflowIdentity(context.input),
      video_fps: plan.output.fps.numerator / plan.output.fps.denominator,
      voice_id: context.input.speech?.voice_id ?? null,
    },
    frames: context.narrations.map((narration, index) => ({
      audio_path: null,
      composed_image_path: null,
      created_at: createdAt,
      duration: 0,
      image_path: null,
      image_prompt: context.visual_prompts[index],
      index,
      media_type: plan.shots[index]!.visual_kind === "graphic" ? null : plan.shots[index]!.visual_kind,
      narration,
      video_path: null,
      video_segment_path: null,
    })),
    title: context.title,
    total_duration: 0,
  });
  return standardContextSchema.parse({ ...context, storyboard });
}
