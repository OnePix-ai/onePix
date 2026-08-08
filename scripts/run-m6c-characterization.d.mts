import type { ImageToVideoCharacterizationManifest } from
  "./m6c/image-to-video-characterization.mjs";
import { runImageToVideoTypescriptCharacterization } from
  "./m6c/run-image-to-video-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runImageToVideoTypescriptCharacterization>
>;

export function runM6CCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<ImageToVideoCharacterizationManifest>;
