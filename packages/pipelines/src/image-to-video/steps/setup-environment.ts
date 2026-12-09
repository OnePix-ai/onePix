import {
  createImageToVideoIntendedVideo,
  motionOutputFormat,
  imageToVideoContextSchema,
  type ImageToVideoContextV1,
} from "../contracts.js";
import type { ImageToVideoSetupServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeImageToVideo,
  imageToVideoPlanningStateFailure,
  parseImageToVideoInitialContext,
  parseImageToVideoSetupContext,
} from "./state.js";

export async function setupImageToVideoEnvironment(
  contextValue: unknown,
  services: ImageToVideoSetupServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ImageToVideoContextV1> {
  const context = parseImageToVideoInitialContext(contextValue, runtime);
  throwIfCancelled(signal);
  try {
    await services.workspace.prepare(context.task_id, signal);
    throwIfCancelled(signal);
    for (const resource of context.input.images) {
      await services.media.assertImage({
        resource,
        task_id: context.task_id,
      }, signal);
      throwIfCancelled(signal);
    }
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw imageToVideoPlanningStateFailure;
  }

  const next = imageToVideoContextSchema.safeParse({
    ...context,
    intended: createImageToVideoIntendedVideo(context.task_id, motionOutputFormat(context.input)),
    progress: { completed_work: 10, total_work: 100 },
  });
  if (!next.success) throw imageToVideoPlanningStateFailure;
  return deepFreezeImageToVideo(
    parseImageToVideoSetupContext(next.data, runtime),
  );
}
