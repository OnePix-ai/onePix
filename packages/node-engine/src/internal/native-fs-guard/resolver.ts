import {
  spawn as nodeSpawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

export type NativeFsGuardExecutionMode = "development" | "packaged";

export interface WindowsNativeFsGuardFileInspection {
  readonly aclSafe: boolean;
  readonly executableType: boolean;
  readonly reparsePoint: boolean;
}

export interface NativeFsGuardResolverOptions {
  readonly arch?: NodeJS.Architecture;
  readonly executionMode?: NativeFsGuardExecutionMode;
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
  waitForClose(): Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>;
}

export interface NativeFsGuardLaunchRequest {
  readonly argv: readonly string[];
  readonly originalHandle?: FileHandle;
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
      const layout = await resolveRuntimeLayout(this.#options);
      const { root } = layout;
      const manifestPath = resolveContained(root, layout.manifestRelativePath);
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
      const packagedExecutablePath = expectedPackagedExecutablePath(this.#options.target);
      if (
        layout.executionMode === "development" &&
        manifestRecord.path !== packagedExecutablePath
      ) throw failure();
      const executablePath = resolveContained(
        root,
        layout.executionMode === "packaged"
          ? manifestRecord.path
          : basename(packagedExecutablePath),
      );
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
      const windows = this.#options.platform === "win32";
      const argv = windows
        ? windowsControlArguments(request.argv)
        : request.argv;
      const inherited = request.originalHandle;
      if (inherited !== undefined) {
        const metadata = await inherited.stat();
        if ((!metadata.isDirectory() && !metadata.isFile()) || inherited.fd < 0) throw failure();
      }
      const stdio = windows ? ["overlapped", "overlapped", "pipe"] : ["pipe", "pipe", "pipe"];
      // Reserved descriptor 3 is never chosen by renderer/model input. The caller
      // retains the FileHandle until this original child's waitForClose settles.
      if (inherited !== undefined) stdio.push(inherited.fd as never);
      const options = Object.freeze({ ...request.options, stdio: Object.freeze(stdio) });
      const child = nodeSpawn(
        record.executablePath,
        argv,
        options as unknown as SpawnOptions,
      ) as ChildProcessWithoutNullStreams;
      return wrapChild(child);
    } catch {
      throw failure();
    }
  }
}

interface NativeFsGuardRuntimeLayout {
  readonly executionMode: NativeFsGuardExecutionMode;
  readonly manifestRelativePath: string;
  readonly root: string;
}

async function resolveRuntimeLayout(
  options: NativeFsGuardResolverOptions,
): Promise<NativeFsGuardRuntimeLayout> {
  const resourcesRoot = await realpath(resolve(options.resourcesRoot));
  const executionMode = options.executionMode ?? "packaged";
  if (executionMode === "packaged") {
    return Object.freeze({
      executionMode,
      manifestRelativePath: NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH,
      root: resourcesRoot,
    });
  }
  if (executionMode !== "development") {
    throw failure();
  }
  const nativeGuardRoot = dirname(resourcesRoot);
  const cacheRoot = dirname(nativeGuardRoot);
  if (
    basename(resourcesRoot) !== options.target ||
    basename(nativeGuardRoot) !== "native-fs-guard" ||
    basename(cacheRoot) !== ".cache" ||
    join(cacheRoot, "native-fs-guard", options.target) !== resourcesRoot
  ) throw failure();
  return Object.freeze({
    executionMode,
    manifestRelativePath: "manifest.json",
    root: resourcesRoot,
  });
}

function expectedPackagedExecutablePath(target: NativeFsGuardRuntimeTarget): string {
  return `native/onepix-fs-guard/onepix-fs-guard${
    target === "win32-x64" ? ".exe" : ""
  }`;
}

function windowsControlArguments(argv: readonly string[]): readonly string[] {
  if (
    argv.includes("--control-input-handle") ||
    argv.includes("--control-output-handle") ||
    argv.includes("stdio-input") ||
    argv.includes("stdio-output")
  ) throw failure();
  return Object.freeze([
    ...argv,
    "--control-input-handle",
    "stdio-input",
    "--control-output-handle",
    "stdio-output",
  ]);
}

async function readBoundedRegularFile(path: string, maximumBytes: number): Promise<Buffer> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n ||
      before.size <= 0n || before.size > BigInt(maximumBytes)) throw failure();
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
  await verifyExecutableBytes(root, executablePath, record, options);
  if (options.platform !== "win32") return;
  const inspection = options.inspectWindowsBinary === undefined
    ? await runWindowsNativeFsGuardSelfVerification(executablePath)
    : await inspectWindowsTestHandle(executablePath, options.inspectWindowsBinary);
  if (inspection.reparsePoint || !inspection.aclSafe || !inspection.executableType) {
    throw failure();
  }
  await verifyExecutableBytes(root, executablePath, record, options);
}

