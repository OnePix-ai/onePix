import type { ActionTransferCharacterizationManifest } from
  "./quality/action-transfer-pipeline/action-transfer-characterization.mjs";
import { runActionTransferTypescriptCharacterization } from
  "./quality/action-transfer-pipeline/run-action-transfer-typescript.mjs";

type TypescriptResult = Awaited<
  ReturnType<typeof runActionTransferTypescriptCharacterization>
>;

export function runActionTransferPipelineCharacterization(options?: {
  readonly mode?: "check";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<ActionTransferCharacterizationManifest>;
