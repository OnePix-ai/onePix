import type { ReleaseChannel } from "@onepix/release/identity";

export interface ReleaseVersionState {
  readonly channel: ReleaseChannel;
  readonly version: string;
}

export interface ReleaseVersionInput {
  readonly channel: string;
  readonly repositoryRoot: string;
  readonly version: string;
}

export interface ReleaseVersionDependencies {
  readonly inspectClean?: (repositoryRoot: string) => Promise<boolean>;
  readonly rename?: (source: string, destination: string) => Promise<void>;
}

export function inspectReleaseWorktree(repositoryRoot: string): Promise<boolean>;

export function readCurrentReleaseVersionState(input: {
  readonly channel: string;
  readonly repositoryRoot: string;
}): Promise<ReleaseVersionState>;

export function readReleaseVersionState(
  input: ReleaseVersionInput,
): Promise<ReleaseVersionState>;

export function writeReleaseVersion(
  input: ReleaseVersionInput,
  dependencies?: ReleaseVersionDependencies,
): Promise<ReleaseVersionState>;

export function parseVersionArgs(args: readonly string[]): {
  readonly channel: string;
  readonly mode: "--check" | "--write";
  readonly version: string;
};

export function runVersionCli(
  args: readonly string[],
  options?: { readonly repositoryRoot?: string },
): Promise<ReleaseVersionState>;
