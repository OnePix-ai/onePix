export type M8RecoveryScenarioId =
  | "utility-exit"
  | "render-worker-exit"
  | "storage-enospc-eio"
  | "provider-disconnect"
  | "post-checkpoint-app-exit"
  | "update-corruption-truncation"
  | "installer-interruption"
  | "quarantine-shutdown";

export interface M8RecoveryRawObservation {
  readonly check_id: string;
  readonly result: boolean | number;
}

export interface M8RecoveryObservationInput {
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
  readonly raw_observations: readonly M8RecoveryRawObservation[];
  readonly renderer_private_value_count: number;
  readonly renderer_survived: boolean;
  readonly scenario_id: M8RecoveryScenarioId;
  readonly support_status: "SUPPORTED" | "UNSUPPORTED";
}

export interface M8RecoveryObservation extends M8RecoveryObservationInput {
  readonly cleanup_status: "PASS";
  readonly committed_data_readable: true;
  readonly duplicate_paid_operation_identity: false;
  readonly explicit_resume: true;
  readonly raw_observations_sha256: string;
  readonly status: "PASS";
  readonly support_status: "SUPPORTED";
}

export interface M8RecoveryReport {
  readonly candidate_sha: string;
  readonly fixture_digests: readonly {
    readonly scenario_id: M8RecoveryScenarioId;
    readonly sha256: string;
  }[];
  readonly observations: readonly M8RecoveryObservation[];
  readonly schema_version: 1;
  readonly summary: {
    readonly local_status: "PASS";
    readonly passed_scenarios: number;
    readonly scenario_count: number;
    readonly trusted_status: "TRUSTED_DEFERRED";
  };
}

export const m8RecoveryScenarioIds: readonly M8RecoveryScenarioId[];
export function digestRecoveryFixture(value: unknown): string;
export function createRecoveryObservation(
  input: M8RecoveryObservationInput,
): M8RecoveryObservation;
export function createRecoveryReport(input: {
  readonly candidate_sha: string;
  readonly observations: readonly M8RecoveryObservation[];
}): M8RecoveryReport;
export function parseRecoveryReport(value: unknown): M8RecoveryReport;
export function writeRecoveryReport(
  path: string,
  value: M8RecoveryReport,
): Promise<void>;
