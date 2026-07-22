import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import {
  lstat,
  open,
  readdir,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { ResourceResolution, ResourceResolver } from "@onepix/application";
import { relativeArtifactPathSchema } from "@onepix/domain";

import {
  asStorageFailure,
  DirectoryGuard,
  noFollowFlag,
  readFileHandleBounded,
  StorageFailure,
  type DirectoryIdentityToken,
  validateTasksRoot,
  withDirectoryGuard,
} from "./atomic-json.js";

export const MAX_RESOURCE_BYTES = 16 * 1_024 * 1_024;

const MAX_PATH_BYTES = 4_096;
const PORTABLE_RESERVED_NAME = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

export interface LayeredResourceRoots {
  readonly legacyRoot: string;
  readonly packagedRoot: string;
  readonly userRoot: string;
}

interface ResourceLayer {
  readonly identity: DirectoryIdentityToken;
  readonly root: string;
  readonly source: ResourceResolution["source"];
}

interface DirectoryReference {
  readonly identity: DirectoryIdentityToken;
  readonly path: string;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

export class LayeredResourceResolver implements ResourceResolver {
  readonly #layers: readonly ResourceLayer[];

  constructor(roots: LayeredResourceRoots) {
    this.#layers = Object.freeze([
      pinLayer(roots.userRoot, "user"),
      pinLayer(roots.legacyRoot, "legacy"),
      pinLayer(roots.packagedRoot, "packaged"),
    ]);
  }

  async resolve(relativePath: string): Promise<ResourceResolution | undefined> {
    try {
      const parsedPath = parsePortablePath(relativePath);
      for (const layer of this.#layers) {
        const resolution = await resolveFromLayer(layer, parsedPath);
        if (resolution !== undefined) {
          return resolution;
        }
      }
      return undefined;
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

function pinLayer(root: string, source: ResourceLayer["source"]): ResourceLayer {
  try {
    const initial = lstatSync(root);
    if (initial.isSymbolicLink() || !initial.isDirectory()) {
      throw new StorageFailure();
    }
    const canonicalRoot = validateTasksRoot(root);
    const canonical = lstatSync(canonicalRoot);
    const realPath = realpathSync.native(canonicalRoot);
    if (
      canonical.isSymbolicLink() ||
      !canonical.isDirectory() ||
      canonical.dev !== initial.dev ||
      canonical.ino !== initial.ino ||
      realPath !== canonicalRoot
    ) {
      throw new StorageFailure();
    }
    return Object.freeze({
      identity: { dev: canonical.dev, ino: canonical.ino, realPath },
      root: canonicalRoot,
      source,
    });
  } catch (error) {
    throw asStorageFailure(error);
  }
}

function parsePortablePath(value: unknown): string {
  const path = relativeArtifactPathSchema.parse(value);
  if (Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES) {
    throw new StorageFailure();
  }
  for (const segment of path.split("/")) {
    if (
      Buffer.byteLength(segment, "utf8") > 255 ||
      segment.includes(":") ||
      /[ .]$/u.test(segment) ||
      PORTABLE_RESERVED_NAME.test(segment)
    ) {
      throw new StorageFailure();
    }
  }
  return path;
}

async function resolveFromLayer(
  layer: ResourceLayer,
  relativePath: string,
): Promise<ResourceResolution | undefined> {
  const segments = relativePath.split("/");
  const fileName = segments.pop();
  if (fileName === undefined) {
    throw new StorageFailure();
  }
  return withDirectoryGuard(layer.root, async (rootGuard) => {
    await rootGuard.assertStable();
    let directory: DirectoryReference = { identity: layer.identity, path: layer.root };
    for (const segment of segments) {
      const child = await getExactChildDirectory(
        directory,
        segment,
        directory.path === layer.root ? rootGuard : undefined,
      );
      if (child === undefined) {
        await rootGuard.assertStable();
        return undefined;
      }
      directory = child;
    }
    const exactFileName = await getExactEntryName(directory, fileName);
    if (exactFileName === undefined) {
      await rootGuard.assertStable();
      return undefined;
    }
    const path = join(directory.path, exactFileName);
    const resolution = await readResource(layer, directory, path, relativePath);
    await rootGuard.assertStable();
    return resolution;
  }, layer.identity);
}

async function getExactChildDirectory(
  parent: DirectoryReference,
  segment: string,
  retainedParentGuard?: DirectoryGuard,
): Promise<DirectoryReference | undefined> {
  if (retainedParentGuard !== undefined) {
    return acquireExactChildDirectory(parent, segment, retainedParentGuard);
  }
  return withDirectoryGuard(parent.path, async (parentGuard) =>
    acquireExactChildDirectory(parent, segment, parentGuard),
  parent.identity);
}

async function acquireExactChildDirectory(
  parent: DirectoryReference,
  segment: string,
  parentGuard: DirectoryGuard,
): Promise<DirectoryReference | undefined> {
  const exactSegment = await getExactEntryNameWhileGuarded(parent, segment, parentGuard);
  if (exactSegment === undefined) {
    return undefined;
  }
  const path = join(parent.path, exactSegment);
  await parentGuard.assertStable();
  const child = await DirectoryGuard.tryOpen(path);
  if (child === undefined) {
    await parentGuard.assertStable();
    return undefined;
  }
  try {
    const identity = child.identityToken();
    const descendant = relative(parent.identity.realPath, identity.realPath);
    if (descendant !== segment || isAbsolute(descendant) || descendant.includes(sep)) {
      throw new StorageFailure();
    }
    await child.assertStable();
    await parentGuard.assertStable();
    return { identity, path };
  } finally {
    await child.close();
  }
}

async function getExactEntryName(
  directory: DirectoryReference,
  expected: string,
): Promise<string | undefined> {
  return withDirectoryGuard(directory.path, async (guard) =>
    getExactEntryNameWhileGuarded(directory, expected, guard),
  directory.identity);
}

async function getExactEntryNameWhileGuarded(
  directory: DirectoryReference,
  expected: string,
  guard: DirectoryGuard,
): Promise<string | undefined> {
  await guard.assertStable();
  const entries = await readdir(directory.path);
  await guard.assertStable();
  const aliases = entries.filter((entry) => entry.toLowerCase() === expected.toLowerCase());
  if (aliases.length === 0) {
    return undefined;
  }
  if (aliases.length !== 1 || aliases[0] !== expected) {
    throw new StorageFailure();
  }
  return aliases[0];
}

async function readResource(
  layer: ResourceLayer,
  directory: DirectoryReference,
  path: string,
  relativePath: string,
): Promise<ResourceResolution> {
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(directory.path, async (guard) => {
      await guard.assertStable();
      const before = await ownedRegularFile(path);
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      await assertOpenedFile(handle, path, before);
      const opened = await handle.stat();
      if (!Number.isSafeInteger(opened.size) || opened.size > MAX_RESOURCE_BYTES) {
        throw new StorageFailure();
      }
      const finalPath = await realpath(path);
      assertFinalContainment(layer, finalPath, relativePath);
      const bytes = await readFileHandleBounded(handle, MAX_RESOURCE_BYTES);
      await guard.assertStable();
      await assertOpenedFile(handle, path, before);
      await handle.close();
      handle = undefined;
      return Object.freeze({
        bytes: Uint8Array.from(bytes),
        relative_path: relativePath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        source: layer.source,
      });
    }, directory.identity);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

async function ownedRegularFile(path: string): Promise<FileIdentity> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.nlink !== 1) {
    throw new StorageFailure();
  }
  return { dev: metadata.dev, ino: metadata.ino };
}

async function assertOpenedFile(
  handle: FileHandle,
  path: string,
  expected: FileIdentity,
): Promise<void> {
  const opened = await handle.stat();
  const current = await lstat(path);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    current.isSymbolicLink() ||
    !current.isFile() ||
    current.nlink !== 1 ||
    opened.dev !== expected.dev ||
    opened.ino !== expected.ino ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino
  ) {
    throw new StorageFailure();
  }
}

function assertFinalContainment(
  layer: ResourceLayer,
  finalPath: string,
  expectedPath: string,
): void {
  const descendant = relative(layer.identity.realPath, finalPath);
  const expected = expectedPath.split("/").join(sep);
  if (descendant !== expected || isAbsolute(descendant) || descendant.startsWith(`..${sep}`)) {
    throw new StorageFailure();
  }
}
