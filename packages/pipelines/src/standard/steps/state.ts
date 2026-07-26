import type { PipelineStepRuntime } from "@onepix/application";

import {
  standardContextSchema,
  type StandardContextV1,
} from "../contracts.js";
import {
  standardRegistryIdentitySchema,
  type StandardTemplateDescriptor,
} from "../descriptors.js";

export const standardPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard planning state is invalid",
  retryable: false,
});

export type StandardSetupContext = StandardContextV1 & {
  readonly template: StandardTemplateDescriptor;
  readonly template_category: StandardTemplateDescriptor["category"];
};

export type StandardInitializedContext = StandardSetupContext & {
  readonly storyboard: NonNullable<StandardContextV1["storyboard"]>;
};

export function requireStandardSetupContext(
  context: StandardContextV1,
): asserts context is StandardSetupContext {
  if (
    context.template === null ||
    context.template_category === null ||
    context.template.category !== context.template_category
  ) {
    throw standardPlanningStateFailure;
  }
}

export function parseStandardSetupContext(
  value: unknown,
): StandardSetupContext {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) throw standardPlanningStateFailure;
  requireStandardSetupContext(parsed.data);
  return parsed.data;
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => jsonEqual(item, right[index]))
    );
  }
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        jsonEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

function invalidInitializedState(): never {
  throw standardPlanningStateFailure;
}

export function parseStandardInitializedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
): StandardInitializedContext {
  const context = parseStandardSetupContext(value);
  const storyboard = context.storyboard;
  const speechWorkflowId = context.input.speech.mode === "workflow"
    ? context.input.speech.selection.workflow_id
    : undefined;
  if (
    context.input.speech.mode === "workflow" &&
    (speechWorkflowId === undefined ||
      !standardRegistryIdentitySchema.safeParse(speechWorkflowId).success)
  ) {
    invalidInitializedState();
  }
  if (
    context.task_id !== runtime.taskId ||
    context.title === null ||
    storyboard === null ||
    context.final_probe !== null ||
    context.final_video !== null ||
    context.inventory.length !== 0 ||
    context.progress.completed_work !== 0 ||
    context.progress.total_work !== 1 ||
    context.warnings.length !== 0 ||
    storyboard.completed_at !== null ||
    storyboard.content_metadata !== null ||
    storyboard.created_at !== undefined ||
    storyboard.final_video_path !== null ||
    storyboard.title !== context.title ||
    storyboard.total_duration !== 0 ||
    storyboard.frames.length !== context.narrations.length
  ) {
    invalidInitializedState();
  }

  const expectedConfig = {
    api_video_params: context.template.default_parameters,
    frame_template: context.template.frame_template,
    max_image_prompt_words: context.input.visual.max_prompt_words,
    max_narration_words:
      context.input.mode === "generate"
        ? context.input.narration_max_words
        : 0,
    media_height: context.template.canvas.height,
    media_width: context.template.canvas.width,
    media_workflow: context.template.media_workflow,
    min_image_prompt_words: context.input.visual.min_prompt_words,
    min_narration_words:
      context.input.mode === "generate"
        ? context.input.narration_min_words
        : 0,
    n_storyboard: context.narrations.length,
    ref_audio: context.input.speech.reference_audio?.id ?? null,
    task_id: context.task_id,
    template_params: context.input.template_params,
    tts_inference_mode: context.input.speech.mode,
    tts_speed: context.input.speech.speed,
    tts_workflow: speechWorkflowId ?? null,
    video_fps: context.input.video_fps,
    voice_id: context.input.speech.voice_id,
  };
  if (!jsonEqual(storyboard.config, expectedConfig)) {
    invalidInitializedState();
  }

  const expectedMediaType =
    context.template_category === "static"
      ? null
      : context.template_category;
  let createdAt: string | undefined;
  for (const [index, frame] of storyboard.frames.entries()) {
    if (
      frame.audio_path !== null ||
      frame.composed_image_path !== null ||
      frame.created_at === undefined ||
      frame.duration !== 0 ||
      frame.image_path !== null ||
      frame.image_prompt !== context.visual_prompts[index] ||
      frame.index !== index ||
      frame.media_type !== expectedMediaType ||
      frame.narration !== context.narrations[index] ||
      frame.video_path !== null ||
      frame.video_segment_path !== null ||
      (createdAt !== undefined && frame.created_at !== createdAt)
    ) {
      invalidInitializedState();
    }
    createdAt = frame.created_at;
  }

  return context as StandardInitializedContext;
}
