import type { BigIntStats } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

import {
  createOnePixUserDataLayoutFromRoot,
  onePixPathFlavorForPlatform,
  type OnePixUserDataLayout,
} from "../shared/onepix-user-data-layout.js";

const MANAGED_DIRECTORIES: ReadonlyArray<keyof OnePixUserDataLayout> = Object.freeze([
  "root",
  "runtimeRoot",
  "configRoot",
  "backupsRoot",
  "dataRoot",
  "renderStylesRoot",
  "tasksRoot",
  "batchesRoot",
  "agentRoot",
  "projectsRoot",
  "workspaceRoot",
  "projectLeasesRoot",
  "cacheRoot",
  "mediaCacheRoot",
]);

class UserDataPreparationError extends Error {
  constructor() {
    super("Unable to prepare onePix user data");
    this.name = "UserDataPreparationError";
  }
}

export async function prepareOnePixUserDataLayout(
  homeRoot: string,
): Promise<OnePixUserDataLayout> {
  try {
    const canonicalHome = await realpath(homeRoot);
    const homeMetadata = await lstat(canonicalHome, { bigint: true });
    if (!homeMetadata.isDirectory()) throw new UserDataPreparationError();

    const root = join(canonicalHome, ".onepix");
    const layout = createOnePixUserDataLayoutFromRoot(
      root,
      onePixPathFlavorForPlatform(process.platform),
    );
    const identities = new Map<string, DirectoryIdentity>();

    for (const key of MANAGED_DIRECTORIES) {
      const path = layout[key];
      if (key === "workspaceRoot") {
        const parent = join(layout.root, "data");
        await createDirectory(parent);
        identities.set(parent, await validateDirectory(parent));
      }
      await createDirectory(path);
      identities.set(path, await validateDirectory(path));
    }

    const finalHome = await lstat(canonicalHome, { bigint: true });
    assertSameIdentity(snapshotDirectory(homeMetadata), snapshotDirectory(finalHome));
    for (const [path, identity] of identities) {
      assertSameIdentity(identity, await validateDirectory(path));
    }
    return layout;
  } catch (error) {
    if (error instanceof UserDataPreparationError) throw error;
    throw new UserDataPreparationError();
  }
}

async function createDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
}

async function validateDirectory(path: string): Promise<DirectoryIdentity> {
  const metadata = await lstat(path, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new UserDataPreparationError();
  }
  if (await realpath(path) !== path) {
    throw new UserDataPreparationError();
  }
  return snapshotDirectory(metadata);
}

interface DirectoryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

function snapshotDirectory(metadata: BigIntStats): DirectoryIdentity {
  return Object.freeze({ dev: metadata.dev, ino: metadata.ino });
}

function assertSameIdentity(
  expected: DirectoryIdentity,
  actual: DirectoryIdentity,
): void {
  if (expected.dev !== actual.dev || expected.ino !== actual.ino) {
    throw new UserDataPreparationError();
  }
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, "code");
  return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
    ? descriptor.value
    : undefined;
}
