import type { ReleaseCandidateManifestV1 } from "@onepix/release/identity";

export interface WriteReleaseCandidateInput {
  readonly channel: string;
  readonly now?: () => Date;
  readonly outputPath: string;
  readonly repositoryRoot: string;
  readonly requireTag?: boolean;
}

export function writeReleaseCandidate(
  input: WriteReleaseCandidateInput,
): Promise<ReleaseCandidateManifestV1>;

export function parseCandidateArgs(args: readonly string[]): {
  readonly channel: string;
  readonly outputPath: string;
};

export function runCandidateCli(
  args: readonly string[],
  options?: {
    readonly repositoryRoot?: string;
    readonly requireTag?: boolean;
  },
): Promise<ReleaseCandidateManifestV1>;