async function verifyExecutableBytes(
  root: string,
  executablePath: string,
  record: NativeFsGuardTargetRecord,
  options: NativeFsGuardResolverOptions,
): Promise<void> {
  await assertUnlinkedPath(root, executablePath);
  const before = await lstat(executablePath, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n ||
      before.size !== BigInt(record.byte_size)) throw failure();
  const handle = await open(executablePath, constants.O_RDONLY | noFollowFlag());
  try {
    const openedBefore = await handle.stat({ bigint: true });
    if (!openedBefore.isFile() || !sameFile(before, openedBefore)) throw failure();
    if (options.platform !== "win32" && (
      (Number(openedBefore.mode) & 0o022) !== 0 ||
      (Number(openedBefore.mode) & 0o111) === 0
    )) {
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

async function inspectWindowsTestHandle(
  executablePath: string,
  inspect: NonNullable<NativeFsGuardResolverOptions["inspectWindowsBinary"]>,
): Promise<WindowsNativeFsGuardFileInspection> {
  const handle = await open(executablePath, constants.O_RDONLY | noFollowFlag());
  try {
    return await inspect(handle);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function runWindowsNativeFsGuardSelfVerification(
  executablePath: string,
  timeoutMs = 2_000,
): Promise<WindowsNativeFsGuardFileInspection> {
  if (!isAbsolute(executablePath) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      timeoutMs > 2_000) throw failure();
  const result = await new Promise<Readonly<{
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: Buffer;
    stdout: Buffer;
  }>>((resolveRun, reject) => {
    const child = nodeSpawn(executablePath, ["verify-self"], {
      detached: false,
      env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    let spawned = false;
    let unsafeLifecycle = false;
    let overflow = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const requestTermination = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ownership remains with this verifier until the child actually exits.
      }
    };
    const collect = (chunks: Buffer[]) => (chunk: Buffer | string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 4 * 1_024) {
        overflow = true;
        unsafeLifecycle = true;
        requestTermination();
      } else chunks.push(Buffer.from(chunk));
    };
    child.stdout?.on("data", collect(stdout));
    child.stderr?.on("data", collect(stderr));
    child.once("spawn", () => { spawned = true; });
    child.on("error", () => {
      if (settled) return;
      if (!spawned) {
        settled = true;
        if (timeout !== undefined) clearTimeout(timeout);
        reject(failure());
        return;
      }
      unsafeLifecycle = true;
      requestTermination();
    });
    timeout = setTimeout(() => {
      unsafeLifecycle = true;
      requestTermination();
    }, timeoutMs);
    timeout.unref();
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      if (overflow || unsafeLifecycle) {
        reject(failure());
        return;
      }
      resolveRun(Object.freeze({
        code,
        signal,
        stderr: Buffer.concat(stderr),
        stdout: Buffer.concat(stdout),
      }));
    });
  });
  if (result.code !== 0 || result.signal !== null || result.stderr.byteLength !== 0 ||
      result.stdout.byteLength === 0 || result.stdout.byteLength > 4 * 1_024) {
    throw failure();
  }
  const source = result.stdout.toString("utf8");
  let value;
  try {
    value = parseWithoutDuplicateKeys(source.trimEnd(), false);
  } catch {
    throw failure();
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw failure();
  const inspection = value as Record<string, unknown>;
  if (
    source !== `${JSON.stringify(inspection)}\n` ||
    Object.keys(inspection).sort().join("\n") !== [
      "acl_safe",
      "executable_type",
      "reparse_point",
      "schema_version",
    ].join("\n") ||
    inspection.schema_version !== 1 || inspection.acl_safe !== true ||
    inspection.executable_type !== true || inspection.reparse_point !== false
  ) throw failure();
  return Object.freeze({ aclSafe: true, executableType: true, reparsePoint: false });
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
  left: Readonly<{ dev: bigint; ino: bigint; mode: bigint; nlink: bigint; size: bigint }>,
  right: Readonly<{ dev: bigint; ino: bigint; mode: bigint; nlink: bigint; size: bigint }>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino &&
    left.mode === right.mode && left.nlink === 1n && right.nlink === 1n &&
    left.size === right.size;
}

function noFollowFlag(): number {
  return "O_NOFOLLOW" in constants ? constants.O_NOFOLLOW : 0;
}

function wrapChild(child: ChildProcessWithoutNullStreams): ResolvedNativeFsGuardChild {
  const close = new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>(
    resolve => child.once("close", (code, signal) => resolve(Object.freeze({ code, signal }))),
  );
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
  // A failed start can precede protocol initialization. Keep the rejection
  // available to exit observers while cleanup joins the separate close.
  void exit.catch(() => undefined);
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
    waitForClose: () => close,
  });
}

function failure(): Error {
  return nativeFsGuardManifestFailure();
}
