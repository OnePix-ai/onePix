import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";

import {
  agentRunSnapshotCodec,
  type AgentRunStorePort,
  type AgentRunV1,
} from "@onepix/agent-execution";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

export const AGENT_RUN_MAX_BYTES = 16 * 1_024 * 1_024;

const runIdPattern = /^run_[a-f0-9]{32}$/u;
const operationTails = new Map<string, Promise<void>>();

interface SecureDirectories {
  readonly root: Stats;
  readonly runs: Stats;
}

interface StoredRun {
  readonly canonical: string;
  readonly identity: Stats;
  readonly run: AgentRunV1;
}

export class FileAgentRunStore implements AgentRunStorePort {
  readonly #agentRoot: string;
  readonly #runsRoot: string;

  constructor(agentRoot: string) {
    if (
      typeof agentRoot !== "string" ||
      !isAbsolute(agentRoot) ||
      normalize(agentRoot) !== agentRoot ||
      resolve(agentRoot) !== agentRoot
    ) throw storageUnavailable();
    this.#agentRoot = agentRoot;
    this.#runsRoot = join(agentRoot, "runs");
  }

  readonly get = async (runId: string): Promise<AgentRunV1 | undefined> => {
    return enqueueRoot(this.#agentRoot, async () => {
      try {
        assertRunId(runId);
        const directories = await this.#secureDirectories();
        const stored = await this.#readStored(runId, directories);
        return stored?.run;
      } catch {
        throw storageUnavailable();
      }
    });
  };

  readonly put = async (rawRun: AgentRunV1): Promise<void> => {
    let run: AgentRunV1;
    let canonical: string;
    try {
      run = agentRunSnapshotCodec.parse(rawRun);
      canonical = agentRunSnapshotCodec.serialize(run);
      if (Buffer.byteLength(canonical, "utf8") > AGENT_RUN_MAX_BYTES) throw storageUnavailable();
    } catch {
      throw storageUnavailable();
    }
    return enqueueRoot(this.#agentRoot, async () => {
      try {
        await this.#write(run, canonical);
      } catch {
        throw storageUnavailable();
      }
    });
  };

  async #write(run: AgentRunV1, canonical: string): Promise<void> {
    const directories = await this.#secureDirectories();
    const current = await this.#readStored(run.request.run_id, directories);
    if (current !== undefined) {
      if (run.revision < current.run.revision) throw storageUnavailable();
      if (run.revision === current.run.revision) {
        if (canonical !== current.canonical) throw storageUnavailable();
        return;
      }
    }

    const target = this.#pathFor(run.request.run_id);
    const temporary = join(
      this.#runsRoot,
      `.${run.request.run_id}.tmp-${randomBytes(16).toString("hex")}`,
    );
    let temporaryIdentity: Stats | undefined;
    let renamed = false;
    try {
      const handle = await open(
        temporary,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          noFollowFlag(),
        0o600,
      );
      try {
        const opened = await handle.stat();
        temporaryIdentity = opened;
        const pathOpened = await lstat(temporary);
        assertPrivateFile(opened);
        assertPrivateFile(pathOpened);
        assertSameIdentity(opened, pathOpened);
        await handle.chmod(0o600);
        await this.#revalidateDirectories(directories);
        const secured = await handle.stat();
        const pathSecured = await lstat(temporary);
        assertPrivateFile(secured);
        assertPrivateFile(pathSecured);
        assertMode(secured, 0o600);
        assertMode(pathSecured, 0o600);
        assertSameIdentity(opened, secured);
        assertSameIdentity(secured, pathSecured);
        await writeComplete(handle, Buffer.from(canonical, "utf8"));
        await handle.sync();
        const written = await handle.stat();
        const pathWritten = await lstat(temporary);
        assertPrivateFile(written);
        assertPrivateFile(pathWritten);
        assertMode(written, 0o600);
        assertMode(pathWritten, 0o600);
        assertSameIdentity(secured, written);
        assertSameIdentity(written, pathWritten);
        if (written.size !== Buffer.byteLength(canonical, "utf8")) throw storageUnavailable();
      } finally {
        await handle.close();
      }

      if (temporaryIdentity === undefined) throw storageUnavailable();
      const tempBeforeRename = await lstat(temporary);
      assertPrivateFile(tempBeforeRename);
      assertMode(tempBeforeRename, 0o600);
      assertSameIdentity(temporaryIdentity, tempBeforeRename);
      await this.#revalidateTargetBeforeRename(target, current?.identity);
      await this.#revalidateDirectories(directories);
      await rename(temporary, target);
      renamed = true;
      await this.#assertInstalledTarget(target, temporaryIdentity);
      await this.#revalidateDirectories(directories);
      await syncDirectory(this.#runsRoot, directories.runs);
      await this.#assertInstalledTarget(target, temporaryIdentity);
      await this.#revalidateDirectories(directories);
    } finally {
      if (!renamed && temporaryIdentity !== undefined) {
        await unlinkOwnedTemporary(temporary, temporaryIdentity);
      }
    }
  }

  async #secureDirectories(): Promise<SecureDirectories> {
    await assertSafeExistingAncestor(this.#agentRoot);
    await mkdir(this.#agentRoot, { mode: 0o700, recursive: true });
    const root = await secureDirectory(this.#agentRoot);
    try {
      await mkdir(this.#runsRoot, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    const runs = await secureDirectory(this.#runsRoot);
    await revalidateDirectory(this.#agentRoot, root);
    return { root, runs };
  }

  async #revalidateDirectories(expected: SecureDirectories): Promise<void> {
    await revalidateDirectory(this.#agentRoot, expected.root);
    await revalidateDirectory(this.#runsRoot, expected.runs);
  }

  async #readStored(runId: string, directories: SecureDirectories): Promise<StoredRun | undefined> {
    const target = this.#pathFor(runId);
    const before = await optionalLstat(target);
    if (before === undefined) {
      await this.#revalidateDirectories(directories);
      return undefined;
    }
    assertReadableFile(before);
    const handle = await open(target, constants.O_RDONLY | noFollowFlag());
    try {
      const opened = await handle.stat();
      const pathOpened = await lstat(target);
      assertReadableFile(opened);
      assertReadableFile(pathOpened);
      assertSameIdentity(before, opened);
      assertSameIdentity(opened, pathOpened);
      await handle.chmod(0o600);
      const secured = await handle.stat();
      const pathSecured = await lstat(target);
      assertReadableFile(secured);
      assertReadableFile(pathSecured);
      assertMode(secured, 0o600);
      assertMode(pathSecured, 0o600);
      assertSameIdentity(opened, secured);
      assertSameIdentity(secured, pathSecured);
      await this.#revalidateDirectories(directories);
      const bytes = await handle.readFile();
      if (bytes.byteLength > AGENT_RUN_MAX_BYTES) throw storageUnavailable();
      const read = await handle.stat();
      const pathRead = await lstat(target);
      assertReadableFile(read);
      assertReadableFile(pathRead);
      assertMode(read, 0o600);
      assertMode(pathRead, 0o600);
      assertSameIdentity(secured, read);
      assertSameIdentity(read, pathRead);
      if (read.size !== bytes.byteLength) throw storageUnavailable();
      await this.#revalidateDirectories(directories);
      const parsed = parseWithoutDuplicateKeys(bytes.toString("utf8"), false);
      const run = agentRunSnapshotCodec.parse(parsed);
      if (run.request.run_id !== runId) throw storageUnavailable();
      return {
        canonical: agentRunSnapshotCodec.serialize(run),
        identity: pathRead,
        run,
      };
    } finally {
      await handle.close();
    }
  }

  async #revalidateTargetBeforeRename(target: string, expected: Stats | undefined): Promise<void> {
    const current = await optionalLstat(target);
    if (expected === undefined) {
      if (current !== undefined) throw storageUnavailable();
      return;
    }
    if (current === undefined) throw storageUnavailable();
    assertPrivateFile(current);
    assertSameIdentity(expected, current);
  }

  async #assertInstalledTarget(target: string, expected: Stats): Promise<void> {
    const current = await lstat(target);
    assertPrivateFile(current);
    assertMode(current, 0o600);
    assertSameIdentity(expected, current);
    if (await realpath(target) !== target) throw storageUnavailable();
  }

  #pathFor(runId: string): string {
    assertRunId(runId);
    const target = join(this.#runsRoot, `${runId}.v1.json`);
    if (dirname(target) !== this.#runsRoot) throw storageUnavailable();
    return target;
  }
}

function enqueueRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const previous = operationTails.get(root) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(operation);
  const tail = pending.then(() => undefined, () => undefined);
  operationTails.set(root, tail);
  void tail.finally(() => {
    if (operationTails.get(root) === tail) operationTails.delete(root);
  });
  return pending;
}

async function writeComplete(handle: FileHandle, bytes: Buffer): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset, offset);
    if (bytesWritten <= 0) throw storageUnavailable();
    offset += bytesWritten;
  }
}

