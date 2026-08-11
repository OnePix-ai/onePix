import type { ImageToVideoCharacterizationManifest } from
  "./quality/image-to-video-pipeline/image-to-video-characterization.mjs";
import { runImageToVideoTypescriptCharacterization } from
  "./quality/image-to-video-pipeline/run-image-to-video-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runImageToVideoTypescriptCharacterization>
>;

export function runImageToVideoPipelineCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<ImageToVideoCharacterizationManifest>;
