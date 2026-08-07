import { lstat, rename, rm } from "node:fs/promises";

const defaultOperations = Object.freeze({ lstat, rename, rm });

/**
 * Completes recovery from an interrupted directory swap.
 *
 * @param {{ backupRoot: string; targetRoot: string }} paths
 * @param {{
 *   lstat(path: string): Promise<unknown>;
 *   rename(source: string, destination: string): Promise<void>;
 *   rm(path: string, options: { force: boolean; recursive: boolean }): Promise<void>;
 * }} [operations]
 */
export async function recoverDirectorySwap(
  { backupRoot, targetRoot },
  operations = defaultOperations,
) {
  if (!(await pathExists(backupRoot, operations))) {
    return;
  }
  if (await pathExists(targetRoot, operations)) {
    await operations.rm(backupRoot, { force: true, recursive: true });
    return;
  }
  await operations.rename(backupRoot, targetRoot);
}

/**
 * Installs a staged directory while preserving the reviewed target on failure.
 *
 * @param {{
 *   backupRoot: string;
 *   stagedRoot: string;
 *   targetRoot: string;
 * }} paths
 * @param {{
 *   rename(source: string, destination: string): Promise<void>;
 *   rm(path: string, options: { force: boolean; recursive: boolean }): Promise<void>;
 * }} [operations]
 */
export async function replaceDirectoryWithRollback(
  { backupRoot, stagedRoot, targetRoot },
  operations = defaultOperations,
) {
  let targetWasMoved = false;
  try {
    await operations.rename(targetRoot, backupRoot);
    targetWasMoved = true;
  } catch (error) {
    if (!isMissingPath(error)) {
      throw error;
    }
  }

  try {
    await operations.rename(stagedRoot, targetRoot);
  } catch (installError) {
    if (targetWasMoved) {
      try {
        await operations.rename(backupRoot, targetRoot);
      } catch (rollbackError) {
        throw new AggregateError(
          [installError, rollbackError],
          "Visual baseline installation and rollback failed",
        );
      }
    }
    throw installError;
  }

  if (targetWasMoved) {
    await operations.rm(backupRoot, { force: true, recursive: true });
  }
}

function isMissingPath(error) {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

async function pathExists(path, operations) {
  try {
    await operations.lstat(path);
    return true;
  } catch (error) {
    if (isMissingPath(error)) {
      return false;
    }
    throw error;
  }
}
