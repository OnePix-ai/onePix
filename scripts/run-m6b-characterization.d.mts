import type { DigitalHumanCharacterizationManifest } from
  "./m6b/digital-human-characterization.mjs";
import { runDigitalHumanTypescriptCharacterization } from
  "./m6b/run-digital-human-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runDigitalHumanTypescriptCharacterization>
>;

export function runM6BCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<DigitalHumanCharacterizationManifest>;
