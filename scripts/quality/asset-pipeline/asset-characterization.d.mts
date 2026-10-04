export interface AssetSecurityDifference {
  readonly id: string;
  readonly pointer: string;
  readonly legacy: string;
  readonly typescript: string;
}

export interface AssetCharacterizationTraceStage {
  readonly operations: readonly unknown[];
  readonly stage: string;
}

export interface AssetCharacterizationRun {
  readonly implementation: "legacy" | "typescript";
  readonly input: Record<string, unknown>;
  readonly output: Record<string, unknown>;
  readonly safety: { readonly network_calls: number; readonly paid_provider_calls: number };
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_model: Record<string, string>;
  readonly trace: readonly AssetCharacterizationTraceStage[];
}

export interface ComparedAssetCharacterization {
  readonly input: Record<string, unknown>;
  readonly output: Record<string, unknown>;
  readonly safety: { readonly network_calls: 0; readonly paid_provider_calls: 0 };
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_differences: readonly AssetSecurityDifference[];
  readonly trace: readonly AssetCharacterizationTraceStage[];
}

export interface AssetCharacterizationManifest {
  readonly fixtures: Record<string, { readonly path: string; readonly sha256: string }>;
  readonly pipeline: string;
  readonly runs: {
    readonly legacy: { readonly repeat_sha256: string };
    readonly typescript: { readonly repeat_sha256: string };
  };
  readonly safety: { readonly network_calls: 0; readonly paid_provider_calls: 0 };
  readonly scenario_id: string;
  readonly schema_version: 1;
}

export const INTENTIONAL_ASSET_SECURITY_DIFFERENCES:
  readonly AssetSecurityDifference[];

export function canonicalAssetCharacterizationJson(value: unknown): string;
export function assertRepeatedAssetCharacterization(
  implementation: string,
  first: Buffer,
  second: Buffer,
): string;
export function compareAssetCharacterizations(
  legacy: AssetCharacterizationRun,
  typescript: AssetCharacterizationRun,
): ComparedAssetCharacterization;
export function createAssetCharacterizationGolden(options: {
  readonly compared: ComparedAssetCharacterization;
  readonly inputBytes: Buffer;
  readonly legacyRepeatSha256: string;
  readonly typescriptRepeatSha256: string;
}): {
  readonly files: Readonly<Record<string, Buffer>>;
  readonly manifest: AssetCharacterizationManifest;
};
