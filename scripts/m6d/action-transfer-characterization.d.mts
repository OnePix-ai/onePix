export interface ActionTransferSecurityDifference {
  readonly id: string;
  readonly pointer: string;
  readonly legacy: string;
  readonly typescript: string;
}

export interface ActionTransferCharacterizationSelection {
  readonly model_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string;
}

export interface ActionTransferCharacterizationAudit {
  network_calls: number;
  paid_provider_calls: number;
  video_generate: {
    capability: string;
    operation: string;
    provider_duration_seconds: number;
    reference_window_seconds: number;
    resource_ids: string[];
    roles: string[];
    selection: ActionTransferCharacterizationSelection;
  };
}

export interface ActionTransferCharacterizationRun {
  readonly audit: ActionTransferCharacterizationAudit;
  readonly implementation: "legacy" | "typescript";
  readonly input: {
    readonly character_image: string;
    readonly declared_reference_duration_seconds: number;
    readonly prompt: string;
    readonly reference_video: string;
    readonly selection: ActionTransferCharacterizationSelection;
  };
  readonly output: {
    readonly character_image: string;
    readonly pipeline: string;
    readonly prompt: string;
    readonly provider_duration_seconds: number;
    readonly reference_video: string;
    readonly reference_window_seconds: number;
    readonly selection: ActionTransferCharacterizationSelection;
    readonly source: "direct" | "workflow";
    readonly video: string;
    readonly warnings: readonly string[];
  };
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_model: Record<string, string>;
  readonly trace: readonly {
    readonly operations: readonly string[];
    readonly stage: string;
  }[];
}

export interface ComparedActionTransferCharacterization
extends Omit<ActionTransferCharacterizationRun, "implementation" | "security_model"> {
  readonly security_differences: readonly ActionTransferSecurityDifference[];
}

export interface ActionTransferCharacterizationManifest {
  readonly network_calls: 0;
  readonly paid_provider_calls: 0;
  readonly pipeline: string;
  readonly scenarios: readonly {
    readonly id: string;
    readonly input: { readonly path: string; readonly sha256: string };
    readonly output: { readonly path: string; readonly sha256: string };
    readonly runs: {
      readonly legacy: { readonly repeat_sha256: string };
      readonly typescript: { readonly repeat_sha256: string };
    };
  }[];
  readonly schema_version: 1;
  readonly security_differences: {
    readonly path: string;
    readonly sha256: string;
  };
}

export const ACTION_TRANSFER_SCENARIO_IDS: readonly string[];
export const INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES:
  readonly ActionTransferSecurityDifference[];
export function canonicalActionTransferCharacterizationJson(value: unknown): string;
export function assertRepeatedActionTransferCharacterization(
  implementation: string,
  first: Buffer,
  second: Buffer,
): string;
export function compareActionTransferCharacterizations(
  legacy: ActionTransferCharacterizationRun,
  typescript: ActionTransferCharacterizationRun,
): ComparedActionTransferCharacterization;
export function createActionTransferCharacterizationGolden(options: {
  readonly scenarios: readonly {
    readonly compared: ComparedActionTransferCharacterization;
    readonly inputBytes: Buffer;
    readonly legacyRepeatSha256: string;
    readonly typescriptRepeatSha256: string;
  }[];
}): {
  readonly files: Readonly<Record<string, Buffer>>;
  readonly manifest: ActionTransferCharacterizationManifest;
};
