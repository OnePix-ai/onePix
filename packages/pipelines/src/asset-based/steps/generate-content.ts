import { z } from "zod";

import {
  assetBasedContextSchema,
  assetBasedScriptSceneSchema,
  type AssetBasedContextV1,
} from "../contracts.js";
import type { AssetBasedContentServices } from "../services.js";
import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  assetBasedPlanningStateFailure,
  assetBasedScriptGenerationFailure,
  deepFreezeAssetBased,
  parseAssetBasedTitledContext,
} from "./state.js";

const narrationSchema = z.string().max(10_000).superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected non-whitespace narration" });
  }
});
const providerSceneSchema = z.object({
  asset_path: z.string().min(1).max(255),
  duration: z.number().finite().positive().max(120),
  narrations: z.array(narrationSchema).min(1).max(5),
  scene_number: z.number().int().min(1).max(100),
}).strict();
const providerScriptSchema = z.object({
  scenes: z.array(providerSceneSchema).min(1).max(100),
}).strict().superRefine((value, context) => {
  for (const [index, scene] of value.scenes.entries()) {
    if (scene.scene_number !== index + 1) {
      context.addIssue({ code: "custom", message: "Scenes must be contiguous", path: ["scenes", index, "scene_number"] });
    }
  }
});

export async function generateAssetBasedContent(
  contextValue: unknown,
  services: AssetBasedContentServices,
  signal: AbortSignal,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedTitledContext(contextValue);
  const request = deepFreezeAssetBased({
    assets: context.analyzed_assets.map((asset) => ({
      asset_id: asset.resource.id,
      description: asset.description,
      display_name: asset.display_name,
      kind: asset.kind,
    })),
    intent: context.input.intent,
    target_duration_seconds: context.input.target_duration_seconds,
    task_id: context.task_id,
    text_selection: context.input.text_selection,
    title: context.title!,
  });
  let generated;
  try {
    throwIfCancelled(signal);
    generated = providerScriptSchema.parse(
      await services.content.script(request, signal),
    );
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw assetBasedScriptGenerationFailure;
  }
  const script = generated.scenes.map((scene) =>
    assetBasedScriptSceneSchema.parse({
      asset_reference: scene.asset_path,
      duration_seconds: scene.duration,
      narrations: scene.narrations,
      scene_number: scene.scene_number,
    })
  );
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    script,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}
