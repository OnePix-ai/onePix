import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  taskMetadataSchema,
  type TaskMetadata,
} from "@onepix/domain";

import {
  standardContextSchema,
  type StandardContextV1,
  type StandardWarningV1,
} from "../contracts.js";
import type {
  StandardPlanningRuntime,
  StandardServices,
} from "../services.js";
import {
  parseStandardFinalizedContext,
  parseStandardPostProducedContext,
} from "./state.js";

const finalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard finalization failed",
  retryable: false,
});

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

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function taskMetadata(
  context: StandardContextV1,
  completedAt: string,
  finalSize: number,
): TaskMetadata {
  const storyboard = context.storyboard!;
  return taskMetadataSchema.parse({
    completed_at: completedAt,
    config: {
      ...storyboard.config,
      ...(context.provider_snapshot === null
        ? {}
        : context.provider_snapshot),
    },
    created_at: storyboard.frames[0]?.created_at ?? completedAt,
    input: context.input,
    result: {
      duration_seconds: context.final_probe!.format.duration,
      final_video: context.final_video,
      frame_count: storyboard.frames.length,
      media_summary: context.final_probe,
      ...(context.composition?.style_effects?{style_effects:context.composition.style_effects}:{}),
      size_bytes: finalSize,
    },
    status: "completed",
    task_id: context.task_id,
  });
}

export async function finalize(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
  runtime: StandardPlanningRuntime,
): Promise<StandardContextV1> {
  const context = parseStandardPostProducedContext(
    contextValue,
    runtime,
    finalizationFailure,
  );
  const finalItem = context.inventory.at(-1)!;
  try {
    throwIfCancelled(signal);
    if (!services.composition?.verifyPublication) throw Error("pipeline_publication_verifier_required");
    await services.composition.verifyPublication({
      task_id: context.task_id, pipeline_id: "standard", document: context.composition!.document,
      publication: { artifact: context.final_video!, path: finalItem.path, size: finalItem.size_bytes, probe: context.final_probe!,
        ...(context.composition!.thumbnail?{thumbnail:context.composition!.thumbnail}:{}),...(context.composition!.style_effects?{style_effects:context.composition!.style_effects}:{}),owner_id: context.composition!.owner_id, receipt_ref: context.composition!.receipt_ref, work_ref: context.composition!.work_ref },
    }, signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw finalizationFailure;
  }
  const finalPath = finalItem.path;
  const finalSize = finalItem.size_bytes;
  let completedAt: string;
  try {
    completedAt = runtime.clock.now().toISOString();
  } catch {
    throw finalizationFailure;
  }
  const storyboard = {
    ...context.storyboard!,
    completed_at: completedAt,
    content_metadata: {
      author: null,
      cover_url: null,
      genre: null,
      publication_year: null,
      subtitle: null,
      summary: null,
      title: context.title!,
    },
    final_video_path: finalPath,
    total_duration: context.final_probe!.format.duration,
  };
  const parsedStoryboard = standardContextSchema.shape.storyboard.safeParse(
    storyboard,
  );
  if (!parsedStoryboard.success || parsedStoryboard.data === null) {
    throw finalizationFailure;
  }

  const warnings: StandardWarningV1[] = [];
  try {
    await services.persistence.saveMetadata(
      context.task_id,
      taskMetadata(context, completedAt, finalSize),
      signal,
    );
  } catch {
    warnings.push(metadataWarning);
  }
  try {
    await services.persistence.saveStoryboard(
      context.task_id,
      parsedStoryboard.data,
      signal,
    );
  } catch {
    warnings.push(storyboardWarning);
  }

  const parsed = standardContextSchema.safeParse({
    ...context,
    storyboard: parsedStoryboard.data,
    warnings,
  });
  if (!parsed.success) throw finalizationFailure;
  return deepFreeze(
    parseStandardFinalizedContext(parsed.data, runtime, finalizationFailure),
  );
}
