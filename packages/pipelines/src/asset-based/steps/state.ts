import {productionNarrationEnabled} from "../../production-plan.js";
import { authoredEffects } from "../../pipeline-effects.js";
import { canonicalCreationValue } from "@onepix/application";
import { matchesAuthoredPublication } from "../../pipeline-publication.js";
import { assetBasedAuthoredWork } from "../authored-work.js";
import { authoredMusic } from "../../pipeline-music.js";
import { assetBasedAuthoringPlan } from "../authoring-plan.js";
import { assetBasedContextSchema, type AssetBasedContextV1 } from "../contracts.js";

export const assetBasedPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased planning state is invalid",
  retryable: false,
});

export const assetBasedImageAnalysisFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased image analysis failed",
  retryable: false,
});

export const assetBasedScriptGenerationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased script generation failed",
  retryable: false,
});

export const assetBasedProductionFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased production failed",
  retryable: false,
});

export const assetBasedPostProductionFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased post-production failed",
  retryable: false,
});

export const assetBasedFinalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "AssetBased finalization failed",
  retryable: false,
});

export function deepFreezeAssetBased<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreezeAssetBased(nested);
    Object.freeze(value);
  }
  return value;
}

export function parseAssetBasedSetupContext(
  value: unknown,
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  const context = parsed.data;
  if (
    context.analyzed_assets.length !== context.input.assets.length ||
    context.template === null ||
    context.title !== null ||
    context.script.length !== 0 ||
    context.scenes.length !== 0 ||
    context.storyboard !== null ||
    context.progress.completed_work !== context.input.assets.length
  ) {
    throw assetBasedPlanningStateFailure;
  }
  return context;
}

export function parseAssetBasedTitledContext(
  value: unknown,
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  const context = parsed.data;
  if (
    context.analyzed_assets.length !== context.input.assets.length ||
    context.template === null ||
    context.title === null ||
    context.script.length !== 0 ||
    context.scenes.length !== 0 ||
    context.storyboard !== null ||
    context.progress.completed_work !== context.input.assets.length + 1
  ) {
    throw assetBasedPlanningStateFailure;
  }
  return context;
}

export function parseAssetBasedScriptedContext(
  value: unknown,
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  const context = parsed.data;
  if (
    context.analyzed_assets.length !== context.input.assets.length ||
    context.template === null ||
    context.title === null ||
    context.script.length === 0 ||
    context.scenes.length !== 0 ||
    context.storyboard !== null ||
    context.progress.completed_work !== context.input.assets.length + 2
  ) {
    throw assetBasedPlanningStateFailure;
  }
  return context;
}

export function parseAssetBasedPlannedContext(
  value: unknown,
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  const context = parsed.data;
  if (
    context.analyzed_assets.length !== context.input.assets.length ||
    context.template === null ||
    context.title === null ||
    context.script.length === 0 ||
    context.scenes.length !== context.script.length ||
    context.storyboard !== null ||
    context.progress.completed_work !== context.input.assets.length + 3
  ) {
    throw assetBasedPlanningStateFailure;
  }
  return context;
}

export function parseAssetBasedInitializedContext(
  value: unknown,
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  const context = parsed.data;
  if (
    context.analyzed_assets.length !== context.input.assets.length ||
    context.template === null ||
    context.title === null ||
    context.script.length === 0 ||
    context.scenes.length !== context.script.length ||
    context.storyboard === null ||
    context.storyboard.frames.length !== context.scenes.length ||
    context.inventory.length !== 0 ||
    context.tail_frame !== null ||
    context.progress.completed_work !== context.input.assets.length + 4
  ) {
    throw assetBasedPlanningStateFailure;
  }
  return context;
}

