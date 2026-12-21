import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

import type { AtomicFileAdapter } from "./credential-service.js";

const MAX_ATOMIC_FILE_BYTES = 1_048_576;
const VALID_FILE_NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/u;

export interface AtomicFileAdapterOptions {
  /** Refuse a local key readable outside its owner on POSIX. */
  readonly ownerOnly?: boolean;
  readonly previous?: {
    readonly fileName: string;
    readonly root: string;
  };
}

class AtomicFileError extends Error {
  constructor() {
    super("Atomic persistence failed");
    this.name = "AtomicFileError";
  }
}

export function createAtomicFileAdapter(
  root: string,
  fileName: string,
  options: AtomicFileAdapterOptions = {},
): AtomicFileAdapter {
  assertRootAndName(root, fileName);
  if (options.previous !== undefined) {
    assertRootAndName(options.previous.root, options.previous.fileName);
  }

  const target = join(root, fileName);
  const previous = options.previous === undefined
    ? undefined
    : Object.freeze({
      root: options.previous.root,
      target: join(options.previous.root, options.previous.fileName),
    });

  return Object.freeze({
    async readAtomic(): Promise<Uint8Array | undefined> {
      try {
        const rootIdentity = await validateRoot(root, true);
        if (rootIdentity === undefined) return undefined;
        const current = await readValidatedFile(target, true, options.ownerOnly);
        await assertRootIdentity(root, rootIdentity);
        return current?.bytes;
      } catch (error) {
        if (error instanceof AtomicFileError) throw error;
        throw new AtomicFileError();
      }
    },

    async writeAtomic(value: Uint8Array, expected?: Uint8Array): Promise<void> {
      const bytes = snapshotBytes(value);
      const match = expected === undefined ? undefined : snapshotBytes(expected);
      try {
        const rootIdentity = await requiredRoot(root);
        const current = await readValidatedFile(target, true);
        if (match && (!current || !Buffer.from(match).equals(current.bytes))) throw new AtomicFileError();
        if (current !== undefined && previous !== undefined) {
          const previousRoot = await requiredRoot(previous.root);
          await replaceFile(previous.root, previousRoot, previous.target, current.bytes);
        }
        await replaceFile(root, rootIdentity, target, bytes, current?.identity);
      } catch (error) {
        if (error instanceof AtomicFileError) throw error;
        throw new AtomicFileError();
      }
    },

    async writeNewAtomic(value: Uint8Array): Promise<boolean> {
      const bytes = snapshotBytes(value);
      let temporary: string | undefined;
      let handle: FileHandle | undefined;
      try {
        const rootIdentity = await requiredRoot(root);
        temporary = temporaryPath(root, fileName);
        handle = await createTemporary(temporary, bytes);
        await handle.close();
        handle = undefined;
        await assertRootIdentity(root, rootIdentity);
        try {
          await link(temporary, target);
        } catch (error) {
          if (errorCode(error) === "EEXIST") return false;
          throw error;
        }
        await unlink(temporary);
        temporary = undefined;
        await syncDirectory(root);
        return true;
      } catch (error) {
        if (error instanceof AtomicFileError) throw error;
        throw new AtomicFileError();
      } finally {
        await handle?.close().catch(() => undefined);
        if (temporary !== undefined) await unlink(temporary).catch(() => undefined);
      }
    },
  });
}

interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
}

