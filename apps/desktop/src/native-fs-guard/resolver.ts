import {
  spawn as nodeSpawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable, Writable } from "node:stream";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import {
  NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH,
  nativeFsGuardManifestFailure,
  parseNativeFsGuardManifest,
  type NativeFsGuardRuntimeTarget,
  type NativeFsGuardTargetRecord,
} from "./manifest.js";

const MAX_MANIFEST_BYTES = 1024 * 1024;

export interface WindowsNativeFsGuardFileInspection {
  readonly aclSafe: boolean;
  readonly executableType: boolean;
  readonly reparsePoint: boolean;
}

export interface NativeFsGuardResolverOptions {
  readonly arch?: NodeJS.Architecture;
  readonly inspectWindowsBinary?: (
    handle: FileHandle,
  ) => Promise<WindowsNativeFsGuardFileInspection>;
  readonly platform: NodeJS.Platform;
  readonly resourcesRoot: string;
  readonly target: NativeFsGuardRuntimeTarget;
}

export interface NativeFsGuardLaunchAuthority {}

export interface ResolvedNativeFsGuardChild {
  readonly input: Writable;
  readonly output: Readable;
  readonly stderr: Readable;
  kill(signal: NodeJS.Signals): boolean;
  waitForExit(): Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>;
}

export interface NativeFsGuardLaunchRequest {
  readonly argv: readonly string[];
  readonly options: Readonly<{
    detached: false;
    env: Readonly<Record<string, string>>;
    shell: false;
    stdio: readonly ["pipe", "pipe", "pipe"];
    windowsHide: true;
  }>;
}

interface AuthorityRecord {
  readonly clientIdentity: object;
  readonly executablePath: string;
  readonly manifestRecord: NativeFsGuardTargetRecord;
  readonly resourcesRoot: string;
}

const authorities = new WeakMap<object, AuthorityRecord>();

export class NativeFsGuardResolver {
  readonly #options: NativeFsGuardResolverOptions;

  constructor(options: NativeFsGuardResolverOptions) {
    this.#options = Object.freeze({ ...options });
  }

