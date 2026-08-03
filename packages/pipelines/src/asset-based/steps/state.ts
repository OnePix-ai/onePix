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
