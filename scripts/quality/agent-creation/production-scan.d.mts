export interface AgentCreationScanOptions {
  readonly readText?: (path: string) => Promise<string>;
}

export interface AgentCreationProductionScanRecord {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_PASS";
  readonly schema_version: 1;
  readonly violations: readonly string[];
}

export interface AgentCreationProductionScanOptions {
  readonly candidate?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly scanOptions?: AgentCreationScanOptions;
  readonly writeEvidence?: (
    path: string,
    value: AgentCreationProductionScanRecord,
  ) => Promise<void>;
}

export function scanAgentCreationProductionSources(
  repositoryRoot: string,
  options?: AgentCreationScanOptions,
): Promise<readonly string[]>;

export function runAgentCreationProductionScan(
  options?: AgentCreationProductionScanOptions,
): Promise<AgentCreationProductionScanRecord>;
