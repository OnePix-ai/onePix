export interface M9SupplyChainEvidenceRecord {
  readonly candidate_sha: string;
  readonly component_count: number;
  readonly local_status: "LOCAL_PASS";
  readonly notices_sha256: string;
  readonly sbom_sha256: string;
  readonly schema_version: 1;
}

export interface M9SupplyChainEvidenceOptions {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly repositoryRoot?: string;
  readonly runSupplyChain?: (input: {
    readonly mode: "check";
    readonly repositoryRoot: string;
  }) => Promise<{
    readonly components: readonly unknown[];
    readonly notices_bytes: string;
    readonly sbom_bytes: string;
  }>;
  readonly writeEvidence?: (
    path: string,
    value: M9SupplyChainEvidenceRecord,
    repositoryRoot: string,
  ) => Promise<void>;
}

export function runM9SupplyChainEvidence(
  options?: M9SupplyChainEvidenceOptions,
): Promise<M9SupplyChainEvidenceRecord>;
