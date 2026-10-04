import type { DigitalHumanCharacterizationManifest } from
  "./quality/digital-human-pipeline/digital-human-characterization.mjs";
import { runDigitalHumanTypescriptCharacterization } from
  "./quality/digital-human-pipeline/run-digital-human-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runDigitalHumanTypescriptCharacterization>
>;

export function runDigitalHumanPipelineCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<DigitalHumanCharacterizationManifest>;
