import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import { link, lstat, mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const MAX_TEMPLATE_BLOB_BYTES = 32 * 1_024 * 1_024;
export const MAX_TEMPLATE_MANIFEST_BYTES = 1 * 1_024 * 1_024;

const READ_CHUNK_BYTES = 64 * 1_024;
const sha256Pattern = /^[a-f0-9]{64}$/u;

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

interface HandleState {
  closed: boolean;
  readonly handle: FileHandle;
}

interface DirectoryGuard {
  readonly handle: FileHandle;
  readonly identity: FileIdentity;
  readonly path: string;
}

export interface VerifiedBlob {
  readonly bytes: Uint8Array;
  close(): Promise<void>;
}

export interface OpenedPinnedFile extends VerifiedBlob {
  readonly sha256: string;
}

export class BundleStorageError extends Error {
  constructor() {
    super("Template bundle storage verification failed");
    this.name = "BundleStorageError";
  }
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

function noFollowFlag(): number {
  if (process.platform === "win32") {
    return 0;
  }
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function directoryFlag(): number {
  return typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0;
}

export function pinResourcesRoot(resourcesRoot: string): string {
  try {
    if (typeof resourcesRoot !== "string" || resourcesRoot.length === 0) {
      throw new BundleStorageError();
    }
    const root = resolve(resourcesRoot);
    const metadata = lstatSync(root);
    if (metadata.isSymbolicLink() || !metadata.isDirectory() || realpathSync.native(root) !== root) {
      throw new BundleStorageError();
    }
    return root;
  } catch {
    throw new BundleStorageError();
  }
}

function validateSegments(segments: readonly string[]): void {
  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        typeof segment !== "string" ||
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.includes("/") ||
        segment.includes("\\") ||
        segment.includes("\0"),
    )
  ) {
    throw new BundleStorageError();
  }
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function openDirectory(path: string, signal?: AbortSignal): Promise<DirectoryGuard> {
  checkAbort(signal);
  const before = await lstat(path);
  if (before.isSymbolicLink() || !before.isDirectory()) {
    throw new BundleStorageError();
  }
  const handle = await open(path, constants.O_RDONLY | directoryFlag() | noFollowFlag());
  const state: HandleState = { closed: false, handle };
  try {
    const opened = await handle.stat();
    const after = await lstat(path);
    if (
      !opened.isDirectory() ||
      after.isSymbolicLink() ||
      !after.isDirectory() ||
      !sameIdentity(opened, before) ||
      !sameIdentity(after, before)
    ) {
      throw new BundleStorageError();
    }
    checkAbort(signal);
    return { handle, identity: { dev: opened.dev, ino: opened.ino }, path };
  } catch (error) {
    try {
      await closeHandles([state]);
    } catch {
      throw new BundleStorageError();
    }
    throw error;
  }
}

async function assertDirectoryStable(guard: DirectoryGuard): Promise<void> {
  const opened = await guard.handle.stat();
  const current = await lstat(guard.path);
  if (
    !opened.isDirectory() ||
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    !sameIdentity(opened, guard.identity) ||
    !sameIdentity(current, guard.identity)
  ) {
    throw new BundleStorageError();
  }
}

async function assertDirectoriesStable(guards: readonly DirectoryGuard[]): Promise<void> {
  for (const guard of guards) {
    await assertDirectoryStable(guard);
  }
}

async function closeHandles(handles: readonly HandleState[]): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (let index = handles.length - 1; index >= 0; index -= 1) {
      const state = handles[index]!;
      if (state.closed) {
        continue;
      }
      try {
        await state.handle.close();
        state.closed = true;
      } catch {
        // A second bounded pass retries only handles that did not close.
      }
    }
  }
  if (handles.some(({ closed }) => !closed)) {
    throw new BundleStorageError();
  }
}

