import type { PipelineStepRuntime } from "@onepix/application";
import type { ArtifactRef } from "@onepix/domain";
import { isCanonicalVideoProbe } from "@onepix/media";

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

export type StandardProducedContext = StandardInitializedContext;

export type StandardPostProducedContext = StandardProducedContext & {
  readonly final_probe: NonNullable<StandardContextV1["final_probe"]>;
  readonly final_video: NonNullable<StandardContextV1["final_video"]>;
};

export type StandardFinalizedContext = StandardPostProducedContext;

export interface StandardStateFailure {
  readonly code: "WORKFLOW_FAILED";
  readonly message: string;
  readonly retryable: false;
}

export interface StandardIntendedVideoArtifact {
  readonly id: string;
  readonly kind: "video";
  readonly schema_version: 1;
  readonly task_id: StandardContextV1["task_id"];
}

export interface StandardPostProductionArtifacts {
  readonly concat: StandardIntendedVideoArtifact;
  readonly final: StandardIntendedVideoArtifact;
}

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

export function standardJsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => standardJsonEqual(item, right[index]))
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
        standardJsonEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

function invalidState(failure: StandardStateFailure): never {
  throw failure;
}

function expectedStoryboardConfig(
  context: StandardSetupContext,
  failure: StandardStateFailure,
) {
  const speechWorkflowId = context.input.speech.mode === "workflow"
    ? context.input.speech.selection.workflow_id
    : undefined;
  if (
    context.input.speech.mode === "workflow" &&
    (speechWorkflowId === undefined ||
      !standardRegistryIdentitySchema.safeParse(speechWorkflowId).success)
  ) {
    invalidState(failure);
  }
  return {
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
}

function requirePlanningCorrelation(
  context: StandardSetupContext,
  runtime: Pick<PipelineStepRuntime, "taskId">,
  failure: StandardStateFailure,
): StandardInitializedContext["storyboard"] {
  const storyboard = context.storyboard;
  if (
    context.task_id !== runtime.taskId ||
    context.workspace_path !== `workspaces/${runtime.taskId}` ||
    context.title === null ||
    storyboard === null ||
    storyboard.completed_at !== null ||
    storyboard.content_metadata !== null ||
    storyboard.created_at !== undefined ||
    storyboard.final_video_path !== null ||
    storyboard.title !== context.title ||
    storyboard.frames.length === 0 ||
    storyboard.frames.length !== context.narrations.length ||
    storyboard.frames.length !== context.visual_prompts.length ||
    !standardJsonEqual(
      storyboard.config,
      expectedStoryboardConfig(context, failure),
    )
  ) {
    invalidState(failure);
  }

  const expectedMediaType =
    context.template_category === "static"
      ? null
      : context.template_category;
  let createdAt: string | undefined;
  for (const [index, frame] of storyboard.frames.entries()) {
    if (
      frame.created_at === undefined ||
      frame.image_prompt !== context.visual_prompts[index] ||
      frame.index !== index ||
      frame.media_type !== expectedMediaType ||
      frame.narration !== context.narrations[index] ||
      (createdAt !== undefined && frame.created_at !== createdAt)
    ) {
      invalidState(failure);
    }
    createdAt = frame.created_at;
  }
  return storyboard;
}

export function parseStandardInitializedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
): StandardInitializedContext {
  const context = parseStandardSetupContext(value);
  const storyboard = requirePlanningCorrelation(
    context,
    runtime,
    standardPlanningStateFailure,
  );
  if (
    context.final_probe !== null ||
    context.final_video !== null ||
    context.inventory.length !== 0 ||
    context.progress.completed_work !== 0 ||
    context.progress.total_work !== 1 ||
    context.warnings.length !== 0 ||
    storyboard.total_duration !== 0 ||
    storyboard.frames.some((frame) =>
      frame.audio_path !== null ||
      frame.composed_image_path !== null ||
      frame.duration !== 0 ||
      frame.image_path !== null ||
      frame.video_path !== null ||
      frame.video_segment_path !== null
    )
  ) {
    invalidState(standardPlanningStateFailure);
  }

  return context as StandardInitializedContext;
}

const frameOperationCodes = Object.freeze({
  image: "im",
  render: "re",
  segment: "sg",
  speech: "sp",
  video: "vi",
});

export function standardFrameOperationToken(
  frameIndex: number,
  operation: keyof typeof frameOperationCodes,
): string {
  return `${frameIndex.toString(36).padStart(24, "0")}${
    frameOperationCodes[operation]
  }`;
}

export function standardSegmentArtifact(
  frameIndex: number,
  taskId: StandardContextV1["task_id"],
): StandardIntendedVideoArtifact {
  return {
    id: `art_${standardFrameOperationToken(frameIndex, "segment")}`,
    kind: "video",
    schema_version: 1,
    task_id: taskId,
  };
}

