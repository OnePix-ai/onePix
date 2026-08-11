export interface DigitalHumanSecurityDifference {
  readonly id: string;
  readonly pointer: string;
  readonly legacy: string;
  readonly typescript: string;
}

export interface DigitalHumanCharacterizationTraceStage {
  readonly operations: readonly string[];
  readonly stage: string;
}

export interface DigitalHumanCharacterizationAudit {
  network_calls: number;
  operations: string[];
  paid_provider_calls: number;
}

export interface DigitalHumanCharacterizationOutput {
  artifacts: {
    narration: string;
    presenter: string;
    video: string;
  };
  mode: string;
  pipeline: string;
  presenter_source: string;
  resolved_script: string;
  warnings: string[];
}

export interface DigitalHumanCharacterizationRun {
  readonly audit: DigitalHumanCharacterizationAudit;
  readonly implementation: "legacy" | "typescript";
  readonly input: Record<string, unknown>;
  readonly output: DigitalHumanCharacterizationOutput;
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_model: Record<string, string>;
  readonly trace: readonly DigitalHumanCharacterizationTraceStage[];
}

export interface ComparedDigitalHumanCharacterization {
  readonly audit: DigitalHumanCharacterizationAudit;
  readonly input: Record<string, unknown>;
  readonly output: DigitalHumanCharacterizationOutput;
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_differences: readonly DigitalHumanSecurityDifference[];
  readonly trace: readonly DigitalHumanCharacterizationTraceStage[];
}

export interface DigitalHumanCharacterizationManifest {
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

export const DIGITAL_HUMAN_SCENARIO_IDS: readonly string[];
export const INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES:
  readonly DigitalHumanSecurityDifference[];

export function canonicalDigitalHumanCharacterizationJson(value: unknown): string;
export function assertRepeatedDigitalHumanCharacterization(
  implementation: string,
  first: Buffer,
  second: Buffer,
): string;
export function compareDigitalHumanCharacterizations(
  legacy: DigitalHumanCharacterizationRun,
  typescript: DigitalHumanCharacterizationRun,
): ComparedDigitalHumanCharacterization;
export function createDigitalHumanCharacterizationGolden(options: {
  readonly scenarios: readonly {
    readonly compared: ComparedDigitalHumanCharacterization;
    readonly inputBytes: Buffer;
    readonly legacyRepeatSha256: string;
    readonly typescriptRepeatSha256: string;
  }[];
}): {
  readonly files: Readonly<Record<string, Buffer>>;
  readonly manifest: DigitalHumanCharacterizationManifest;
};
