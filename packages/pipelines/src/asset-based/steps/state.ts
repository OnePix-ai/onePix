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
  const segments = context.inventory.filter((item) => item.operation === "segment");
  if (
    context.task_id !== runtime.taskId ||
    context.storyboard === null ||
    context.storyboard.frames.length !== context.scenes.length ||
    segments.length !== context.scenes.length ||
    context.final_video !== null ||
    context.final_probe !== null ||
    context.progress.completed_work !== context.input.assets.length + 5
  ) {
    throw assetBasedPostProductionFailure;
  }
  for (const frame of context.storyboard.frames) {
    if (
      frame.video_segment_path === null ||
      !segments.some((item) => item.frame_index === frame.index)
    ) {
      throw assetBasedPostProductionFailure;
    }
  }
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
    context.inventory.at(-2)?.operation !== "concat" ||
    context.inventory.at(-1)?.operation !== "final" ||
    context.progress.completed_work !== context.input.assets.length + 6
  ) {
    throw assetBasedFinalizationFailure;
  }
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
  return context;
}