export function matchesStandardIntendedArtifact(
  artifact: ArtifactRef,
  intended: Pick<
    ArtifactRef,
    "id" | "kind" | "schema_version" | "task_id"
  >,
): boolean {
  return (
    artifact.id === intended.id &&
    artifact.kind === intended.kind &&
    artifact.schema_version === intended.schema_version &&
    artifact.task_id === intended.task_id
  );
}

function frameInventory(
  context: StandardContextV1,
  frameIndex: number,
): readonly StandardContextV1["inventory"][number][] {
  return context.inventory.filter((item) => item.frame_index === frameIndex);
}

function pathForOperation(
  frame: StandardProducedContext["storyboard"]["frames"][number],
  operation: "composed" | "segment" | "speech" | "visual",
): string | null {
  if (operation === "speech") return frame.audio_path;
  if (operation === "composed") return frame.composed_image_path;
  if (operation === "segment") return frame.video_segment_path;
  return frame.media_type === "image" ? frame.image_path : frame.video_path;
}

export function parseStandardProducedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
  failure: StandardStateFailure,
): StandardProducedContext {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) invalidState(failure);
  const context = parsed.data;
  if (
    context.template === null ||
    context.template_category === null ||
    context.template.category !== context.template_category
  ) {
    invalidState(failure);
  }
  const setupContext = context as StandardSetupContext;
  const storyboard = requirePlanningCorrelation(
    setupContext,
    runtime,
    failure,
  );
  const dynamic = context.template_category !== "static";
  const expectedTotal = storyboard.frames.length * (dynamic ? 5 : 4);
  if (
    context.final_probe !== null ||
    context.final_video !== null ||
    context.warnings.length !== 0 ||
    context.progress.completed_work !== expectedTotal ||
    context.progress.total_work !== expectedTotal ||
    context.inventory.length !==
      storyboard.frames.length * (dynamic ? 4 : 3)
  ) {
    invalidState(failure);
  }

  let totalDuration = 0;
  for (const frame of storyboard.frames) {
    const expectedOperations = dynamic
      ? ["speech", "visual", "composed", "segment"] as const
      : ["speech", "composed", "segment"] as const;
    const inventory = frameInventory(context, frame.index);
    const visualPath = frame.media_type === "image"
      ? frame.image_path
      : frame.video_path;
    if (
      !Number.isFinite(frame.duration) ||
      frame.duration <= 0 ||
      frame.audio_path === null ||
      frame.composed_image_path === null ||
      frame.video_segment_path === null ||
      (dynamic && visualPath === null) ||
      (!dynamic && (frame.image_path !== null || frame.video_path !== null)) ||
      (frame.media_type === "image" && frame.video_path !== null) ||
      (frame.media_type === "video" && frame.image_path !== null) ||
      inventory.length !== expectedOperations.length
    ) {
      invalidState(failure);
    }
    for (const [index, operation] of expectedOperations.entries()) {
      const item = inventory[index];
      const expectedKind = operation === "speech"
        ? "audio"
        : operation === "segment" || (
            operation === "visual" && frame.media_type === "video"
          )
        ? "video"
        : "image";
      if (
        item === undefined ||
        item.operation !== operation ||
        item.frame_index !== frame.index ||
        item.artifact.task_id !== context.task_id ||
        item.artifact.kind !== expectedKind ||
        item.path !== pathForOperation(frame, operation) ||
        (operation === "segment" &&
          !matchesStandardIntendedArtifact(
            item.artifact,
            standardSegmentArtifact(frame.index, context.task_id),
          ))
      ) {
        invalidState(failure);
      }
    }
    totalDuration += frame.duration;
  }
  if (storyboard.total_duration !== totalDuration) {
    invalidState(failure);
  }
  return setupContext as StandardProducedContext;
}

const postArtifactAllocationAttempts = 64;

export function standardPostArtifactId(
  operation: "concat" | "final",
  attempt = 0,
): string {
  const code = operation === "concat" ? "cc" : "fn";
  return `art_${attempt.toString(36).padStart(24, "0")}${code}`;
}

function allocatePostArtifact(
  taskId: StandardContextV1["task_id"],
  operation: "concat" | "final",
  usedIds: Set<string>,
  usedPaths: Set<string>,
  failure: StandardStateFailure,
): StandardIntendedVideoArtifact {
  for (let attempt = 0; attempt < postArtifactAllocationAttempts; attempt += 1) {
    const id = standardPostArtifactId(operation, attempt);
    const path = `media/${id}.mp4`;
    if (!usedIds.has(id) && !usedPaths.has(path)) {
      usedIds.add(id);
      usedPaths.add(path);
      return { id, kind: "video", schema_version: 1, task_id: taskId };
    }
  }
  return invalidState(failure);
}

