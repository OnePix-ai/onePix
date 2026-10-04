export interface ReleaseHardeningProcessCommandResult {
  readonly stderr: string;
  readonly stdout: string;
}

export type ReleaseHardeningProcessCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<ReleaseHardeningProcessCommandResult>;

export interface ReleaseHardeningOwnedProcessOptions {
  readonly parentPid: number;
  readonly platform: "darwin" | "win32";
  readonly run?: ReleaseHardeningProcessCommandRunner;
}

export interface ReleaseHardeningUtilityMetricOptions {
  readonly pid: number;
  readonly platform: "darwin" | "win32";
  readonly run?: ReleaseHardeningProcessCommandRunner;
}

export interface ReleaseHardeningUtilityProcessMetrics {
  readonly active_handles: number;
  readonly pid: number;
  readonly rss_bytes: number;
}

export function listOwnedProcessIds(
  options: ReleaseHardeningOwnedProcessOptions,
): Promise<readonly number[]>;

export function discoverOwnedUtilityPid(
  options: ReleaseHardeningOwnedProcessOptions,
): Promise<number>;

export function readOwnedUtilityProcessMetrics(
  options: ReleaseHardeningUtilityMetricOptions,
): Promise<ReleaseHardeningUtilityProcessMetrics>;
