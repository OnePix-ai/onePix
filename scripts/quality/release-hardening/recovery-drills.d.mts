import type {
  ReleaseHardeningRecoveryRawObservation,
  ReleaseHardeningRecoveryReport,
  ReleaseHardeningRecoveryScenarioId,
} from "./recovery-report.mjs";

export interface ReleaseHardeningRecoveryScenarioDefinition {
  readonly expected_renderer_survival: boolean;
  readonly required_check_ids: readonly string[];
  readonly scenario_id: ReleaseHardeningRecoveryScenarioId;
  readonly test_files: readonly string[];
  readonly test_name_pattern: string;
}

export interface ReleaseHardeningRecoveryScenarioResult {
  readonly cleanup_status: "PASS" | "FAILED";
  readonly committed_data_readable: boolean;
  readonly duplicate_paid_operation_identity: boolean;
  readonly explicit_resume: boolean;
  readonly external_request_count: number;
  readonly interrupted_terminal_count: number;
  readonly orphan_process_count: number;
  readonly paid_operation_count: number;
  readonly paid_operation_identities: readonly string[];
  readonly raw_observations: readonly ReleaseHardeningRecoveryRawObservation[];
  readonly renderer_private_value_count: number;
  readonly renderer_survived: boolean;
  readonly support_status: "SUPPORTED" | "UNSUPPORTED";
}

export const RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS:
  readonly ReleaseHardeningRecoveryScenarioDefinition[];

export function runReleaseHardeningRecoveryDrills(options: {
  readonly candidateSha: string;
  readonly executeScenario?: (
    definition: ReleaseHardeningRecoveryScenarioDefinition,
  ) => Promise<ReleaseHardeningRecoveryScenarioResult>;
  readonly outputPath?: string;
}): Promise<ReleaseHardeningRecoveryReport>;

export function runReleaseHardeningRecoveryCli(): Promise<ReleaseHardeningRecoveryReport>;
