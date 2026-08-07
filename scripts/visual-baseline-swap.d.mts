export interface VisualBaselineSwapOperations {
  rename(source: string, destination: string): Promise<void>;
  rm(
    path: string,
    options: { force: boolean; recursive: boolean },
  ): Promise<void>;
}

export interface VisualBaselineRecoveryOperations
  extends VisualBaselineSwapOperations {
  lstat(path: string): Promise<unknown>;
}

export interface VisualBaselineRecoveryPaths {
  readonly backupRoot: string;
  readonly targetRoot: string;
}

export interface VisualBaselineSwapPaths {
  readonly backupRoot: string;
  readonly stagedRoot: string;
  readonly targetRoot: string;
}

export function replaceDirectoryWithRollback(
  paths: VisualBaselineSwapPaths,
  operations?: VisualBaselineSwapOperations,
): Promise<void>;

export function recoverDirectorySwap(
  paths: VisualBaselineRecoveryPaths,
  operations?: VisualBaselineRecoveryOperations,
): Promise<void>;