export function parseAssetBasedProducedContext(
  value: unknown,
  runtime: { readonly taskId: string },
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedPostProductionFailure;
  const context = parsed.data;
  if (context.task_id !== runtime.taskId || !context.storyboard || context.storyboard.frames.length !== context.scenes.length || context.final_video !== null || context.final_probe !== null || context.progress.completed_work !== context.input.assets.length + 5) throw assetBasedPostProductionFailure;
  const plan = assetBasedAuthoringPlan(context);
  authoredMusic(context.input.bgm, plan.output, context.inventory);
  authoredEffects(context.input.authoring, plan.output, context.inventory);
  let duration = 0;
  let previousTail: import("@onepix/domain").ArtifactRef | null = null;
  for (const [index, frame] of context.storyboard.frames.entries()) {
    const scene = context.scenes[index]!, shot = plan.shots[index]!;
    const items = context.inventory.filter(item => item.frame_index === index);
    const speechCount = productionNarrationEnabled(context.production_plan,shot.id,plan.narration) ? scene.narrations.length : 0;
    const strategy = plan.strategies[index]!, nextStrategy = plan.strategies[index + 1];
    const animated = strategy.kind === "animate";
    const tail = shot.visual_kind === "video" && (animated || nextStrategy?.kind === "animate" && nextStrategy.reference === "previous_tail");
    const operations = [...Array.from({ length: speechCount }, () => "speech"), ...(speechCount > 1 ? ["speech_concat"] : []), "materialized", ...(animated ? ["animated"] : []), ...(tail ? ["tail"] : [])];
    if (items.length !== operations.length || items.some((item, offset) => item.operation !== operations[offset] || item.artifact.task_id !== context.task_id || (item.operation === "speech" || item.operation === "speech_concat") && (!item.probe || item.probe.format.duration <= 0 || !item.probe.streams.some(stream => stream.codec_type === "audio")))) throw assetBasedPostProductionFailure;
    const visual = items.find(item => item.operation === (animated ? "animated" : "materialized"));
    const speech = items.find(item => item.operation === "speech_concat") ?? items.find(item => item.operation === "speech");
    const materialized = items.find(item => item.operation === "materialized")!;
    const sameInputs = (actual: unknown, expected: unknown) => canonicalCreationValue(actual ?? []) === canonicalCreationValue(expected);
    const parts = items.filter(item => item.operation === "speech");
    const concatenated = items.find(item => item.operation === "speech_concat");
    if (concatenated && !sameInputs(concatenated.generation_inputs, parts.map(item => item.artifact))) throw assetBasedPostProductionFailure;
    if (strategy.kind === "animate") {
      const reference = strategy.reference === "previous_tail" ? previousTail ?? materialized.artifact : materialized.artifact;
      const driving = strategy.parameters.use_narration_audio_as_driving_audio === true;
      if (driving && !speech || !sameInputs(visual?.generation_inputs, [reference, ...(driving ? [speech!.artifact] : [])])) throw assetBasedPostProductionFailure;
    }
    const tailItem = items.find(item => item.operation === "tail");
    if (tailItem && !sameInputs(tailItem.generation_inputs, [visual?.artifact])) throw assetBasedPostProductionFailure;
    previousTail = tailItem?.artifact ?? null;
    if (!visual || frame.index !== index || frame.narration !== scene.narrations.join(" ") || frame.media_type !== visual.artifact.kind || frame.audio_path !== (speech?.path ?? null) || frame.video_segment_path !== null || frame.composed_image_path !== null || frame.duration !== shot.duration_frames * plan.output.fps.denominator / plan.output.fps.numerator || frame.image_path !== (visual.artifact.kind === "image" ? visual.path : null) || frame.video_path !== (visual.artifact.kind === "video" ? visual.path : null)) throw assetBasedPostProductionFailure;
    duration += frame.duration;
  }
  if (canonicalCreationValue(context.tail_frame) !== canonicalCreationValue(previousTail)) throw assetBasedPostProductionFailure;
  if (context.inventory.some(item => (item.frame_index === null ? item.operation !== "music" && item.operation !== "effect" : item.frame_index >= context.scenes.length)) || context.storyboard.total_duration !== duration) throw assetBasedPostProductionFailure;
  return context;
}

export function parseAssetBasedPostProducedContext(
  value: unknown,
  runtime: { readonly taskId: string },
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedFinalizationFailure;
  const context = parsed.data;
  if (
    context.task_id !== runtime.taskId ||
    context.storyboard === null ||
    context.storyboard.final_video_path === null ||
    context.final_video === null ||
    context.final_probe === null ||
    context.composition === undefined ||
    context.inventory.some(item => item.operation === "concat") ||
    context.inventory.at(-1)?.operation !== "final" ||
    context.progress.completed_work !== context.input.assets.length + 6
  ) {
    throw assetBasedFinalizationFailure;
  }
  const final = context.inventory.at(-1)!;
  const composition = context.composition!;
  const produced = parseAssetBasedProducedContext({ ...context, final_video: null, final_probe: null,
    inventory: context.inventory.slice(0, -1), progress: { ...context.progress, completed_work: context.input.assets.length + 5 },
    storyboard: { ...context.storyboard!, total_duration: context.storyboard!.frames.reduce((sum, frame) => sum + frame.duration, 0) },
  }, runtime);
  if (final.artifact.task_id !== context.task_id || final.artifact.kind !== "video" || final.size_bytes <= 0 ||
    final.path !== `media/${final.artifact.id}.mp4` || context.storyboard!.final_video_path !== final.path ||
    canonicalCreationValue(final.artifact) !== canonicalCreationValue(context.final_video) ||
    composition.receipt_ref.task_id !== context.task_id || composition.work_ref.task_id !== context.task_id || composition.thumbnail&&composition.thumbnail.artifact.task_id!==context.task_id ||
    !matchesAuthoredPublication(composition.document, assetBasedAuthoredWork(produced), context.final_probe!) ||
    context.storyboard!.total_duration !== context.final_probe!.format.duration ||
    context.progress.total_work !== context.input.assets.length + 7) throw assetBasedFinalizationFailure;
  return context;
}

export function parseAssetBasedFinalizedContext(
  value: unknown,
  runtime: { readonly taskId: string },
): AssetBasedContextV1 {
  const parsed = assetBasedContextSchema.safeParse(value);
  if (!parsed.success) throw assetBasedFinalizationFailure;
  const context = parsed.data;
  if (
    context.task_id !== runtime.taskId ||
    context.final_video === null ||
    context.final_probe === null ||
    context.storyboard?.final_video_path === null ||
    context.progress.completed_work !== context.progress.total_work
  ) {
    throw assetBasedFinalizationFailure;
  }
  parseAssetBasedPostProducedContext({ ...context, progress: { ...context.progress, completed_work: context.input.assets.length + 6 } }, runtime);
  if (context.progress.total_work !== context.input.assets.length + 7 || context.warnings.some(warning => warning.retryable !== true)) throw assetBasedFinalizationFailure;
  return context;
}
