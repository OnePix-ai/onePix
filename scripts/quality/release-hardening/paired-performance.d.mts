import type {
  ReleaseHardeningPerformanceReport,
  ReleaseHardeningPerformanceRuntimeIdentity,
  ReleaseHardeningPerformanceSharedRuntimeIdentity,
  ReleaseHardeningPerformanceSubjectId,
} from "./performance-report.mjs";

export interface ReleaseHardeningPerformanceSubjectDefinition {
  readonly id: ReleaseHardeningPerformanceSubjectId;
  readonly max_p95_ratio: 1.15 | 1.1;
}

export interface ReleaseHardeningPerformanceIdentitySnapshot {
  readonly host: Readonly<Record<string, string>>;
  readonly subjects: readonly {
    readonly fixture_sha256: string;
    readonly id: ReleaseHardeningPerformanceSubjectId;
    readonly shared_runtime: ReleaseHardeningPerformanceSharedRuntimeIdentity | null;
    readonly typescript_runtime: ReleaseHardeningPerformanceRuntimeIdentity;
  }[];
}

export interface ReleaseHardeningPerformanceSampleRequest {
  readonly implementation: "typescript";
  readonly phase: "warmup" | "measured";
  readonly sampleIndex: number;
  readonly subject: ReleaseHardeningPerformanceSubjectDefinition;
}

export interface ReleaseHardeningPerformanceSampleResult {
  readonly completed_ns: string;
  readonly external_request_count: number;
  readonly output_sha256: string;
  readonly paid_operation_count: number;
  readonly started_ns: string;
}

export const RELEASE_HARDENING_PERFORMANCE_SUBJECT_DEFINITIONS:
  readonly ReleaseHardeningPerformanceSubjectDefinition[];

export function runPairedPerformanceProtocol(options: {
  readonly candidateSha: string;
  readonly inspectIdentities: () => Promise<ReleaseHardeningPerformanceIdentitySnapshot>;
  readonly outputPath?: string;
  readonly runSample: (
    request: ReleaseHardeningPerformanceSampleRequest,
  ) => ReleaseHardeningPerformanceSampleResult | undefined |
    Promise<ReleaseHardeningPerformanceSampleResult | undefined>;
}): Promise<ReleaseHardeningPerformanceReport>;

export function runReleaseHardeningPerformanceCli(): Promise<ReleaseHardeningPerformanceReport>;
