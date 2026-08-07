export interface M9AuditResult {
  readonly candidate_sha: string;
  readonly evidence: Readonly<Record<string, string>>;
  readonly local_status: "LOCAL_PASS";
  readonly schema_version: 1;
}

export interface M9AuditOptions {
  readonly repositoryRoot?: string;
}

export function runM9Audit(options?: M9AuditOptions): Promise<M9AuditResult>;
