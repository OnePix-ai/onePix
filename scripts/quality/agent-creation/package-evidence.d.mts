export interface AgentCreationPackageEvidenceOptions {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly repositoryRoot?: string;
  readonly runVerifier?: (
    candidate: string,
    repositoryRoot: string,
  ) => Promise<string>;
}

export function runAgentCreationPackageEvidence(
  options?: AgentCreationPackageEvidenceOptions,
): Promise<string>;
