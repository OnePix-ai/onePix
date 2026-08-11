export interface M9ScanOptions {
  readonly readText?: (path: string) => Promise<string>;
}

export interface M9ProductionScanRecord {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_PASS";
  readonly schema_version: 1;
  readonly violations: readonly string[];
}

export interface M9ProductionScanOptions {
  readonly candidate?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly scanOptions?: M9ScanOptions;
  readonly writeEvidence?: (
    path: string,
    value: M9ProductionScanRecord,
  ) => Promise<void>;
}

export function scanM9ProductionSources(
  repositoryRoot: string,
  options?: M9ScanOptions,
): Promise<readonly string[]>;

export function runM9ProductionScan(
  options?: M9ProductionScanOptions,
): Promise<M9ProductionScanRecord>;
