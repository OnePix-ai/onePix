import { assetBasedAuthoringPlan } from "../authoring-plan.js";
import { storyboardSchema } from "@onepix/domain";

import { assetBasedContextSchema, type AssetBasedContextV1 } from "../contracts.js";
import type { AssetBasedPlanningRuntime } from "../services.js";
import {
  assetBasedPlanningStateFailure,
  deepFreezeAssetBased,
  parseAssetBasedPlannedContext,
} from "./state.js";

export async function initializeAssetBasedStoryboard(
  contextValue: unknown,
  runtime: AssetBasedPlanningRuntime,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedPlannedContext(contextValue);
  if (context.task_id !== runtime.taskId) throw assetBasedPlanningStateFailure;
  const now = runtime.clock.now().toISOString();
  const animation = context.input.animation;
  const speech = context.input.speech;
  const plan = assetBasedAuthoringPlan(context);
  const storyboard = storyboardSchema.parse({
    completed_at: null,
    config: {
      api_video_params: animation.mode === "provider" ? animation.parameters : null,
      frame_template: context.template!.frame_template,
      max_image_prompt_words: 60,
      max_narration_words: 50,
      media_height: plan.output.height,
      media_width: plan.output.width,
      media_workflow: animation.mode === "provider"
        ? animation.selection.workflow_id ?? null
        : null,
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: context.scenes.length,
      ref_audio: speech?.reference_audio?.id ?? null,
      task_id: context.task_id,
      template_params: context.input.template_params,
      tts_inference_mode: speech?.mode ?? "none",
      tts_speed: speech?.speed ?? null,
      tts_workflow: speech?.mode === "workflow"
        ? speech.selection.workflow_id ?? null
        : null,
      video_fps: plan.output.fps.numerator / plan.output.fps.denominator,
      voice_id: speech?.voice_id ?? null,
    },
    created_at: now,
    final_video_path: null,
    frames: context.scenes.map((scene, index) => ({
      audio_path: null,
      composed_image_path: null,
      created_at: now,
      duration: 0,
      image_path: null,
      image_prompt: null,
      index,
      media_type: scene.asset.kind,
      narration: scene.narrations.join(" "),
      video_path: null,
      video_segment_path: null,
    })),
    title: context.title,
    total_duration: 0,
  });
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    storyboard,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}
