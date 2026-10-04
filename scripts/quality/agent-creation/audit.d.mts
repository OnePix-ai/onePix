export interface AgentCreationAuditResult {
  readonly candidate_sha: string;
  readonly evidence: Readonly<Record<string, string>>;
  readonly local_status: "LOCAL_PASS";
  readonly schema_version: 1;
}

export interface AgentCreationAuditOptions {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly writeEvidence?: (
    path: string,
    value: AgentCreationAuditResult,
  ) => Promise<void>;
}

export function runAgentCreationAudit(
  options?: AgentCreationAuditOptions,
): Promise<AgentCreationAuditResult>;
