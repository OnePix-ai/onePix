import {
  imageToVideoContextSchema,
  imageToVideoResolvedCapabilitySchema,
  type ImageToVideoContextV1,
} from "../contracts.js";
import type { ImageToVideoCapabilityServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeImageToVideo,
  imageToVideoPlanningStateFailure,
  parseImageToVideoResolvedContext,
  parseImageToVideoSetupContext,
} from "./state.js";

export async function resolveImageToVideoCapability(
  contextValue: unknown,
  services: ImageToVideoCapabilityServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ImageToVideoContextV1> {
  const context = parseImageToVideoSetupContext(contextValue, runtime);
  throwIfCancelled(signal);
  let resolved: unknown;
  try {
    resolved = await services.capabilities.resolve({
      selection: context.input.selection,
      task_id: context.task_id,
    }, signal);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw imageToVideoPlanningStateFailure;
  }

  const capability = imageToVideoResolvedCapabilitySchema.safeParse(resolved);
  if (!capability.success) throw imageToVideoPlanningStateFailure;
  const next = imageToVideoContextSchema.safeParse({
    ...context,
    progress: { completed_work: 20, total_work: 100 },
    resolved_capability: capability.data,
  });
  if (!next.success) throw imageToVideoPlanningStateFailure;
  return deepFreezeImageToVideo(
    parseImageToVideoResolvedContext(next.data, runtime),
  );
}
