import type { M8UtilityProcessMetrics } from "./process-metrics.mjs";
import type { M8RuntimeTarget } from "./startup.mjs";

export type M8LongRunPipeline =
  | "standard"
  | "asset-based"
  | "digital-human"
  | "image-to-video"
  | "action-transfer";
export type M8LongRunLifecycle = "complete" | "cancel" | "resume";

export interface M8LongRunScheduleEntry {
  readonly index: number;
  readonly lifecycle: M8LongRunLifecycle;
  readonly phase: "warmup" | "measured";
  readonly pipeline_id: M8LongRunPipeline;
  readonly restart_utility: boolean;
}

export interface M8LongRunTaskObservation {
  readonly index: number;
  readonly lifecycle: M8LongRunLifecycle;
  readonly pipeline_id: M8LongRunPipeline;
  readonly restart_utility: boolean;
  readonly status: "cancelled" | "completed";
}

export interface M8LongRunStoreValidation {
  readonly artifacts: true;
  readonly checkpoints: true;
  readonly events: true;
  readonly history: true;
}

export interface M8LongRunReport {
  readonly baseline_metrics: M8UtilityProcessMetrics;
  readonly candidate_sha: string;
  readonly external_request_count: 0;
  readonly final_metrics: M8UtilityProcessMetrics;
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
  readonly pipelines: typeof m8LongRunPipelines;
  readonly protocol: typeof m8LongRunProtocol;
  readonly runtime_target: M8RuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
  readonly store_validation: M8LongRunStoreValidation;
  readonly tasks: readonly M8LongRunTaskObservation[];
}

export const m8LongRunProtocol: Readonly<{
  cancel_cycles: 10;
  measured_tasks: 30;
  resume_cycles: 10;
  utility_restart_cycles: 3;
  warmup_tasks: 5;
}>;

export const m8LongRunPipelines: readonly [
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
];

export function createLongRunSchedule(): Readonly<{
  measured: readonly M8LongRunScheduleEntry[];
  warmups: readonly M8LongRunScheduleEntry[];
}>;

export function createLongRunReport(value: unknown): M8LongRunReport;

export function runLongRunProtocol(options: {
  readonly candidateSha: string;
  readonly cleanup: () => Promise<{ readonly orphan_process_count: number }>;
  readonly inspectSafety: () => Promise<{
    readonly external_request_count: number;
    readonly paid_operation_count: number;
  }>;
  readonly measure: (
    phase: "baseline" | "final",
  ) => Promise<M8UtilityProcessMetrics>;
  readonly outputPath?: string;
  readonly restartUtility: (entry: M8LongRunScheduleEntry) => Promise<void>;
  readonly runTask: (
    entry: M8LongRunScheduleEntry,
    controls: { readonly restartUtility: () => Promise<void> },
  ) => Promise<M8LongRunTaskObservation | undefined>;
  readonly runtimeTarget: M8RuntimeTarget;
  readonly validateStores: () => Promise<M8LongRunStoreValidation>;
}): Promise<M8LongRunReport>;

export function runM8LongRunCli(): Promise<M8LongRunReport>;
