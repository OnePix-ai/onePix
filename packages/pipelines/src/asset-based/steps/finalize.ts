import { taskMetadataSchema } from "@onepix/domain";

import {
  assetBasedContextSchema,
  type AssetBasedContextV1,
} from "../contracts.js";
import type {
  AssetBasedFinalizationServices,
  AssetBasedPlanningRuntime,
} from "../services.js";
import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  assetBasedFinalizationFailure,
  deepFreezeAssetBased,
  parseAssetBasedFinalizedContext,
  parseAssetBasedPostProducedContext,
} from "./state.js";

const metadataWarning = Object.freeze({
  code: "PERSISTENCE_WARNING" as const,
  message: "Task metadata could not be saved" as const,
  retryable: true,
  target: "metadata" as const,
});
const storyboardWarning = Object.freeze({
  code: "PERSISTENCE_WARNING" as const,
  message: "Storyboard could not be saved" as const,
  retryable: true,
  target: "storyboard" as const,
});

export async function finalizeAssetBased(
  contextValue: unknown,
  services: AssetBasedFinalizationServices,
  signal: AbortSignal,
  runtime: AssetBasedPlanningRuntime,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedPostProducedContext(contextValue, runtime);
  const finalItem = context.inventory.at(-1)!;
  try {
    throwIfCancelled(signal);
    if (!services.composition?.verifyPublication) throw Error("pipeline_publication_verifier_required");
    await services.composition.verifyPublication({
      task_id: context.task_id, pipeline_id: "asset-based", document: context.composition!.document,
      publication: { artifact: context.final_video!, path: finalItem.path, size: finalItem.size_bytes, probe: context.final_probe!,
        ...(context.composition!.thumbnail?{thumbnail:context.composition!.thumbnail}:{}),...(context.composition!.style_effects?{style_effects:context.composition!.style_effects}:{}),owner_id: context.composition!.owner_id, receipt_ref: context.composition!.receipt_ref, work_ref: context.composition!.work_ref },
    }, signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw assetBasedFinalizationFailure;
  }
  const completedAt = context.storyboard!.completed_at!;
  const metadata = taskMetadataSchema.parse({
    completed_at: completedAt,
    config: {
      ...context.storyboard!.config,
      ...(context.provider_snapshot ?? {}),
    },
    created_at: context.storyboard!.created_at ?? completedAt,
    input: context.input,
    result: {
      duration_seconds: context.final_probe!.format.duration,
      final_video: context.final_video,
      frame_count: context.storyboard!.frames.length,
      media_summary: context.final_probe,
      ...(context.composition?.style_effects?{style_effects:context.composition.style_effects}:{}),
      size_bytes: finalItem.size_bytes,
    },
    status: "completed",
    task_id: context.task_id,
  });
  const warnings: AssetBasedContextV1["warnings"] = [];
  try {
    throwIfCancelled(signal);
    await services.persistence.saveMetadata(context.task_id, metadata, signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    warnings.push(metadataWarning);
  }
  try {
    throwIfCancelled(signal);
    await services.persistence.saveStoryboard(
      context.task_id,
      context.storyboard!,
      signal,
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    warnings.push(storyboardWarning);
  }
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    warnings,
  });
  if (!parsed.success) throw assetBasedFinalizationFailure;
  return deepFreezeAssetBased(
    parseAssetBasedFinalizedContext(parsed.data, runtime),
  );
}
