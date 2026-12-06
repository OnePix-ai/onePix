export interface RcTestArtifact {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface RcTestBuildInfo {
  readonly schema_version: 1;
  readonly unsigned_test_package: true;
  readonly developer_signed: false;
  readonly notarized: false;
  readonly source_commit: string;
  readonly version: string;
  readonly target: string;
  readonly assets: readonly RcTestArtifact[];
}

export function collectRcTestArtifacts(input: {
  readonly repositoryRoot: string;
  readonly target: string;
  readonly version: string;
  readonly channel?: "rc" | "stable";
}): Promise<{
  readonly outputDirectory: string;
  readonly info: RcTestBuildInfo;
}>;
