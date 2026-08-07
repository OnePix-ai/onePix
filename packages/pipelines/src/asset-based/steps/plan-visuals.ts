import {
  assetBasedContextSchema,
  assetBasedPlannedSceneSchema,
  type AssetBasedContextV1,
} from "../contracts.js";
import {
  assetBasedPlanningStateFailure,
  deepFreezeAssetBased,
  parseAssetBasedScriptedContext,
} from "./state.js";

export async function planAssetBasedVisuals(
  contextValue: unknown,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedScriptedContext(contextValue);
  const fallback = context.input.assets[0]!;
  const scenes = context.script.map((scene) => {
    const asset = context.input.assets.find(
      (candidate) => candidate.resource.id === scene.asset_reference,
    ) ?? context.input.assets.find(
      (candidate) => candidate.display_name === scene.asset_reference,
    ) ?? fallback;
    return assetBasedPlannedSceneSchema.parse({
      asset,
      duration_seconds: scene.duration_seconds,
      narrations: scene.narrations,
      scene_number: scene.scene_number,
    });
  });
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    scenes,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}