async function assertSafeExistingAncestor(path: string): Promise<void> {
  let current = path;
  while (true) {
    const metadata = await optionalLstat(current);
    if (metadata !== undefined) {
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw storageUnavailable();
      if (await realpath(current) !== current) throw storageUnavailable();
      return;
    }
    const parent = dirname(current);
    if (parent === current) throw storageUnavailable();
    current = parent;
  }
}

async function secureDirectory(path: string): Promise<Stats> {
  const before = await lstat(path);
  if (before.isSymbolicLink() || !before.isDirectory()) throw storageUnavailable();
  if (await realpath(path) !== path) throw storageUnavailable();
  await chmod(path, 0o700);
  const secured = await lstat(path);
  if (secured.isSymbolicLink() || !secured.isDirectory()) throw storageUnavailable();
  assertSameIdentity(before, secured);
  assertMode(secured, 0o700);
  if (await realpath(path) !== path) throw storageUnavailable();
  return secured;
}

async function revalidateDirectory(path: string, expected: Stats): Promise<void> {
  const current = await lstat(path);
  if (current.isSymbolicLink() || !current.isDirectory()) throw storageUnavailable();
  assertSameIdentity(expected, current);
  assertMode(current, 0o700);
  if (await realpath(path) !== path) throw storageUnavailable();
}

