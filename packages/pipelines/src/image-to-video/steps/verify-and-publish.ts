import {
  imageToVideoContextSchema,
  imageToVideoMeasuredPublishedVideoSchema,
  type ImageToVideoContextV1,
} from "../contracts.js";
import type { ImageToVideoPublicationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeImageToVideo,
  imageToVideoPublicationStateFailure,
  parseImageToVideoGeneratedContext,
  parseImageToVideoPublishedContext,
} from "./state.js";

export async function verifyAndPublishImageToVideo(
  contextValue: unknown,
  services: ImageToVideoPublicationServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ImageToVideoContextV1> {
  const context = parseImageToVideoGeneratedContext(contextValue, runtime);
  try {
    throwIfCancelled(signal);
    const finalVideo = imageToVideoMeasuredPublishedVideoSchema.parse(
      await services.media.publishFinal({
        candidate: context.candidate,
        output: context.intended,
        task_id: context.task_id,
      }, signal),
    );
    throwIfCancelled(signal);
    const next = imageToVideoContextSchema.safeParse({
      ...context,
      final_video: finalVideo,
      progress: { completed_work: 95, total_work: 100 },
    });
    if (!next.success) throw imageToVideoPublicationStateFailure;
    return deepFreezeImageToVideo(
      parseImageToVideoPublishedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw imageToVideoPublicationStateFailure;
  }
}