export function allocateStandardPostProductionArtifacts(
  context: StandardProducedContext,
  failure: StandardStateFailure,
): StandardPostProductionArtifacts {
  const usedIds = new Set(
    context.inventory.map(({ artifact }) => artifact.id),
  );
  const usedPaths = new Set(context.inventory.map(({ path }) => path));
  const concat = allocatePostArtifact(
    context.task_id,
    "concat",
    usedIds,
    usedPaths,
    failure,
  );
  const final = allocatePostArtifact(
    context.task_id,
    "final",
    usedIds,
    usedPaths,
    failure,
  );
  return { concat, final };
}

interface PostProductionState {
  readonly concatItem: StandardContextV1["inventory"][number];
  readonly context: StandardPostProducedContext;
  readonly finalItem: StandardContextV1["inventory"][number];
  readonly produced: StandardProducedContext;
}

function requirePostProductionState(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
  failure: StandardStateFailure,
): PostProductionState {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) invalidState(failure);
  const context = parsed.data;
  const storyboard = context.storyboard;
  if (
    storyboard === null ||
    context.final_probe === null ||
    context.final_video === null
  ) {
    invalidState(failure);
  }
  const dynamic = context.template_category !== "static";
  const producedInventorySize =
    storyboard.frames.length * (dynamic ? 4 : 3);
  if (context.inventory.length !== producedInventorySize + 2) {
    invalidState(failure);
  }
  const producedInventory = context.inventory.slice(0, producedInventorySize);
  const frameDuration = storyboard.frames.reduce(
    (total, frame) => total + frame.duration,
    0,
  );
  const task6Total = storyboard.frames.length * (dynamic ? 5 : 4);
  const produced = parseStandardProducedContext({
    ...context,
    final_probe: null,
    final_video: null,
    inventory: producedInventory,
    progress: { completed_work: task6Total, total_work: task6Total },
    storyboard: {
      ...storyboard,
      completed_at: null,
      content_metadata: null,
      final_video_path: null,
      total_duration: frameDuration,
    },
    warnings: [],
  }, runtime, failure);
  const outputs = allocateStandardPostProductionArtifacts(produced, failure);
  const concatItem = context.inventory[producedInventorySize];
  const finalItem = context.inventory[producedInventorySize + 1];
  const expectedProgress = storyboard.frames.length + 3;
  const expectedAudioChannels = context.input.bgm.mode === "none" ? 1 : 2;
  if (
    concatItem === undefined ||
    finalItem === undefined ||
    concatItem.operation !== "concat" ||
    finalItem.operation !== "final" ||
    !matchesStandardIntendedArtifact(concatItem.artifact, outputs.concat) ||
    !matchesStandardIntendedArtifact(finalItem.artifact, outputs.final) ||
    concatItem.path !== `media/${outputs.concat.id}.mp4` ||
    finalItem.path !== `media/${outputs.final.id}.mp4` ||
    concatItem.size_bytes <= 0 ||
    finalItem.size_bytes <= 0 ||
    !standardJsonEqual(context.final_video, finalItem.artifact) ||
    context.progress.completed_work !== expectedProgress ||
    context.progress.total_work !== expectedProgress ||
    !isCanonicalVideoProbe(context.final_probe, {
      audio_channels: expectedAudioChannels,
      duration_ms: Math.round(frameDuration * 1_000),
    })
  ) {
    invalidState(failure);
  }
  return {
    concatItem,
    context: context as StandardPostProducedContext,
    finalItem,
    produced,
  };
}

export function parseStandardPostProducedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
  failure: StandardStateFailure,
): StandardPostProducedContext {
  const state = requirePostProductionState(value, runtime, failure);
  const storyboard = state.context.storyboard;
  const frameDuration = storyboard.frames.reduce(
    (total, frame) => total + frame.duration,
    0,
  );
  if (
    storyboard.completed_at !== null ||
    storyboard.content_metadata !== null ||
    storyboard.final_video_path !== null ||
    storyboard.total_duration !== frameDuration ||
    state.context.warnings.length !== 0
  ) {
    invalidState(failure);
  }
  return state.context;
}

export function parseStandardFinalizedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
  failure: StandardStateFailure,
): StandardFinalizedContext {
  const state = requirePostProductionState(value, runtime, failure);
  const context = state.context;
  const storyboard = context.storyboard;
  const expectedMetadata = {
    author: null,
    cover_url: null,
    genre: null,
    publication_year: null,
    subtitle: null,
    summary: null,
    title: context.title,
  };
  if (
    storyboard.completed_at === null ||
    storyboard.final_video_path !== state.finalItem.path ||
    storyboard.total_duration !== context.final_probe.format.duration ||
    !standardJsonEqual(storyboard.content_metadata, expectedMetadata) ||
    context.warnings.some((warning) => warning.retryable !== true)
  ) {
    invalidState(failure);
  }
  return context;
}
