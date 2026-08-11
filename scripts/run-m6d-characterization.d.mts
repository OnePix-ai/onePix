import type { ActionTransferCharacterizationManifest } from
  "./m6d/action-transfer-characterization.mjs";
import { runActionTransferTypescriptCharacterization } from
  "./m6d/run-action-transfer-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runActionTransferTypescriptCharacterization>
>;

export function runM6DCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<ActionTransferCharacterizationManifest>;
