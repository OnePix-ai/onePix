import type { ImageToVideoCharacterizationRun } from
  "./image-to-video-characterization.mjs";

export function projectImageToVideoRuntimeSelection(value: unknown): Readonly<{
  model_id: string;
  provider_id: string;
}>;

export function runImageToVideoTypescriptCharacterization(
  value: unknown,
): Promise<ImageToVideoCharacterizationRun>;
