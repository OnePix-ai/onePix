export interface M9PackageEvidenceOptions {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly repositoryRoot?: string;
  readonly runVerifier?: (
    candidate: string,
    repositoryRoot: string,
  ) => Promise<string>;
}

export function runM9PackageEvidence(
  options?: M9PackageEvidenceOptions,
): Promise<string>;