function assertContained(root: string, target: string): void {
  const descendant = relative(root, target);
  if (descendant.length === 0 || isAbsolute(descendant) || descendant.startsWith(`..${sep}`) || descendant === "..") {
    throw new BundleStorageError();
  }
}

async function assertOpenedFile(
  handle: FileHandle,
  path: string,
  expected: FileIdentity,
  expectedSize: number | undefined,
): Promise<number> {
  const opened = await handle.stat();
  const current = await lstat(path);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    current.isSymbolicLink() ||
    !current.isFile() ||
    current.nlink !== 1 ||
    !sameIdentity(opened, expected) ||
    !sameIdentity(current, expected) ||
    !Number.isSafeInteger(opened.size) ||
    opened.size < 0 ||
    (expectedSize !== undefined && opened.size !== expectedSize)
  ) {
    throw new BundleStorageError();
  }
  return opened.size;
}

async function readBounded(
  handle: FileHandle,
  size: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly sha256: string }> {
  if (size > maxBytes) {
    throw new BundleStorageError();
  }
  const bytes = Buffer.allocUnsafe(size);
  const hash = createHash("sha256");
  let position = 0;
  while (position < size) {
    checkAbort(signal);
    const length = Math.min(READ_CHUNK_BYTES, size - position);
    const { bytesRead } = await handle.read(bytes, position, length, position);
    if (bytesRead === 0) {
      throw new BundleStorageError();
    }
    hash.update(bytes.subarray(position, position + bytesRead));
    position += bytesRead;
  }
  checkAbort(signal);
  const probe = Buffer.allocUnsafe(1);
  const { bytesRead: probeBytes } = await handle.read(probe, 0, 1, size);
  if (probeBytes !== 0) {
    throw new BundleStorageError();
  }
  checkAbort(signal);
  return { bytes, sha256: hash.digest("hex") };
}

export async function openPinnedFile(
  resourcesRoot: string,
  segments: readonly string[],
  maxBytes: number,
  expectedSize?: number,
  signal?: AbortSignal,
): Promise<OpenedPinnedFile> {
  const handles: HandleState[] = [];
  try {
    checkAbort(signal);
    validateSegments(segments);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw new BundleStorageError();
    }
    if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > maxBytes)) {
      throw new BundleStorageError();
    }

    const root = pinResourcesRoot(resourcesRoot);
    const target = join(root, ...segments);
    assertContained(root, target);
    const directories = [root, ...segments.slice(0, -1).map((_, index) => join(root, ...segments.slice(0, index + 1)))];
    const guards: DirectoryGuard[] = [];
    for (const directory of directories) {
      const guard = await openDirectory(directory, signal);
      guards.push(guard);
      handles.push({ closed: false, handle: guard.handle });
      await assertDirectoriesStable(guards);
    }

    const before = await lstat(target);
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
      throw new BundleStorageError();
    }
    const expectedIdentity = { dev: before.dev, ino: before.ino };
    await assertDirectoriesStable(guards);
    checkAbort(signal);
    const fileHandle = await open(target, constants.O_RDONLY | noFollowFlag());
    handles.push({ closed: false, handle: fileHandle });
    const size = await assertOpenedFile(fileHandle, target, expectedIdentity, expectedSize);
    await assertDirectoriesStable(guards);
    const value = await readBounded(fileHandle, size, maxBytes, signal);
    await assertOpenedFile(fileHandle, target, expectedIdentity, expectedSize);
    await assertDirectoriesStable(guards);
    checkAbort(signal);

    const close = async (): Promise<void> => {
      if (handles.every(({ closed }) => closed)) {
        return;
      }
      await closeHandles(handles);
    };
    return Object.freeze({ bytes: value.bytes, close, sha256: value.sha256 });
  } catch (error) {
    try {
      await closeHandles(handles);
    } catch {
      throw new BundleStorageError();
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    throw new BundleStorageError();
  }
}

