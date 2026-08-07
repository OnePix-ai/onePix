export interface M8ProcessCommandResult {
  readonly stderr: string;
  readonly stdout: string;
}

export type M8ProcessCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<M8ProcessCommandResult>;

export interface M8OwnedProcessOptions {
  readonly parentPid: number;
  readonly platform: "darwin" | "win32";
  readonly run?: M8ProcessCommandRunner;
}

export interface M8UtilityMetricOptions {
  readonly pid: number;
  readonly platform: "darwin" | "win32";
  readonly run?: M8ProcessCommandRunner;
}

export interface M8UtilityProcessMetrics {
  readonly active_handles: number;
  readonly pid: number;
  readonly rss_bytes: number;
}

export function listOwnedProcessIds(
  options: M8OwnedProcessOptions,
): Promise<readonly number[]>;

export function discoverOwnedUtilityPid(
  options: M8OwnedProcessOptions,
): Promise<number>;

export function readOwnedUtilityProcessMetrics(
  options: M8UtilityMetricOptions,
): Promise<M8UtilityProcessMetrics>;
