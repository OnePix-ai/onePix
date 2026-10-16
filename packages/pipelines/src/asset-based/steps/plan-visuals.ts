import { resourceRefSchema } from "@onepix/domain";
import { assetBasedAuthoringPlan } from "../authoring-plan.js";
import type { AssetBasedServices } from "../services.js";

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
  services?: AssetBasedServices,
  signal: AbortSignal = new AbortController().signal,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedScriptedContext(contextValue);
  const scenes = context.script.map((scene) => {
    let asset = context.input.assets.find(
      (candidate) => candidate.resource.id === scene.asset_reference,
    );
    if (asset === undefined && !resourceRefSchema.shape.id.safeParse(scene.asset_reference).success) {
      asset = context.input.assets.find(
        (candidate) => candidate.display_name === scene.asset_reference,
      );
    }
    if (asset === undefined) {
      throw Object.freeze({
        code: "WORKFLOW_FAILED" as const,
        message: `AssetBased scene ${scene.scene_number} asset reference is unavailable`,
        retryable: false,
      });
    }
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
  const planned = parsed.data;
  const plan = assetBasedAuthoringPlan(planned);
  const styles = planned.resolved_style_plan ?? await services?.composition?.resolveStylePlan?.({ task_id: planned.task_id, pipeline_id: "asset-based", context,
    shots: plan.shots.map((shot,index) => ({ id: shot.id, kind: shot.visual_kind, existing: plan.strategies[index]?.kind!=="animate", locked: false, ...(shot.visual_motion ? { visual_motion: shot.visual_motion } : {}) })),
  }, signal);
  return deepFreezeAssetBased(assetBasedContextSchema.parse({ ...planned, ...(styles ? { resolved_style_plan: styles } : {}) }));
}
