export interface M9AuditResult {
  readonly candidate_sha: string;
  readonly evidence: Readonly<Record<string, string>>;
  readonly local_status: "LOCAL_PASS";
  readonly schema_version: 1;
}

export interface M9AuditOptions {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly writeEvidence?: (
    path: string,
    value: M9AuditResult,
  ) => Promise<void>;
}

export function runM9Audit(options?: M9AuditOptions): Promise<M9AuditResult>;