async function syncDirectory(path: string, expected: Stats): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | noFollowFlag() | directoryFlag());
  try {
    const opened = await handle.stat();
    if (!opened.isDirectory()) throw storageUnavailable();
    assertSameIdentity(expected, opened);
    try {
      await handle.sync();
    } catch (error) {
      if (!isUnsupportedDirectorySync(error)) throw error;
    }
  } finally {
    await handle.close();
  }
}

async function unlinkOwnedTemporary(path: string, expected: Stats): Promise<void> {
  const current = await optionalLstat(path);
  if (current === undefined) return;
  assertPrivateFile(current);
  assertSameIdentity(expected, current);
  await unlink(path);
}

function assertReadableFile(metadata: Stats): void {
  assertPrivateFile(metadata);
  if (metadata.size > AGENT_RUN_MAX_BYTES) throw storageUnavailable();
}

function assertPrivateFile(metadata: Stats): void {
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.nlink !== 1) {
    throw storageUnavailable();
  }
}

function assertSameIdentity(expected: Stats, actual: Stats): void {
  if (expected.dev !== actual.dev || expected.ino !== actual.ino) throw storageUnavailable();
}

function assertMode(metadata: Stats, expected: number): void {
  if ((metadata.mode & 0o777) !== expected) throw storageUnavailable();
}

async function optionalLstat(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

function assertRunId(runId: string): void {
  if (typeof runId !== "string" || !runIdPattern.test(runId)) throw storageUnavailable();
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function directoryFlag(): number {
  return process.platform === "win32" || typeof constants.O_DIRECTORY !== "number"
    ? 0
    : constants.O_DIRECTORY;
}

function isUnsupportedDirectorySync(error: unknown): boolean {
  const code = errorCode(error);
  if (process.platform === "win32") {
    return code === "EBADF" || code === "EINVAL" || code === "ENOTSUP" || code === "EPERM";
  }
  return code === "EINVAL" || code === "ENOTSUP" || code === "EOPNOTSUPP";
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
}

function storageUnavailable(): Error {
  return new Error("Agent run storage unavailable");
}