/** Create-only publication under the same guarded namespace used by bundle reads. */
export async function publishPinnedFile(
  resourcesRoot: string,
  segments: readonly string[],
  input: Uint8Array,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<void> {
  checkAbort(signal);
  validateSegments(segments);
  if (!(input instanceof Uint8Array) || input.byteLength > maxBytes ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_TEMPLATE_BLOB_BYTES) {
    throw new BundleStorageError();
  }
  const bytes = new Uint8Array(input);
  const expectedDigest = createHash("sha256").update(bytes).digest("hex");
  const root = pinResourcesRoot(resourcesRoot);
  const path = join(root, ...segments);
  assertContained(root, path);
  const guards: DirectoryGuard[] = [];
  const handles: HandleState[] = [];
  let temporary: string | undefined;
  let temporaryIdentity: FileIdentity | undefined;
  const readExisting = async () => {
    const opened = await openPinnedFile(root, segments, maxBytes, bytes.byteLength, signal);
    try {
      if (opened.sha256 !== expectedDigest) throw new BundleStorageError();
    } finally { await opened.close(); }
  };
  const removeTemporary = async () => {
    if (!temporary || !temporaryIdentity) return;
    await assertDirectoriesStable(guards);
    const metadata = await lstat(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (metadata && (!metadata.isFile() || metadata.isSymbolicLink() || !sameIdentity(metadata, temporaryIdentity))) {
      throw new BundleStorageError();
    }
    if (metadata) await unlink(temporary);
    temporary = undefined;
  };
  try {
    const directories = [root, ...segments.slice(0, -1).map((_, index) => join(root, ...segments.slice(0, index + 1)))];
    for (const [index, directory] of directories.entries()) {
      await assertDirectoriesStable(guards);
      checkAbort(signal);
      if (index !== 0) {
        await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      }
      const guard = await openDirectory(directory, signal);
      guards.push(guard);
      handles.push({ closed: false, handle: guard.handle });
      await assertDirectoriesStable(guards);
    }
    const exists = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (exists) { await readExisting(); return; }
    await assertDirectoriesStable(guards);
    checkAbort(signal);
    temporary = join(guards.at(-1)!.path, `.onepix-publish-${randomUUID()}`);
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag(), 0o600);
    const state = { closed: false, handle };
    handles.push(state);
    const created = await handle.stat();
    temporaryIdentity = { dev: created.dev, ino: created.ino };
    if (!created.isFile() || created.nlink !== 1) throw new BundleStorageError();
    await assertDirectoriesStable(guards);
    await handle.writeFile(bytes);
    await handle.sync();
    await assertOpenedFile(handle, temporary, temporaryIdentity, bytes.byteLength);
    await handle.close(); state.closed = true;
    await assertDirectoriesStable(guards);
    checkAbort(signal);
    await link(temporary, path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await removeTemporary();
    await assertDirectoriesStable(guards);
    for (const guard of [...guards].reverse()) await guard.handle.sync();
    await readExisting();
  } finally {
    try { await removeTemporary(); } finally { await closeHandles(handles); }
  }
}

export class ContentAddressedBlobStore {
  readonly #resourcesRoot: string;

  constructor(resourcesRoot: string) {
    this.#resourcesRoot = pinResourcesRoot(resourcesRoot);
  }

  async openVerified(sha256: string, expectedSize: number, signal?: AbortSignal): Promise<VerifiedBlob> {
    if (!sha256Pattern.test(sha256)) {
      throw new BundleStorageError();
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const opened = await openPinnedFile(
        this.#resourcesRoot,
        ["templates", "blobs", "sha256", sha256.slice(0, 2), sha256],
        MAX_TEMPLATE_BLOB_BYTES,
        expectedSize,
        signal,
      );
      if (opened.sha256 === sha256) {
        return Object.freeze({ bytes: opened.bytes, close: opened.close });
      }
      await opened.close();
    }
    throw new BundleStorageError();
  }
}
