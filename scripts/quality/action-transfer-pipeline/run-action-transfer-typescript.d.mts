import type { ActionTransferCharacterizationRun } from
  "./action-transfer-characterization.mjs";

export function projectActionTransferRuntimeSelection(value: unknown): Readonly<{
  model_id: string;
  provider_id: string;
}>;

export function runActionTransferTypescriptCharacterization(
  value: unknown,
): Promise<ActionTransferCharacterizationRun>;
