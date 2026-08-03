import {
  imageToVideoContextSchema,
  type ImageToVideoContextV1,
  type ImageToVideoIntendedVideo,
  type ImageToVideoMeasuredPublishedVideo,
  type ImageToVideoResolvedCapability,
} from "../contracts.js";

export const imageToVideoPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Image-to-Video planning state is invalid",
  retryable: false,
});

export const imageToVideoGenerationStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Image-to-Video generation state is invalid",
  retryable: false,
});

export const imageToVideoPublicationStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Image-to-Video publication state is invalid",
  retryable: false,
});

export const imageToVideoFinalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Image-to-Video finalization failed",
  retryable: false,
});

interface StateRuntime {
  readonly taskId: string;
}

interface ImageToVideoStateFailure {
  readonly code: "WORKFLOW_FAILED";
  readonly message: string;
  readonly retryable: false;
}

export type ImageToVideoSetupContext = ImageToVideoContextV1 & {
  readonly intended: ImageToVideoIntendedVideo;
};
export type ImageToVideoResolvedContext = ImageToVideoSetupContext & {
  readonly resolved_capability: ImageToVideoResolvedCapability;
};
export type ImageToVideoGeneratedContext = ImageToVideoResolvedContext & {
  readonly candidate: NonNullable<ImageToVideoContextV1["candidate"]>;
};
export type ImageToVideoPublishedContext = ImageToVideoGeneratedContext & {
  readonly final_video: ImageToVideoMeasuredPublishedVideo;
};
export type ImageToVideoFinalizedContext = ImageToVideoPublishedContext;

export function deepFreezeImageToVideo<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreezeImageToVideo(nested);
    Object.freeze(value);
  }
  return value;
}

function parseState(
  value: unknown,
  runtime: StateRuntime,
  completedWork: number,
  failure: ImageToVideoStateFailure,
): ImageToVideoContextV1 {
  const parsed = imageToVideoContextSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.task_id !== runtime.taskId ||
    parsed.data.progress.completed_work !== completedWork
  ) {
    throw failure;
  }
  return deepFreezeImageToVideo(parsed.data);
}

export function parseImageToVideoInitialContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoContextV1 {
  return parseState(value, runtime, 0, imageToVideoPlanningStateFailure);
}

export function parseImageToVideoSetupContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoSetupContext {
  return parseState(
    value,
    runtime,
    10,
    imageToVideoPlanningStateFailure,
  ) as ImageToVideoSetupContext;
}

export function parseImageToVideoResolvedContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoResolvedContext {
  return parseState(
    value,
    runtime,
    20,
    imageToVideoPlanningStateFailure,
  ) as ImageToVideoResolvedContext;
}

export function parseImageToVideoGeneratedContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoGeneratedContext {
  return parseState(
    value,
    runtime,
    85,
    imageToVideoGenerationStateFailure,
  ) as ImageToVideoGeneratedContext;
}

export function parseImageToVideoPublishedContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoPublishedContext {
  return parseState(
    value,
    runtime,
    95,
    imageToVideoPublicationStateFailure,
  ) as ImageToVideoPublishedContext;
}

export function parseImageToVideoFinalizedContext(
  value: unknown,
  runtime: StateRuntime,
): ImageToVideoFinalizedContext {
  return parseState(
    value,
    runtime,
    100,
    imageToVideoFinalizationFailure,
  ) as ImageToVideoFinalizedContext;
}
