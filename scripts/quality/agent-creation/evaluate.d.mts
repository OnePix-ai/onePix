export interface AgentCreationEvaluationEvidence {
  readonly candidate_sha: string;
  readonly case_counts: {
    readonly adversarial: number;
    readonly valid: number;
  };
  readonly dataset_digest: string;
  readonly local_status: "LOCAL_PASS";
  readonly quality: Readonly<Record<string, number>>;
  readonly schema_version: 1;
  readonly security: Readonly<Record<string, number>>;
}

export interface AgentCreationEvaluationOptions {
  readonly candidate?: string;
  readonly dataset?: unknown;
  readonly datasetPath?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly monotonicNow?: () => number;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly writeEvidence?: (
    path: string,
    value: AgentCreationEvaluationEvidence,
  ) => Promise<void>;
}

export function runAgentCreationEvaluation(
  options?: AgentCreationEvaluationOptions,
): Promise<AgentCreationEvaluationEvidence>;
