import type { PipelineStepRuntime } from "@onepix/application";
import { artifactRefSchema, onePixErrorRecordSchema } from "@onepix/domain";

import {
  imageToVideoContextSchema,
  type ImageToVideoContextV1,
} from "../contracts.js";
import type { ImageToVideoGenerationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeImageToVideo,
  imageToVideoGenerationStateFailure,
  parseImageToVideoGeneratedContext,
  parseImageToVideoResolvedContext,
} from "./state.js";

export async function generateImageToVideo(
  contextValue: unknown,
  services: ImageToVideoGenerationServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<ImageToVideoContextV1> {
  const context = parseImageToVideoResolvedContext(contextValue, runtime);
  try {
    throwIfCancelled(signal);
    const result = await services.generation.generate({
        ...(context.input.media === undefined ? { first_frame: context.input.images[0]! } : { media: context.input.media }),
        height: context.input.height,
        parameters: context.input.parameters,
        prompt: context.input.prompt,
        selection: context.resolved_capability.selection,
        source: context.resolved_capability.source,
        task_id: context.task_id,
        width: context.input.width,
      }, signal, runtime);
    const candidate = artifactRefSchema.parse("artifact" in result ? result.artifact : result);
    throwIfCancelled(signal);
    const next = imageToVideoContextSchema.safeParse({
      ...context,
      candidate,
      ...("last_frame" in result ? { last_frame: result.last_frame } : {}),
      progress: { completed_work: 85, total_work: 100 },
    });
    if (!next.success) throw imageToVideoGenerationStateFailure;
    return deepFreezeImageToVideo(
      parseImageToVideoGeneratedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    const failure = onePixErrorRecordSchema.safeParse(error);
    throw failure.success ? Object.freeze(failure.data) : imageToVideoGenerationStateFailure;
  }
}