  async resolveForClient(clientIdentity: object): Promise<NativeFsGuardLaunchAuthority> {
    try {
      if (!isAbsolute(this.#options.resourcesRoot)) throw failure();
      const root = await realpath(resolve(this.#options.resourcesRoot));
      const manifestPath = resolveContained(root, NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH);
      await assertUnlinkedPath(root, manifestPath);
      const source = await readBoundedRegularFile(manifestPath, MAX_MANIFEST_BYTES);
      const manifest = parseNativeFsGuardManifest(parseWithoutDuplicateKeys(source.toString("utf8"), false));
      if (!targetMatchesHost(
        this.#options.target,
        this.#options.platform,
        this.#options.arch ?? process.arch,
      )) throw failure();
      const records = manifest.targets.filter((record) => record.target === this.#options.target);
      if (records.length !== 1) throw failure();
      const manifestRecord = records[0]!;
      const executablePath = resolveContained(root, manifestRecord.path);
      await verifyExecutable(root, executablePath, manifestRecord, this.#options);
      const authority = Object.freeze(Object.create(null)) as NativeFsGuardLaunchAuthority;
      authorities.set(authority, {
        clientIdentity,
        executablePath,
        manifestRecord,
        resourcesRoot: root,
      });
      return authority;
    } catch {
      throw failure();
    }
  }

  async launchForClient(
    authority: NativeFsGuardLaunchAuthority,
    clientIdentity: object,
    request: NativeFsGuardLaunchRequest,
  ): Promise<ResolvedNativeFsGuardChild> {
    try {
      const record = authorities.get(authority as object);
      if (record === undefined || record.clientIdentity !== clientIdentity) throw failure();
      await verifyExecutable(
        record.resourcesRoot,
        record.executablePath,
        record.manifestRecord,
        this.#options,
      );
      if (this.#options.platform === "win32") throw failure();
      const child = nodeSpawn(
        record.executablePath,
        request.argv,
        request.options as unknown as SpawnOptions,
      ) as ChildProcessWithoutNullStreams;
      return wrapChild(child);
    } catch {
      throw failure();
    }
  }
}

async function readBoundedRegularFile(path: string, maximumBytes: number): Promise<Buffer> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size <= 0n || before.size > BigInt(maximumBytes)) throw failure();
  const handle = await open(path, constants.O_RDONLY | noFollowFlag());
  try {
    const openedBefore = await handle.stat({ bigint: true });
    if (!openedBefore.isFile() || !sameFile(before, openedBefore)) throw failure();
    const bytes = await readExactBytes(handle, Number(openedBefore.size), maximumBytes);
    const openedAfter = await handle.stat({ bigint: true });
    if (
      bytes.byteLength !== Number(openedBefore.size) ||
      bytes.byteLength > maximumBytes ||
      !sameFile(openedBefore, openedAfter)
    ) throw failure();
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function verifyExecutable(
  root: string,
  executablePath: string,
  record: NativeFsGuardTargetRecord,
  options: NativeFsGuardResolverOptions,
): Promise<void> {
  await assertUnlinkedPath(root, executablePath);
  const before = await lstat(executablePath, { bigint: true });
  if (!before.isFile() || before.size !== BigInt(record.byte_size)) throw failure();
  const handle = await open(executablePath, constants.O_RDONLY | noFollowFlag());
  try {
    const openedBefore = await handle.stat({ bigint: true });
    if (!openedBefore.isFile() || !sameFile(before, openedBefore)) throw failure();
    if (options.platform === "win32") {
      if (options.inspectWindowsBinary === undefined) throw failure();
      const inspection = await options.inspectWindowsBinary(handle);
      if (inspection.reparsePoint || !inspection.aclSafe || !inspection.executableType) {
        throw failure();
      }
    } else if (
      (Number(openedBefore.mode) & 0o022) !== 0 ||
      (Number(openedBefore.mode) & 0o111) === 0
    ) {
      throw failure();
    }
    const digest = await hashExactBytes(handle, record.byte_size);
    const openedAfter = await handle.stat({ bigint: true });
    if (
      !sameFile(openedBefore, openedAfter) ||
      digest !== record.sha256
    ) throw failure();
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function readExactBytes(
  handle: FileHandle,
  expectedBytes: number,
  maximumBytes: number,
): Promise<Buffer> {
  if (
    !Number.isSafeInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > maximumBytes
  ) throw failure();
  const bytes = Buffer.allocUnsafe(expectedBytes);
  let offset = 0;
  while (offset < expectedBytes) {
    const result = await handle.read(bytes, offset, expectedBytes - offset, offset);
    if (result.bytesRead <= 0) throw failure();
    offset += result.bytesRead;
  }
  if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, expectedBytes)).bytesRead !== 0) {
    throw failure();
  }
  return bytes;
}

async function hashExactBytes(handle: FileHandle, expectedBytes: number): Promise<string> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0) throw failure();
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, expectedBytes));
  let offset = 0;
  while (offset < expectedBytes) {
    const result = await handle.read(
      chunk,
      0,
      Math.min(chunk.byteLength, expectedBytes - offset),
      offset,
    );
    if (result.bytesRead <= 0) throw failure();
    hash.update(chunk.subarray(0, result.bytesRead));
    offset += result.bytesRead;
  }
  if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, expectedBytes)).bytesRead !== 0) {
    throw failure();
  }
  return hash.digest("hex");
}

async function assertUnlinkedPath(root: string, path: string): Promise<void> {
  const relativePath = relative(root, path);
  let current = root;
  for (const segment of relativePath.split(sep)) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink()) throw failure();
  }
}

function resolveContained(root: string, relativePath: string): string {
  const result = resolve(root, relativePath);
  const fromRoot = relative(root, result);
  if (
    fromRoot === "" || fromRoot === ".." ||
    fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)
  ) throw failure();
  return result;
}

function targetMatchesHost(
  target: NativeFsGuardRuntimeTarget,
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): boolean {
  return target === `${platform}-${arch}`;
}

function sameFile(
  left: Readonly<{ dev: bigint; ino: bigint; mode: bigint; size: bigint }>,
  right: Readonly<{ dev: bigint; ino: bigint; mode: bigint; size: bigint }>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino &&
    left.mode === right.mode && left.size === right.size;
}

function noFollowFlag(): number {
  return "O_NOFOLLOW" in constants ? constants.O_NOFOLLOW : 0;
}

function wrapChild(child: ChildProcessWithoutNullStreams): ResolvedNativeFsGuardChild {
  let spawned = false;
  let settled = false;
  const exit = new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>(
    (resolve, reject) => {
      child.once("spawn", () => { spawned = true; });
      child.on("error", (error) => {
        if (!spawned && !settled) {
          settled = true;
          reject(error);
        }
      });
      child.once("exit", (code, signal) => {
        if (settled) return;
        settled = true;
        resolve(Object.freeze({ code, signal }));
      });
    },
  );
  child.stdin.on("error", () => undefined);
  return Object.freeze({
    input: child.stdin,
    kill: (signal: NodeJS.Signals) => {
      try {
        return child.kill(signal);
      } catch {
        return false;
      }
    },
    output: child.stdout,
    stderr: child.stderr,
    waitForExit: () => exit,
  });
}

function failure(): Error {
  return nativeFsGuardManifestFailure();
}
