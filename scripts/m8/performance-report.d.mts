export type M8PerformanceSubjectId = "offline_pipeline" | "ffmpeg_path";
export type M8PerformanceOrder = "python-first" | "typescript-first";

export interface M8PerformanceTiming {
  readonly completed_ns: string;
  readonly duration_ns: string;
  readonly started_ns: string;
}

export interface M8PerformancePair {
  readonly order: M8PerformanceOrder;
  readonly output_sha256: string;
  readonly pair_index: number;
  readonly python: M8PerformanceTiming;
  readonly typescript: M8PerformanceTiming;
}

export interface M8PerformanceRuntimeIdentity {
  readonly executable_sha256: string;
  readonly implementation: "python" | "typescript";
  readonly version: string;
}

export interface M8PerformanceSharedRuntimeIdentity {
  readonly configuration_sha256: string;
  readonly ffmpeg_sha256: string;
  readonly ffprobe_sha256: string;
  readonly target: "darwin-arm64" | "darwin-x64" | "win32-x64";
  readonly version: "8.0.1";
}

export interface M8PerformanceSubjectInput {
  readonly external_request_count: number;
  readonly fixture_sha256: string;
  readonly id: M8PerformanceSubjectId;
  readonly paid_operation_count: number;
  readonly python_runtime: M8PerformanceRuntimeIdentity;
  readonly samples: readonly M8PerformancePair[];
  readonly shared_runtime: M8PerformanceSharedRuntimeIdentity | null;
  readonly typescript_runtime: M8PerformanceRuntimeIdentity;
  readonly warmups: readonly M8PerformancePair[];
}

export interface M8PerformanceReport {
  readonly candidate_sha: string;
  readonly host: Readonly<Record<string, string>>;
  readonly protocol: typeof m8PerformanceProtocol;
  readonly python_reference: {
    readonly commit: string;
    readonly source_tree_sha256: string;
    readonly verified_files: number;
  };
  readonly schema_version: 1;
  readonly subjects: readonly (M8PerformanceSubjectInput & {
    readonly budget: Readonly<Record<string, number | boolean>>;
    readonly statistics: Readonly<Record<string, unknown>>;
    readonly status: "PASS";
  })[];
  readonly summary: {
    readonly local_status: "PASS";
    readonly subject_count: number;
    readonly trusted_status: "TRUSTED_DEFERRED";
  };
}

export const m8PerformanceProtocol: Readonly<{
  measured_pairs: 30;
  warmup_pairs: 5;
}>;
export function performancePairOrder(pairIndex: number): M8PerformanceOrder;
export function summarizePerformanceSeries(
  durationNanoseconds: readonly number[],
): Readonly<{
  mad_ms: number;
  p50_ms: number;
  p95_ms: number;
  sample_count: number;
}>;
export function createPerformanceReport(input: {
  readonly candidate_sha: string;
  readonly host: Readonly<Record<string, string>>;
  readonly python_reference: M8PerformanceReport["python_reference"];
  readonly subjects: readonly M8PerformanceSubjectInput[];
}): M8PerformanceReport;
export function createPerformanceReport(input: unknown): M8PerformanceReport;
export function parsePerformanceReport(value: unknown): M8PerformanceReport;
export function writePerformanceReport(
  path: string,
  value: M8PerformanceReport,
): Promise<void>;
