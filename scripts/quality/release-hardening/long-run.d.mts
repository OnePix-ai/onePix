import type { ReleaseHardeningUtilityProcessMetrics } from "./process-metrics.mjs";
import type { ReleaseHardeningRuntimeTarget } from "./startup.mjs";

export type ReleaseHardeningLongRunPipeline =
  | "standard"
  | "asset-based"
  | "digital-human"
  | "image-to-video"
  | "action-transfer";
export type ReleaseHardeningLongRunLifecycle = "complete" | "cancel" | "resume";

export interface ReleaseHardeningLongRunScheduleEntry {
  readonly index: number;
  readonly lifecycle: ReleaseHardeningLongRunLifecycle;
  readonly phase: "warmup" | "measured";
  readonly pipeline_id: ReleaseHardeningLongRunPipeline;
  readonly restart_utility: boolean;
}

export interface ReleaseHardeningLongRunTaskObservation {
  readonly index: number;
  readonly lifecycle: ReleaseHardeningLongRunLifecycle;
  readonly pipeline_id: ReleaseHardeningLongRunPipeline;
  readonly restart_utility: boolean;
  readonly status: "cancelled" | "completed";
}

export interface ReleaseHardeningLongRunStoreValidation {
  readonly artifacts: true;
  readonly checkpoints: true;
  readonly events: true;
  readonly history: true;
}

export interface ReleaseHardeningLongRunReport {
  readonly baseline_metrics: ReleaseHardeningUtilityProcessMetrics;
  readonly candidate_sha: string;
  readonly external_request_count: 0;
  readonly final_metrics: ReleaseHardeningUtilityProcessMetrics;
  readonly metrics: {
    readonly active_handle_delta: number;
    readonly active_handle_limit: 16;
    readonly rss_growth_bytes: number;
    readonly rss_growth_fraction: number;
    readonly rss_growth_limit_bytes: number;
    readonly rss_growth_limit_fraction: 0.25;
  };
  readonly orphan_process_count: 0;
  readonly paid_operation_count: 0;
  readonly pipelines: typeof RELEASE_HARDENING_LONG_RUN_PIPELINES;
  readonly protocol: typeof RELEASE_HARDENING_LONG_RUN_PROTOCOL;
  readonly runtime_target: ReleaseHardeningRuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
  readonly store_validation: ReleaseHardeningLongRunStoreValidation;
  readonly tasks: readonly ReleaseHardeningLongRunTaskObservation[];
}

export const RELEASE_HARDENING_LONG_RUN_PROTOCOL: Readonly<{
  cancel_cycles: 10;
  measured_tasks: 30;
  resume_cycles: 10;
  utility_restart_cycles: 3;
  warmup_tasks: 5;
}>;

export const RELEASE_HARDENING_LONG_RUN_PIPELINES: readonly [
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
];

export function createLongRunSchedule(): Readonly<{
  measured: readonly ReleaseHardeningLongRunScheduleEntry[];
  warmups: readonly ReleaseHardeningLongRunScheduleEntry[];
}>;

export function createLongRunReport(value: unknown): ReleaseHardeningLongRunReport;

export function selectStableUtilityMetrics(
  samples: readonly ReleaseHardeningUtilityProcessMetrics[],
  label: "baseline" | "final",
): ReleaseHardeningUtilityProcessMetrics;

export function runLongRunProtocol(options: {
  readonly candidateSha: string;
  readonly cleanup: () => Promise<{ readonly orphan_process_count: number }>;
  readonly inspectSafety: () => Promise<{
    readonly external_request_count: number;
    readonly paid_operation_count: number;
  }>;
  readonly measure: (
    phase: "baseline" | "final",
  ) => Promise<ReleaseHardeningUtilityProcessMetrics>;
  readonly outputPath?: string;
  readonly restartUtility: (entry: ReleaseHardeningLongRunScheduleEntry) => Promise<void>;
  readonly runTask: (
    entry: ReleaseHardeningLongRunScheduleEntry,
    controls: { readonly restartUtility: () => Promise<void> },
  ) => Promise<ReleaseHardeningLongRunTaskObservation | undefined>;
  readonly runtimeTarget: ReleaseHardeningRuntimeTarget;
  readonly validateStores: () => Promise<ReleaseHardeningLongRunStoreValidation>;
}): Promise<ReleaseHardeningLongRunReport>;

export function runReleaseHardeningLongRunCli(): Promise<ReleaseHardeningLongRunReport>;

export function readTaskEventTail(onePixRoot: string, taskId: string): Promise<string>;
export function validateDesktopStores(onePixRoot: string, taskIds: readonly string[], page: {
  evaluate: (...args: unknown[]) => Promise<unknown>;
}): Promise<ReleaseHardeningLongRunStoreValidation>;
