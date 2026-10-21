import { storyboardSchema } from "@onepix/domain";
import { assetBasedContextSchema, type AssetBasedContextV1 } from "../contracts.js";
import type { AssetBasedPlanningRuntime, AssetBasedPostProductionServices } from "../services.js";
import { assetBasedAuthoredWork } from "../authored-work.js";
import { cancellationError, isCancellation } from "../../cancellation.js";
import { assetBasedPostProductionFailure, deepFreezeAssetBased, parseAssetBasedProducedContext } from "./state.js";
export async function postProduceAssetBased(value: unknown, services: AssetBasedPostProductionServices, signal: AbortSignal, runtime: AssetBasedPlanningRuntime): Promise<AssetBasedContextV1> {
  try {
    const context = parseAssetBasedProducedContext(value, runtime);
    if (!services.composition) throw Error("AssetBased requires original-owner common composition service");
    const document = assetBasedAuthoredWork(context);
    const final = await services.composition.compose({ task_id: context.task_id, pipeline_id: "asset-based", context, document }, signal);
    if (final.artifact.kind !== "video" || final.artifact.task_id !== context.task_id || final.path !== `media/${final.artifact.id}.mp4` || final.receipt_ref.task_id !== context.task_id || final.work_ref.task_id !== context.task_id || final.size <= 0) throw assetBasedPostProductionFailure;
    return deepFreezeAssetBased(assetBasedContextSchema.parse({ ...context, final_probe: final.probe, final_video: final.artifact,
      composition: {...(final.thumbnail?{thumbnail:final.thumbnail}:{}),...(final.style_effects?{style_effects:final.style_effects}:{}), document, owner_id: final.owner_id, receipt_ref: final.receipt_ref, work_ref: final.work_ref },
      storyboard: storyboardSchema.parse({ ...context.storyboard!, completed_at: runtime.clock.now().toISOString(), final_video_path: final.path, total_duration: final.probe.format.duration }),
      inventory: [...context.inventory, { artifact: final.artifact, frame_index: null, operation: "final", path: final.path, size_bytes: final.size }],
      progress: { ...context.progress, completed_work: context.progress.completed_work + 1 },
    }));
  } catch (error) { if (isCancellation(error, signal)) throw cancellationError(); throw assetBasedPostProductionFailure; }
}
