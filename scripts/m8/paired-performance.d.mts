import type {
  M8PerformanceOrder,
  M8PerformanceReport,
  M8PerformanceRuntimeIdentity,
  M8PerformanceSharedRuntimeIdentity,
  M8PerformanceSubjectId,
} from "./performance-report.mjs";

export interface M8PerformanceSubjectDefinition {
  readonly id: M8PerformanceSubjectId;
  readonly max_p95_ratio: 1.15 | 1.1;
}

export interface M8PerformanceIdentitySnapshot {
  readonly host: Readonly<Record<string, string>>;
  readonly python_reference: M8PerformanceReport["python_reference"];
  readonly subjects: readonly {
    readonly fixture_sha256: string;
    readonly id: M8PerformanceSubjectId;
    readonly python_runtime: M8PerformanceRuntimeIdentity;
    readonly shared_runtime: M8PerformanceSharedRuntimeIdentity | null;
    readonly typescript_runtime: M8PerformanceRuntimeIdentity;
  }[];
}

export interface M8PerformanceSampleRequest {
  readonly implementation: "python" | "typescript";
  readonly order: M8PerformanceOrder;
  readonly pairIndex: number;
  readonly phase: "warmup" | "measured";
  readonly subject: M8PerformanceSubjectDefinition;
}

export interface M8PerformanceSampleResult {
  readonly completed_ns: string;
  readonly external_request_count: number;
  readonly output_sha256: string;
  readonly paid_operation_count: number;
  readonly started_ns: string;
}

export const m8PerformanceSubjectDefinitions:
  readonly M8PerformanceSubjectDefinition[];

export function runPairedPerformanceProtocol(options: {
  readonly candidateSha: string;
  readonly inspectIdentities: () => Promise<M8PerformanceIdentitySnapshot>;
  readonly outputPath?: string;
  readonly runSample: (
    request: M8PerformanceSampleRequest,
  ) => Promise<M8PerformanceSampleResult | undefined>;
}): Promise<M8PerformanceReport>;

export function runM8PerformanceCli(): Promise<M8PerformanceReport>;
