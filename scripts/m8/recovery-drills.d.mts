import type {
  M8RecoveryRawObservation,
  M8RecoveryReport,
  M8RecoveryScenarioId,
} from "./recovery-report.mjs";

export interface M8RecoveryScenarioDefinition {
  readonly expected_renderer_survival: boolean;
  readonly required_check_ids: readonly string[];
  readonly scenario_id: M8RecoveryScenarioId;
  readonly test_files: readonly string[];
  readonly test_name_pattern: string;
}

export interface M8RecoveryScenarioResult {
  readonly cleanup_status: "PASS" | "FAILED";
  readonly committed_data_readable: boolean;
  readonly duplicate_paid_operation_identity: boolean;
  readonly explicit_resume: boolean;
  readonly external_request_count: number;
  readonly interrupted_terminal_count: number;
  readonly orphan_process_count: number;
  readonly paid_operation_count: number;
  readonly paid_operation_identities: readonly string[];
  readonly raw_observations: readonly M8RecoveryRawObservation[];
  readonly renderer_private_value_count: number;
  readonly renderer_survived: boolean;
  readonly support_status: "SUPPORTED" | "UNSUPPORTED";
}

export const m8RecoveryScenarioDefinitions:
  readonly M8RecoveryScenarioDefinition[];

export function runM8RecoveryDrills(options: {
  readonly candidateSha: string;
  readonly executeScenario?: (
    definition: M8RecoveryScenarioDefinition,
  ) => Promise<M8RecoveryScenarioResult>;
  readonly outputPath?: string;
}): Promise<M8RecoveryReport>;

export function runM8RecoveryCli(): Promise<M8RecoveryReport>;
