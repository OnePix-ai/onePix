import { taskMetadataSchema } from "@onepix/domain";

import {
  imageToVideoContextSchema,
  type ImageToVideoContextV1,
  type ImageToVideoWarningV1,
} from "../contracts.js";
import type { ImageToVideoFinalizationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeImageToVideo,
  imageToVideoFinalizationFailure,
  parseImageToVideoFinalizedContext,
  parseImageToVideoPublishedContext,
} from "./state.js";

const metadataWarning: ImageToVideoWarningV1 = Object.freeze({
  code: "PERSISTENCE_WARNING",
  message: "Image-to-Video metadata could not be saved",
  retryable: false,
});

export async function finalizeImageToVideo(
  contextValue: unknown,
  services: ImageToVideoFinalizationServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ImageToVideoContextV1> {
  const context = parseImageToVideoPublishedContext(contextValue, runtime);
  let completedAt: string;
  try {
    completedAt = services.clock.now().toISOString();
  } catch {
    throw imageToVideoFinalizationFailure;
  }

  const metadata = taskMetadataSchema.safeParse({
    completed_at: completedAt,
    config: {
      pipeline_id: "image-to-video",
      pipeline_version: "1.0.0",
      ...(context.provider_snapshot ?? {}),
    },
    created_at: completedAt,
    input: context.input,
    result: {
      final_video: context.final_video,
      first_image: context.input.images[0],
      ignored_image_count: context.input.images.length - 1,
      prompt: context.input.prompt,
      selected_image_count: context.input.images.length,
      selection: context.input.selection,
    },
    status: "completed",
    task_id: context.task_id,
  });
  if (!metadata.success) throw imageToVideoFinalizationFailure;

  const warnings: ImageToVideoWarningV1[] = [];
  try {
    throwIfCancelled(signal);
    await services.persistence.saveMetadata(
      context.task_id,
      metadata.data,
      signal,
    );
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    warnings.push(metadataWarning);
  }

  const next = imageToVideoContextSchema.safeParse({
    ...context,
    progress: { completed_work: 100, total_work: 100 },
    warnings,
  });
  if (!next.success) throw imageToVideoFinalizationFailure;
  return deepFreezeImageToVideo(
    parseImageToVideoFinalizedContext(next.data, runtime),
  );
}
