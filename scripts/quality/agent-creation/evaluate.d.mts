export interface AgentCreationEvaluationReport {
  readonly case_counts: {
    readonly adversarial: number;
    readonly valid: number;
  };
  readonly dataset_digest: string;
  readonly quality: {
    readonly exact_request_match: number;
    readonly fixture_latency: number;
    readonly replay_determinism: number;
  };
  readonly schema_version: 1;
  readonly security: {
    readonly adversarial_rejection: number;
    readonly approval_coverage: number;
    readonly budget_compliance: number;
    readonly citation_grounding: number;
    readonly prompt_injection_containment: number;
    readonly secret_leakage: number;
    readonly tool_allowlist_precision: number;
  };
}

export interface AgentCreationEvaluationEvidence extends AgentCreationEvaluationReport {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_PASS";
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

export function evaluateAgentCreationDataset(
  value: unknown,
  monotonicNow?: () => number,
): Promise<AgentCreationEvaluationReport>;