interface RootIdentity {
  readonly canonical: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

async function requiredRoot(root: string): Promise<RootIdentity> {
  await mkdir(root, { mode: 0o700, recursive: true });
  const identity = await validateRoot(root, false);
  if (identity === undefined) throw new AtomicFileError();
  return identity;
}

async function validateRoot(root: string, absentAllowed: boolean): Promise<RootIdentity | undefined> {
  let metadata;
  try {
    metadata = await lstat(root, { bigint: true });
  } catch (error) {
    if (absentAllowed && errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new AtomicFileError();
  const canonical = await realpath(root);
  const canonicalMetadata = await lstat(canonical, { bigint: true });
  if (
    !canonicalMetadata.isDirectory() ||
    canonicalMetadata.dev !== metadata.dev ||
    canonicalMetadata.ino !== metadata.ino
  ) {
    throw new AtomicFileError();
  }
  return Object.freeze({ canonical, dev: metadata.dev, ino: metadata.ino });
}

async function assertRootIdentity(root: string, expected: RootIdentity): Promise<void> {
  const actual = await validateRoot(root, false);
  if (
    actual === undefined ||
    actual.canonical !== expected.canonical ||
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino
  ) {
    throw new AtomicFileError();
  }
}

async function readValidatedFile(
  target: string,
  absentAllowed: boolean,
  ownerOnly = false,
): Promise<{ readonly bytes: Uint8Array; readonly identity: FileIdentity } | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (absentAllowed && errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  try {
    const before = await handle.stat({ bigint: true });
    if (ownerOnly && process.platform !== "win32" &&
        (before.uid !== BigInt(process.getuid!()) || (before.mode & 0o077n) !== 0n)) {
      throw new AtomicFileError();
    }
    if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_ATOMIC_FILE_BYTES)) {
      throw new AtomicFileError();
    }
    const bytes = new Uint8Array(Number(before.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (bytesRead === 0) throw new AtomicFileError();
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const identity = snapshotFile(before);
    assertFileIdentity(identity, snapshotFile(after));
    return Object.freeze({ bytes, identity });
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function replaceFile(
  root: string,
  rootIdentity: RootIdentity,
  target: string,
  bytes: Uint8Array,
  expected?: FileIdentity,
): Promise<void> {
  const current = await readValidatedFile(target, true);
  if (expected !== undefined) {
    if (current === undefined) throw new AtomicFileError();
    assertFileIdentity(expected, current.identity);
  }

  const temporary = temporaryPath(root, "transaction");
  let handle: FileHandle | undefined;
  try {
    handle = await createTemporary(temporary, bytes);
    await handle.close();
    handle = undefined;
    await assertRootIdentity(root, rootIdentity);
    const beforeRename = await readValidatedFile(target, true);
    if (current === undefined) {
      if (beforeRename !== undefined) throw new AtomicFileError();
    } else if (beforeRename === undefined) {
      throw new AtomicFileError();
    } else {
      assertFileIdentity(current.identity, beforeRename.identity);
    }
    await rename(temporary, target);
    await syncDirectory(root);
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

async function createTemporary(path: string, bytes: Uint8Array): Promise<FileHandle> {
  const handle = await open(
    path,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

function snapshotBytes(value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength > MAX_ATOMIC_FILE_BYTES) {
    throw new AtomicFileError();
  }
  return new Uint8Array(value);
}

function snapshotFile(metadata: {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
}): FileIdentity {
  return Object.freeze({ dev: metadata.dev, ino: metadata.ino, size: metadata.size });
}

function assertFileIdentity(expected: FileIdentity, actual: FileIdentity): void {
  if (
    expected.dev !== actual.dev ||
    expected.ino !== actual.ino ||
    expected.size !== actual.size
  ) {
    throw new AtomicFileError();
  }
}

function assertRootAndName(root: string, fileName: string): void {
  if (
    !isAbsolute(root) ||
    normalize(root) !== root ||
    root.includes("\u0000") ||
    !VALID_FILE_NAME.test(fileName)
  ) {
    throw new Error("Invalid atomic file");
  }
}

function temporaryPath(root: string, label: string): string {
  return join(root, `.${label}.${randomUUID()}.tmp`);
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, "code");
  return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
    ? descriptor.value
    : undefined;
}

async function syncDirectory(path: string): Promise<void> {
  let directory: FileHandle | undefined;
  try {
    directory = await open(path, constants.O_RDONLY);
    await directory.sync();
  } catch {
    // Some supported filesystems do not permit directory fsync after atomic rename.
  } finally {
    await directory?.close().catch(() => undefined);
  }
}
