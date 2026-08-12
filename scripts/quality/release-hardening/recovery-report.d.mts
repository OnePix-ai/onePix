export type ReleaseHardeningRecoveryScenarioId =
  | "utility-exit"
  | "render-worker-exit"
  | "storage-enospc-eio"
  | "provider-disconnect"
  | "post-checkpoint-app-exit"
  | "update-corruption-truncation"
  | "installer-interruption"
  | "quarantine-shutdown";

export interface ReleaseHardeningRecoveryRawObservation {
  readonly check_id: string;
  readonly result: boolean | number;
}

export interface ReleaseHardeningRecoveryObservationInput {
  readonly cleanup_status: "PASS" | "FAILED";
  readonly committed_data_readable: boolean;
  readonly duplicate_paid_operation_identity: boolean;
  readonly expected_renderer_survival: boolean;
  readonly explicit_resume: boolean;
  readonly external_request_count: number;
  readonly fixture_sha256: string;
  readonly interrupted_terminal_count: number;
  readonly orphan_process_count: number;
  readonly paid_operation_count: number;
  readonly paid_operation_identities: readonly string[];
  readonly raw_observations: readonly ReleaseHardeningRecoveryRawObservation[];
  readonly renderer_private_value_count: number;
  readonly renderer_survived: boolean;
  readonly scenario_id: ReleaseHardeningRecoveryScenarioId;
  readonly support_status: "SUPPORTED" | "UNSUPPORTED";
}

export interface ReleaseHardeningRecoveryObservation extends ReleaseHardeningRecoveryObservationInput {
  readonly cleanup_status: "PASS";
  readonly committed_data_readable: true;
  readonly duplicate_paid_operation_identity: false;
  readonly explicit_resume: true;
  readonly raw_observations_sha256: string;
  readonly status: "PASS";
  readonly support_status: "SUPPORTED";
}

export interface ReleaseHardeningRecoveryReport {
  readonly candidate_sha: string;
  readonly fixture_digests: readonly {
    readonly scenario_id: ReleaseHardeningRecoveryScenarioId;
    readonly sha256: string;
  }[];
  readonly observations: readonly ReleaseHardeningRecoveryObservation[];
  readonly schema_version: 1;
  readonly summary: {
    readonly local_status: "PASS";
    readonly passed_scenarios: number;
    readonly scenario_count: number;
    readonly trusted_status: "TRUSTED_DEFERRED";
  };
}

export const RELEASE_HARDENING_RECOVERY_SCENARIO_IDS: readonly ReleaseHardeningRecoveryScenarioId[];
export function digestRecoveryFixture(value: unknown): string;
export function createRecoveryObservation(
  input: ReleaseHardeningRecoveryObservationInput,
): ReleaseHardeningRecoveryObservation;
export function createRecoveryReport(input: {
  readonly candidate_sha: string;
  readonly observations: readonly ReleaseHardeningRecoveryObservation[];
}): ReleaseHardeningRecoveryReport;
export function parseRecoveryReport(value: unknown): ReleaseHardeningRecoveryReport;
export function writeRecoveryReport(
  path: string,
  value: ReleaseHardeningRecoveryReport,
): Promise<void>;
