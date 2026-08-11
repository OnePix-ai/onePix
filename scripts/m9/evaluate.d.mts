export interface M9EvaluationEvidence {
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

export interface M9EvaluationOptions {
  readonly candidate?: string;
  readonly dataset?: unknown;
  readonly datasetPath?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly writeEvidence?: (
    path: string,
    value: M9EvaluationEvidence,
  ) => Promise<void>;
}

export function runM9Evaluation(
  options?: M9EvaluationOptions,
): Promise<M9EvaluationEvidence>;
