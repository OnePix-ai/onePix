export interface M8AuditResult {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_INCOMPLETE" | "LOCAL_PASS";
  readonly schema_version: 1;
  readonly trusted_status: "TRUSTED_DEFERRED";
}

export function auditM8Evidence(options: {
  readonly candidateSha: string;
  readonly gatePath?: string;
  readonly now?: Date;
  readonly repositoryRoot: string;
}): Promise<M8AuditResult>;
