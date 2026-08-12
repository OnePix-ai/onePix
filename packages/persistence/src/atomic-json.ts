import { randomUUID } from "node:crypto";
import {
  constants,
  fstatSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import process from "node:process";

import {
  taskIdSchema,
  type OnePixErrorRecord,
  type TaskId,
} from "@onepix/domain";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { withProcessRootLock } from "./task-lock.js";

export const MAX_JSON_BYTES = 1_048_576;
export const STORAGE_FAILURE_MESSAGE = "Storage operation failed";

const SAFE_FILE_NAME = /^[a-z][a-z0-9.-]{0,63}$/u;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface DirectoryIdentityToken {
  readonly dev: number;
  readonly ino: number;
  readonly realPath: string;
}

interface DirectoryIdentity extends DirectoryIdentityToken {
  readonly nlink: number;
}

export interface TaskDirectoryReference {
  readonly identity: DirectoryIdentityToken;
  readonly path: string;
}

export type TasksRootReference = TaskDirectoryReference;

export interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

declare const atomicJsonOwnershipBrand: unique symbol;
export interface AtomicJsonOwnership {
  readonly [atomicJsonOwnershipBrand]: true;
}

interface AtomicJsonOwnershipState {
  readonly directory: DirectoryIdentityToken;
  readonly fileName: string;
  readonly file: FileIdentity;
  readonly recoveryParent: DirectoryIdentityToken;
}

const atomicJsonOwnershipState = new WeakMap<object, AtomicJsonOwnershipState>();

export function atomicJsonOwnershipMatches(
  ownership: AtomicJsonOwnership,
  directory: DirectoryIdentityToken,
  fileName: string,
): boolean {
  const state = atomicJsonOwnershipState.get(ownership);
  return state !== undefined &&
    state.fileName === fileName &&
    state.directory.dev === directory.dev &&
    state.directory.ino === directory.ino &&
    state.directory.realPath === directory.realPath;
}

export interface AtomicJsonDeleteHooks {
  readonly afterRename?: (paths: AtomicJsonDeletePaths) => Promise<void>;
  readonly beforeRename?: (paths: AtomicJsonDeletePaths) => Promise<void>;
  readonly beforeUnlink?: (paths: AtomicJsonDeletePaths) => Promise<void>;
}
export interface AtomicJsonDeletePaths {
  readonly quarantined: string;
  readonly recoveryRoot: string;
  readonly target: string;
}

export type AtomicJsonOwnedWriteOutcome =
  | {
      readonly ownership: AtomicJsonOwnership;
      readonly status: "created";
    }
  | {
      readonly error: StorageFailure;
      readonly ownership?: AtomicJsonOwnership;
      readonly status: "failed";
    };

type AtomicJsonWriteOutcome =
  | {
      readonly ownership?: AtomicJsonOwnership;
      readonly status: "created";
    }
  | {
      readonly error: StorageFailure;
      readonly ownership?: AtomicJsonOwnership;
      readonly status: "failed";
    };

export async function deleteAtomicJsonIfOwned(
  ownership: AtomicJsonOwnership,
  hooks: AtomicJsonDeleteHooks = {},
): Promise<boolean> {
  const state = atomicJsonOwnershipState.get(ownership);
  if (state === undefined) throw new StorageFailure();
  let handle: FileHandle | undefined;
  const directory = state.directory.realPath;
  const target = join(directory, state.fileName);
  try {
    return await withProcessRootLock(
      state.recoveryParent.realPath,
      "owned-delete",
      () => withRecoveryReservation(state, async (reservation) =>
        withDirectoryGuard(directory, async (guard) => {
          await guard.assertStable(true);
          const alreadyQuarantined = await matchingOwnedPath(
            reservation.target,
            state.file,
          );
          const paths = Object.freeze({
            quarantined: reservation.target,
            recoveryRoot: reservation.root,
            target,
          });
          if (!alreadyQuarantined) {
            if (!await matchingOwnedPath(target, state.file)) return false;
            await guard.assertStable(true);
            await reservation.guard.assertStable(true);
            if (await pathExists(reservation.target)) throw new StorageFailure();
            await hooks.beforeRename?.(paths);
            try {
              await rename(target, reservation.target);
            } catch (error) {
              if (errorCode(error) === "ENOENT") return false;
              throw error;
            }
            await hooks.afterRename?.(paths);
          }
          await guard.assertStable(true);
          await reservation.guard.assertStable(true);
          if (!await matchingOwnedPath(reservation.target, state.file)) {
            await restoreMismatchedPath(reservation.target, target);
            return false;
          }
          handle = await open(reservation.target, constants.O_RDONLY | noFollowFlag());
          await assertOpenRegularFile(reservation.target, handle, state.file);
          await hooks.beforeUnlink?.(paths);
          await guard.assertStable(true);
          await reservation.guard.assertStable(true);
          if (!await matchingOwnedPath(reservation.target, state.file)) {
            await handle.close();
            handle = undefined;
            await restoreMismatchedPath(reservation.target, target);
            return false;
          }
          await assertOpenRegularFile(reservation.target, handle, state.file);
          await unlink(reservation.target);
          const unlinked = await handle.stat();
          if (unlinked.dev !== state.file.dev || unlinked.ino !== state.file.ino) {
            throw new StorageFailure();
          }
          await handle.close();
          handle = undefined;
          await reservation.guard.sync(true);
          await guard.sync(true);
          return true;
        }, state.directory)
      ),
    );
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

interface TargetState extends FileIdentity {
  readonly nlink: number;
}

export class StorageFailure extends Error {
  readonly code = "STORAGE_FAILED" as const;
  readonly retryable = false;

  constructor() {
    super(STORAGE_FAILURE_MESSAGE);
    this.name = "StorageFailure";
  }
}

export class DirectoryGuard {
  readonly #handle: FileHandle;
  readonly #identity: DirectoryIdentity;
  readonly #path: string;
  #closed = false;

  private constructor(path: string, handle: FileHandle, identity: DirectoryIdentity) {
    this.#handle = handle;
    this.#identity = identity;
    this.#path = path;
  }

  static async tryOpen(
    path: string,
    expected?: DirectoryIdentityToken,
  ): Promise<DirectoryGuard | undefined> {
    let before: DirectoryIdentity;
    try {
      before = await directoryPathIdentity(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return undefined;
      }
      throw asStorageFailure(error);
    }

    let handle: FileHandle | undefined;
    try {
      handle = await open(path, directoryOpenFlags());
      const opened = await handle.stat();
      const after = await directoryPathIdentity(path);
      if (
        !opened.isDirectory() ||
        (expected !== undefined &&
          (!sameDirectoryObject(expected, before) ||
            !sameDirectoryObject(expected, opened) ||
            !sameDirectoryObject(expected, after))) ||
        !sameDirectoryObject(before, opened) ||
        !sameDirectoryObject(before, after)
      ) {
        throw new StorageFailure();
      }
      return new DirectoryGuard(path, handle, before);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      throw asStorageFailure(error);
    }
  }

  identityToken(): DirectoryIdentityToken {
    return {
      dev: this.#identity.dev,
      ino: this.#identity.ino,
      realPath: this.#identity.realPath,
    };
  }

  async assertStable(allowEntryChurn = false): Promise<void> {
    try {
      await this.#assertStable(allowEntryChurn);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async sync(allowEntryChurn = false): Promise<void> {
    try {
      await this.#assertStable(allowEntryChurn);
      try {
        await this.#handle.sync();
      } catch (error) {
        if (!isUnsupportedDirectoryHandleSync(error)) {
          throw error;
        }
      }
      await this.#assertStable(allowEntryChurn);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    try {
      await this.#handle.close();
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async #assertStable(allowEntryChurn: boolean): Promise<void> {
    if (this.#closed) {
      throw new StorageFailure();
    }
    const opened = await this.#handle.stat();
    const current = await directoryPathIdentity(this.#path);
    if (
      !opened.isDirectory() ||
      !sameDirectoryObject(this.#identity, opened) ||
      !sameDirectoryObject(this.#identity, current) ||
      (!allowEntryChurn && opened.nlink !== current.nlink)
    ) {
      throw new StorageFailure();
    }
  }
}

export function storageFailureRecord(): OnePixErrorRecord {
  return {
    code: "STORAGE_FAILED",
    message: STORAGE_FAILURE_MESSAGE,
    retryable: false,
  };
}

export function asStorageFailure(error: unknown): StorageFailure {
  return error instanceof StorageFailure ? error : new StorageFailure();
}

export function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") {
    return undefined;
  }
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

export function noFollowFlag(): number {
  if (process.platform === "win32") {
    return 0;
  }
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

export async function readFileHandleBounded(
  handle: FileHandle,
  maxBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new StorageFailure();
  }

  const initial = await handle.stat();
  if (
    !Number.isSafeInteger(initial.size) ||
    initial.size < 0 ||
    initial.size > maxBytes
  ) {
    throw new StorageFailure();
  }

  const value = Buffer.allocUnsafe(initial.size);
  let position = 0;
  while (position < initial.size) {
    const { bytesRead } = await handle.read(
      value,
      position,
      initial.size - position,
      position,
    );
    if (bytesRead === 0) {
      break;
    }
    position += bytesRead;
  }

  const probe = Buffer.allocUnsafe(1);
  const { bytesRead: probeBytes } = await handle.read(probe, 0, 1, initial.size);
  const final = await handle.stat();
  if (
    probeBytes !== 0 ||
    !Number.isSafeInteger(final.size) ||
    final.size !== position
  ) {
    throw new StorageFailure();
  }
  return value.subarray(0, position);
}

export function validateTasksRoot(tasksRoot: string): string {
  const validatedRoot = assertTasksRootPath(tasksRoot);

  let candidate = validatedRoot;
  const missingSuffix: string[] = [];
  while (true) {
    try {
      const existing = realpathSync.native(candidate);
      if (!lstatSync(existing).isDirectory()) {
        throw new StorageFailure();
      }
      return resolve(existing, ...missingSuffix);
    } catch (error) {
      if (error instanceof StorageFailure || errorCode(error) !== "ENOENT") {
        throw new StorageFailure();
      }
      try {
        lstatSync(candidate);
        throw new StorageFailure();
      } catch (lookupError) {
        if (
          lookupError instanceof StorageFailure ||
          errorCode(lookupError) !== "ENOENT"
        ) {
          throw new StorageFailure();
        }
      }
      const parent = dirname(candidate);
      if (parent === candidate) {
        throw new StorageFailure();
      }
      missingSuffix.unshift(basename(candidate));
      candidate = parent;
    }
  }
}

function assertTasksRootPath(tasksRoot: string): string {
  if (
    typeof tasksRoot !== "string" ||
    tasksRoot.includes("\u0000") ||
    !isAbsolute(tasksRoot) ||
    normalize(tasksRoot) !== tasksRoot ||
    resolve(tasksRoot) !== tasksRoot
  ) {
    throw new StorageFailure();
  }
  return tasksRoot;
}

export function validateTaskId(taskId: TaskId): TaskId {
  const parsed = taskIdSchema.safeParse(taskId);
  if (!parsed.success) {
    throw new StorageFailure();
  }
  return parsed.data;
}

export async function ensureTaskDirectory(
  tasksRoot: string,
  taskId: TaskId,
  expectedRoot?: TasksRootReference,
): Promise<TaskDirectoryReference> {
  const validatedRoot = assertTasksRootPath(tasksRoot);
  const validatedTaskId = validateTaskId(taskId);
  let rootGuard: DirectoryGuard | undefined;
  let taskGuard: DirectoryGuard | undefined;
  try {
    if (expectedRoot !== undefined && expectedRoot.path !== validatedRoot) {
      throw new StorageFailure();
    }
    rootGuard = expectedRoot === undefined
      ? await ensureDirectoryEntry(validatedRoot)
      : await requireDirectoryGuard(validatedRoot, expectedRoot.identity);
    const taskDirectory = containedTaskDirectory(validatedRoot, validatedTaskId);
    const initialTaskGuard = await DirectoryGuard.tryOpen(taskDirectory);
    taskGuard = await ensureChildDirectory(
      rootGuard,
      taskDirectory,
      initialTaskGuard,
    );
    const reference = {
      identity: taskGuard.identityToken(),
      path: taskDirectory,
    };
    await closeDirectoryGuards(taskGuard, rootGuard);
    taskGuard = undefined;
    rootGuard = undefined;
    return reference;
  } catch (error) {
    await closeDirectoryGuards(taskGuard, rootGuard).catch(() => undefined);
    throw asStorageFailure(error);
  }
}

export async function ensureTasksRoot(
  tasksRoot: string,
): Promise<TasksRootReference> {
  const validatedRoot = assertTasksRootPath(tasksRoot);
  let guard: DirectoryGuard | undefined;
  try {
    guard = await ensureDirectoryEntry(validatedRoot);
    const reference = {
      identity: guard.identityToken(),
      path: validatedRoot,
    };
    await guard.close();
    guard = undefined;
    return reference;
  } catch (error) {
    await guard?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

export async function getExistingTasksRoot(
  tasksRoot: string,
): Promise<TasksRootReference | undefined> {
  const validatedRoot = assertTasksRootPath(tasksRoot);
  let guard: DirectoryGuard | undefined;
  try {
    guard = await DirectoryGuard.tryOpen(validatedRoot);
    if (guard === undefined) {
      return undefined;
    }
    await guard.assertStable();
    const reference = { identity: guard.identityToken(), path: validatedRoot };
    await guard.close();
    guard = undefined;
    return reference;
  } catch (error) {
    await guard?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

export async function getExistingTaskDirectory(
  tasksRoot: string,
  taskId: TaskId,
  expectedRoot?: TasksRootReference,
): Promise<TaskDirectoryReference | undefined> {
  const validatedRoot = assertTasksRootPath(tasksRoot);
  const validatedTaskId = validateTaskId(taskId);
  let rootGuard: DirectoryGuard | undefined;
  let taskGuard: DirectoryGuard | undefined;
  try {
    if (expectedRoot !== undefined && expectedRoot.path !== validatedRoot) {
      throw new StorageFailure();
    }
    rootGuard = await DirectoryGuard.tryOpen(validatedRoot, expectedRoot?.identity);
    if (rootGuard === undefined) {
      if (expectedRoot !== undefined) {
        throw new StorageFailure();
      }
      return undefined;
    }
    const taskDirectory = containedTaskDirectory(validatedRoot, validatedTaskId);
    taskGuard = await DirectoryGuard.tryOpen(taskDirectory);
    if (taskGuard === undefined) {
      await rootGuard.assertStable();
      await rootGuard.close();
      rootGuard = undefined;
      return undefined;
    }
    assertDirectoryContainment(rootGuard, taskGuard);
    await rootGuard.assertStable();
    await taskGuard.assertStable();
    const reference = {
      identity: taskGuard.identityToken(),
      path: taskDirectory,
    };
    await closeDirectoryGuards(taskGuard, rootGuard);
    taskGuard = undefined;
    rootGuard = undefined;
    return reference;
  } catch (error) {
    await closeDirectoryGuards(taskGuard, rootGuard).catch(() => undefined);
    throw asStorageFailure(error);
  }
}

export async function readAtomicJson<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<T | undefined> {
  return readAtomicJsonFile(directory, fileName, parse, expectedDirectory, false);
}

export async function readAtomicRootIndexJson<T>(
  directory: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<T | undefined> {
  return readAtomicJsonFile(directory, ".index.json", parse, expectedDirectory, true);
}

async function readAtomicJsonFile<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory: DirectoryIdentityToken | undefined,
  allowRootIndex: boolean,
): Promise<T | undefined> {
  assertFileName(fileName, allowRootIndex);
  const target = join(directory, fileName);
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(directory, async (guard) => {
      let before: TargetState;
      try {
        before = await ownedRegularPath(target);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          throw error;
        }
        await guard.assertStable();
        return undefined;
      }
      await guard.assertStable();
      handle = await open(target, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      await assertOpenRegularFile(target, handle, before);
      const opened = await handle.stat();
      if (opened.size > MAX_JSON_BYTES) {
        throw new StorageFailure();
      }
      await guard.assertStable();
      const bytes = await readFileHandleBounded(handle, MAX_JSON_BYTES);
      await guard.assertStable();
      await assertOpenRegularFile(target, handle, before);
      const decoded = UTF8_DECODER.decode(bytes);
      const parsed = parse(parseWithoutDuplicateKeys(decoded, false));
      await handle.close();
      handle = undefined;
      return parsed;
    }, expectedDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

export async function writeAtomicJson(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<void> {
  return writeAtomicJsonFile(directory, fileName, value, expectedDirectory, false);
}

export async function writeAtomicCanonicalJson(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<void> {
  const outcome = await writeAtomicJsonFileOwned(
    directory,
    fileName,
    value,
    expectedDirectory,
    false,
    canonicalJson,
    false,
  );
  if (outcome.status === "failed") throw outcome.error;
}

export async function writeAtomicCanonicalJsonOwned(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory?: DirectoryIdentityToken,
  recoveryParent?: DirectoryIdentityToken,
): Promise<AtomicJsonOwnedWriteOutcome> {
  const outcome = await writeAtomicJsonFileOwned(
    directory,
    fileName,
    value,
    expectedDirectory,
    false,
    canonicalJson,
    true,
    recoveryParent,
  );
  if (outcome.status === "created" && outcome.ownership === undefined) {
    return Object.freeze({ error: new StorageFailure(), status: "failed" });
  }
  return outcome as AtomicJsonOwnedWriteOutcome;
}

export async function writeAtomicRootIndexJson(
  directory: string,
  value: unknown,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<void> {
  return writeAtomicJsonFile(directory, ".index.json", value, expectedDirectory, true);
}

async function writeAtomicJsonFile(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory: DirectoryIdentityToken | undefined,
  allowRootIndex: boolean,
  serialize: (value: unknown) => string | undefined = (input) =>
    JSON.stringify(input, undefined, 2),
): Promise<void> {
  const outcome = await writeAtomicJsonFileOwned(
    directory,
    fileName,
    value,
    expectedDirectory,
    allowRootIndex,
    serialize,
    false,
  );
  if (outcome.status === "failed") throw outcome.error;
}

async function writeAtomicJsonFileOwned(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory: DirectoryIdentityToken | undefined,
  allowRootIndex: boolean,
  serialize: (value: unknown) => string | undefined,
  reserveOwnership: boolean,
  recoveryParent?: DirectoryIdentityToken,
): Promise<AtomicJsonWriteOutcome> {
  assertFileName(fileName, allowRootIndex);
  const target = join(directory, fileName);
  const temporary = join(directory, `.${fileName}.${randomUUID()}.tmp`);
  let handle: FileHandle | undefined;
  let temporaryCreated = false;
  let temporaryIdentity: FileIdentity | undefined;
  let ownership: AtomicJsonOwnership | undefined;
  try {
    await withDirectoryGuard(directory, async (guard) => {
      const targetBefore = await regularTargetOrMissing(target);
      if (reserveOwnership && targetBefore !== undefined) {
        throw new StorageFailure();
      }
      const serialized = serialize(value);
      if (serialized === undefined) {
        throw new StorageFailure();
      }
      const encoded = Buffer.from(`${serialized}\n`, "utf8");
      if (encoded.byteLength > MAX_JSON_BYTES) {
        throw new StorageFailure();
      }
      await guard.assertStable();
      handle = await open(
        temporary,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          noFollowFlag(),
        0o600,
      );
      temporaryCreated = true;
      let opened;
      try {
        opened = fstatSync(handle.fd);
      } catch (error) {
        try {
          const retried = fstatSync(handle.fd);
          temporaryIdentity = { dev: retried.dev, ino: retried.ino };
        } catch {}
        throw error;
      }
      temporaryIdentity = { dev: opened.dev, ino: opened.ino };
      await guard.assertStable();
      await assertOpenRegularFile(temporary, handle);
      await handle.writeFile(encoded);
      await guard.assertStable();
      await assertOpenRegularFile(temporary, handle, temporaryIdentity);
      await handle.sync();
      await assertOpenRegularFile(temporary, handle, temporaryIdentity);
      await handle.close();
      handle = undefined;
      await guard.assertStable();
      await assertTargetState(target, targetBefore);
      await ownedRegularPath(temporary, temporaryIdentity);
      await rename(temporary, target);
      if (reserveOwnership) {
        ownership = createAtomicJsonOwnership({
          directory: guard.identityToken(),
          file: Object.freeze({ ...temporaryIdentity }),
          fileName,
          recoveryParent: recoveryParent ?? expectedDirectory ?? guard.identityToken(),
        });
      }
      await guard.assertStable();
      await ownedRegularPath(target, temporaryIdentity);
      await guard.sync();
      await guard.assertStable();
    }, expectedDirectory);
    if (reserveOwnership && ownership === undefined) throw new StorageFailure();
    return Object.freeze({
      ...(ownership === undefined ? {} : { ownership }),
      status: "created" as const,
    });
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (temporaryCreated) {
      await cleanupOwnedTemp(temporary, temporaryIdentity);
    }
    return Object.freeze({
      error: asStorageFailure(error),
      ...(ownership === undefined ? {} : { ownership }),
      status: "failed",
    });
  }
}

const MAX_RECOVERY_ENTRIES = 32;
const MAX_QUARANTINE_NAME_ATTEMPTS = 16;
const RECOVERY_ROOT_NAME = ".onepix-owned-delete";
const RECOVERY_ENTRY_PATTERN = /^entry-[a-f0-9-]{36}$/u;

interface RecoveryReservation {
  readonly directory: string;
  readonly guard: DirectoryGuard;
  readonly root: string;
  readonly rootGuard: DirectoryGuard;
  readonly target: string;
}

function createAtomicJsonOwnership(state: AtomicJsonOwnershipState): AtomicJsonOwnership {
  const ownership = Object.freeze({}) as AtomicJsonOwnership;
  atomicJsonOwnershipState.set(ownership, Object.freeze(state));
  return ownership;
}

async function withRecoveryReservation<T>(
  state: AtomicJsonOwnershipState,
  operation: (reservation: RecoveryReservation) => Promise<T>,
): Promise<T> {
  const parent = state.recoveryParent.realPath;
  const root = join(parent, RECOVERY_ROOT_NAME);
  let parentGuard: DirectoryGuard | undefined;
  let rootGuard: DirectoryGuard | undefined;
  let entryGuard: DirectoryGuard | undefined;
  let entry: string | undefined;
  try {
    parentGuard = await requireDirectoryGuard(parent, state.recoveryParent);
    await parentGuard.assertStable(true);
    try {
      await mkdir(root, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    rootGuard = await requireDirectoryGuard(root);
    assertDirectoryContainment(parentGuard, rootGuard);
    const rootMetadata = await lstat(root);
    if ((rootMetadata.mode & 0o777) !== 0o700) throw new StorageFailure();
    await rootGuard.assertStable();
    const entries = await readdir(root, { withFileTypes: true });
    if (
      entries.length >= MAX_RECOVERY_ENTRIES ||
      entries.some(({ name }) => !RECOVERY_ENTRY_PATTERN.test(name))
    ) {
      throw new StorageFailure();
    }
    for (const existing of entries) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) {
        throw new StorageFailure();
      }
      const existingEntry = join(root, existing.name);
      const existingTarget = join(existingEntry, state.fileName);
      if (!await matchingOwnedPath(existingTarget, state.file)) continue;
      entry = existingEntry;
      entryGuard = await requireDirectoryGuard(entry);
      assertDirectoryContainment(rootGuard, entryGuard);
      return await operation({
        directory: entry,
        guard: entryGuard,
        root,
        rootGuard,
        target: existingTarget,
      });
    }
    for (let attempt = 0; attempt < MAX_QUARANTINE_NAME_ATTEMPTS; attempt += 1) {
      entry = join(root, `entry-${randomUUID()}`);
      try {
        await mkdir(entry, { mode: 0o700 });
        break;
      } catch (error) {
        entry = undefined;
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    if (entry === undefined) throw new StorageFailure();
    entryGuard = await requireDirectoryGuard(entry);
    assertDirectoryContainment(rootGuard, entryGuard);
    await rootGuard.sync(true);
    const result = await operation({
      directory: entry,
      guard: entryGuard,
      root,
      rootGuard,
      target: join(entry, state.fileName),
    });
    return result;
  } finally {
    await closeDirectoryGuards(entryGuard, rootGuard, parentGuard).catch(() => undefined);
    if (entry !== undefined) await rmdir(entry).catch(() => undefined);
    await rmdir(root).catch(() => undefined);
  }
}

async function restoreMismatchedPath(source: string, target: string): Promise<void> {
  try {
    await link(source, target);
  } catch (error) {
    if (errorCode(error) === "EEXIST") return;
    throw error;
  }
  try {
    await unlink(source);
  } catch {
    // Both hard links preserve the exact mismatched bytes for recovery.
  }
}

async function matchingOwnedPath(path: string, expected: FileIdentity): Promise<boolean> {
  try {
    const metadata = await lstat(path);
    return metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      metadata.nlink === 1 &&
      metadata.dev === expected.dev &&
      metadata.ino === expected.ino;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

function canonicalJson(value: unknown): string {
  return canonicalJsonValue(value, new WeakSet<object>());
}

function canonicalJsonValue(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new StorageFailure();
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    throw new StorageFailure();
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const descriptors = Object.getOwnPropertyDescriptors(value);
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new StorageFailure();
      }
      const items: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = descriptors[String(index)];
        if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
          throw new StorageFailure();
        }
        items.push(canonicalJsonValue(descriptor.value, ancestors));
      }
      if (Object.keys(descriptors).length !== value.length + 1) {
        throw new StorageFailure();
      }
      return `[${items.join(",")}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new StorageFailure();
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new StorageFailure();
    }
    const keys = Object.keys(descriptors).sort();
    const fields: string[] = [];
    for (const key of keys) {
      const descriptor = descriptors[key]!;
      if (!("value" in descriptor) || !descriptor.enumerable) {
        throw new StorageFailure();
      }
      fields.push(`${JSON.stringify(key)}:${canonicalJsonValue(descriptor.value, ancestors)}`);
    }
    return `{${fields.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

export async function withDirectoryGuard<T>(
  path: string,
  operation: (guard: DirectoryGuard) => Promise<T>,
  expected?: DirectoryIdentityToken,
): Promise<T> {
  const guard = await requireDirectoryGuard(path, expected);
  let operationError: unknown;
  let result: T | undefined;
  try {
    result = await operation(guard);
  } catch (error) {
    operationError = error;
  }
  try {
    await guard.close();
  } catch (error) {
    throw asStorageFailure(error);
  }
  if (operationError !== undefined) {
    throw operationError;
  }
  return result as T;
}

async function ensureDirectoryEntry(path: string): Promise<DirectoryGuard> {
  let childGuard = await DirectoryGuard.tryOpen(path);
  const parentPath = dirname(path);
  if (parentPath === path) {
    if (childGuard === undefined) {
      throw new StorageFailure();
    }
    return childGuard;
  }

  let parentGuard: DirectoryGuard | undefined;
  try {
    parentGuard = await DirectoryGuard.tryOpen(parentPath);
    parentGuard ??= await ensureDirectoryEntry(parentPath);
    childGuard = await ensureChildDirectory(
      parentGuard,
      path,
      childGuard,
    );
    await parentGuard.close();
    parentGuard = undefined;
    return childGuard;
  } catch (error) {
    await closeDirectoryGuards(childGuard, parentGuard).catch(() => undefined);
    throw error;
  }
}

async function ensureChildDirectory(
  parentGuard: DirectoryGuard,
  path: string,
  initialGuard: DirectoryGuard | undefined,
): Promise<DirectoryGuard> {
  let childGuard = initialGuard;
  try {
    await parentGuard.assertStable(true);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    await parentGuard.assertStable(true);
    childGuard ??= await DirectoryGuard.tryOpen(path);
    if (childGuard === undefined) {
      throw new StorageFailure();
    }
    assertDirectoryContainment(parentGuard, childGuard);
    await parentGuard.assertStable(true);
    await childGuard.assertStable();
    await parentGuard.sync(true);
    await parentGuard.assertStable(true);
    await childGuard.assertStable();
    return childGuard;
  } catch (error) {
    await childGuard?.close().catch(() => undefined);
    throw error;
  }
}

async function requireDirectoryGuard(
  path: string,
  expected?: DirectoryIdentityToken,
): Promise<DirectoryGuard> {
  const guard = await DirectoryGuard.tryOpen(path, expected);
  if (guard === undefined) {
    throw new StorageFailure();
  }
  return guard;
}

function assertDirectoryContainment(
  parentGuard: DirectoryGuard,
  childGuard: DirectoryGuard,
): void {
  const parent = parentGuard.identityToken();
  const child = childGuard.identityToken();
  const descendant = relative(parent.realPath, child.realPath);
  if (
    descendant.length === 0 ||
    isAbsolute(descendant) ||
    descendant === ".." ||
    descendant.startsWith(`..${sep}`) ||
    descendant.includes(sep)
  ) {
    throw new StorageFailure();
  }
}

async function closeDirectoryGuards(
  ...guards: Array<DirectoryGuard | undefined>
): Promise<void> {
  let closeFailed = false;
  for (const guard of guards) {
    if (guard === undefined) {
      continue;
    }
    try {
      await guard.close();
    } catch {
      closeFailed = true;
    }
  }
  if (closeFailed) {
    throw new StorageFailure();
  }
}

function assertFileName(fileName: string, allowRootIndex = false): void {
  if (!(allowRootIndex && fileName === ".index.json") && !SAFE_FILE_NAME.test(fileName)) {
    throw new StorageFailure();
  }
}

function containedTaskDirectory(tasksRoot: string, taskId: TaskId): string {
  const taskDirectory = join(tasksRoot, taskId);
  const child = relative(tasksRoot, taskDirectory);
  if (child !== taskId || isAbsolute(child) || child.startsWith("..")) {
    throw new StorageFailure();
  }
  return taskDirectory;
}

async function assertOpenRegularFile(
  path: string,
  handle: FileHandle,
  expected?: FileIdentity,
): Promise<void> {
  const opened = await handle.stat();
  const current = await ownedRegularPath(path);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    opened.dev !== current.dev ||
    opened.ino !== current.ino ||
    (expected !== undefined &&
      (opened.dev !== expected.dev ||
        opened.ino !== expected.ino ||
        current.dev !== expected.dev ||
        current.ino !== expected.ino))
  ) {
    throw new StorageFailure();
  }
}

async function assertTargetState(path: string, expected: TargetState | undefined): Promise<void> {
  if (expected === undefined) {
    try {
      await lstat(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return;
      }
      throw error;
    }
    throw new StorageFailure();
  }
  await ownedRegularPath(path, expected);
}

async function cleanupOwnedTemp(path: string, expected: FileIdentity | undefined): Promise<void> {
  if (expected === undefined) {
    return;
  }
  try {
    const metadata = await lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.dev !== expected.dev ||
      metadata.ino !== expected.ino
    ) {
      return;
    }
    await unlink(path);
  } catch {}
}

function directoryOpenFlags(): number {
  const directoryFlag =
    process.platform === "win32" || typeof constants.O_DIRECTORY !== "number"
      ? 0
      : constants.O_DIRECTORY;
  return constants.O_RDONLY | directoryFlag | noFollowFlag();
}

async function directoryPathIdentity(path: string): Promise<DirectoryIdentity> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new StorageFailure();
  }
  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch {
    throw new StorageFailure();
  }
  return {
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: metadata.nlink,
    realPath,
  };
}

function isUnsupportedDirectoryHandleSync(error: unknown): boolean {
  const code = errorCode(error);
  if (process.platform === "win32") {
    return code === "EBADF" || code === "EINVAL" || code === "ENOTSUP" || code === "EPERM";
  }
  return code === "EINVAL" || code === "ENOTSUP" || code === "EOPNOTSUPP";
}

async function ownedRegularPath(
  path: string,
  expected?: FileIdentity,
): Promise<TargetState> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    (expected !== undefined &&
      (metadata.dev !== expected.dev || metadata.ino !== expected.ino))
  ) {
    throw new StorageFailure();
  }
  return { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink };
}

async function regularTargetOrMissing(path: string): Promise<TargetState | undefined> {
  try {
    return await ownedRegularPath(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function sameDirectoryObject(
  expected: DirectoryIdentityToken,
  actual: { readonly dev: number; readonly ino: number; readonly nlink: number; readonly realPath?: string },
): boolean {
  return (
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    (actual.realPath === undefined || expected.realPath === actual.realPath)
  );
}
