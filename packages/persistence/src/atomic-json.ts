import { createHash, randomUUID } from "node:crypto";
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

export const MAX_JSON_BYTES = 1_048_576;
export const STORAGE_FAILURE_MESSAGE = "Storage operation failed";

declare const originalJsonBrand: unique symbol;
/** Internal opaque observation; neither serialized state nor request authority. */
export interface OriginalJsonObservation { readonly [originalJsonBrand]: true }
interface OriginalJsonState {
  readonly directory: DirectoryIdentityToken;
  readonly fileName: string;
  readonly file: FileIdentity;
  readonly bytes: Buffer;
}
const originalJsonStates = new WeakMap<OriginalJsonObservation, OriginalJsonState>();

export async function readObservedAtomicJson<T>(directory: string, fileName: string, parse: (value: unknown) => T, expectedDirectory: DirectoryIdentityToken): Promise<{value: T; observation: OriginalJsonObservation} | undefined> {
  let observation: OriginalJsonObservation | undefined;
  const value = await readAtomicJsonFile(directory, fileName, parse, expectedDirectory, false, false, MAX_JSON_BYTES, state => {
    observation = Object.freeze({}) as OriginalJsonObservation;
    originalJsonStates.set(observation, state);
  });
  return value === undefined || observation === undefined ? undefined : {value, observation};
}

/** Pure bounded read; the digest binds exact original bytes without link recovery or writes. */
export async function readAtomicJsonWithDigest<T>(directory:string,fileName:string,parse:(value:unknown)=>T,expected:DirectoryIdentityToken):Promise<{value:T;sha256:string}|undefined>{
 let sha256:string|undefined;
 const value=await readAtomicJsonFile(directory,fileName,parse,expected,false,false,MAX_JSON_BYTES,state=>{sha256=createHash("sha256").update(state.bytes).digest("hex");});
 return value===undefined||sha256===undefined?undefined:{value,sha256};
}

/** Pure bounded read of original bytes; never repairs links or quarantines a record. */
export async function readOnlyAtomicJsonBytes<T>(
  directory: string, fileName: string, parse: (value: unknown) => T, expected: DirectoryIdentityToken,
  namePolicy?: "quarantined-agent-record",
): Promise<{value: T; bytes: Uint8Array} | undefined> {
  let bytes: Uint8Array | undefined;
  const value = await readAtomicJsonFile(directory, fileName, parse, expected, namePolicy ?? false, false, MAX_JSON_BYTES, state => {
    bytes = new Uint8Array(state.bytes);
  });
  return value === undefined || bytes === undefined ? undefined : { value, bytes };
}

/** Recheck the bounded original at the existing atomic writer's commit admission. */
export async function replaceObservedAtomicJson(observation: OriginalJsonObservation, value: unknown, admit: () => Promise<void>, assertActive: () => void): Promise<void> {
  const original = originalJsonStates.get(observation);
  if (!original) throw new StorageFailure();
  await writeAtomicJson(original.directory.realPath, original.fileName, value, original.directory, async () => {
    await admit();
    let matches = false;
    await readAtomicJsonFile(original.directory.realPath, original.fileName, value => value, original.directory, false, false, MAX_JSON_BYTES, current => {
      matches = current.file.dev === original.file.dev && current.file.ino === original.file.ino && current.bytes.equals(original.bytes);
    });
    if (!matches) throw new StorageFailure();
    // Admission may itself await an OS ownership check. Recheck interruption
    // synchronously in that owner after the last awaited byte read too.
    await admit();
    let finalMatches = false;
    await readAtomicJsonFile(original.directory.realPath, original.fileName, value => value, original.directory, false, false, MAX_JSON_BYTES, current => {
      finalMatches = current.file.dev === original.file.dev && current.file.ino === original.file.ino && current.bytes.equals(original.bytes);
    });
    if (!finalMatches) throw new StorageFailure();
  }, assertActive);
  originalJsonStates.delete(observation);
}

const MAX_CREATE_ONLY_JSON_BYTES = 8 * MAX_JSON_BYTES;
const SAFE_FILE_NAME = /^[a-z][a-z0-9.-]{0,63}$/u;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const CREATE_ONLY_TEMP_SLOTS = 32;

function validateCreateOnlyJsonByteLimit(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_CREATE_ONLY_JSON_BYTES
  ) throw new StorageFailure();
  return value;
}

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
  recovery: RecoveryReservationState | undefined;
  status: "available" | "consumed" | "in_flight";
  terminalResult: boolean | undefined;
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
  readonly beforeSlotReserve?: (paths: AtomicJsonDeleteRootPaths) => Promise<void>;
  readonly beforeUnlink?: (paths: AtomicJsonDeletePaths) => Promise<void>;
}
export interface AtomicJsonDeleteRootPaths {
  readonly recoveryRoot: string;
  readonly target: string;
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

export interface AtomicJsonCreateOnlyHooks {
  readonly beforeLink?: () => Promise<void>;
  readonly assertBeforeLink?: () => void;
  readonly afterLink?: (paths: AtomicJsonCreateOnlyPaths) => Promise<void>;
  readonly afterLinkBeforeSync?: (paths: AtomicJsonCreateOnlyPaths) => Promise<void>;
}

export interface AtomicJsonCreateOnlyPaths {
  readonly target: string;
  readonly temporary: string;
}

export type AtomicJsonCreateOnlyOutcome = Readonly<{
  status: "created" | "exists";
}>;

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
  if (state === undefined || state.status !== "available") {
    throw new StorageFailure();
  }
  state.status = "in_flight";
  const directory = state.directory.realPath;
  const target = join(directory, state.fileName);
  const hadRecovery = state.recovery !== undefined;
  try {
    const result = await withRecoveryReservation(state, hooks, async (reservation) =>
      withDirectoryGuard(directory, async (guard) => {
        let handle: FileHandle | undefined;
        const paths = Object.freeze({
          quarantined: reservation.target,
          recoveryRoot: reservation.root,
          target,
        });
        const completeWithoutDeletion = async (): Promise<false> => {
          if (await pathExists(reservation.target)) throw new StorageFailure();
          reservation.state.terminalResult = false;
          state.terminalResult = false;
          await reservation.privateGuard?.sync(true);
          await reservation.guard?.sync(true);
          await guard.sync(true);
          return false;
        };
        try {
          await assertRecoveryReservationStable(reservation);
          if (await pathExists(reservation.target)) {
            if (!await matchingOwnedPath(reservation.target, state.file)) {
              await restoreMismatchedPath(reservation.target, target);
              return completeWithoutDeletion();
            }
          } else {
            if (!await matchingOwnedPath(target, state.file)) {
              return completeWithoutDeletion();
            }
            await guard.assertStable(true);
            await assertRecoveryReservationStable(reservation);
            await hooks.beforeRename?.(paths);
            try {
              await rename(target, reservation.target);
            } catch (error) {
              if (errorCode(error) === "ENOENT") {
                return completeWithoutDeletion();
              }
              throw error;
            }
            await hooks.afterRename?.(paths);
          }
          await guard.assertStable(true);
          await assertRecoveryReservationStable(reservation);
          if (!await matchingOwnedPath(reservation.target, state.file)) {
            await restoreMismatchedPath(reservation.target, target);
            return completeWithoutDeletion();
          }
          handle = await open(reservation.target, constants.O_RDONLY | noFollowFlag());
          await assertOpenRegularFile(reservation.target, handle, state.file);
          await hooks.beforeUnlink?.(paths);

          // Trust boundary: the random private directory is nested inside a slot
          // atomically reserved by this attempt. Other onePix instances skip the
          // occupied fixed slot and never enter it. No callback or other app code
          // runs after these root/slot/private/file checks and before unlink. A
          // hostile same-UID process can still race POSIX pathname unlink; Node has
          // no portable unlinkat-by-handle primitive, so that actor is outside the
          // application-instance threat boundary.
          await guard.assertStable(true);
          await assertRecoveryReservationStable(reservation);
          if (!await matchingOwnedPath(reservation.target, state.file)) {
            await handle.close();
            handle = undefined;
            await restoreMismatchedPath(reservation.target, target);
            return completeWithoutDeletion();
          }
          await assertOpenRegularFile(reservation.target, handle, state.file);
          await unlink(reservation.target);
          reservation.state.terminalResult = true;
          state.terminalResult = true;
          const unlinked = await handle.stat();
          if (unlinked.dev !== state.file.dev || unlinked.ino !== state.file.ino) {
            throw new StorageFailure();
          }
          await handle.close();
          handle = undefined;
          await reservation.privateGuard?.sync(true);
          await reservation.guard?.sync(true);
          await guard.sync(true);
          return true;
        } finally {
          await handle?.close().catch(() => undefined);
        }
      }, state.directory)
    );
    state.status = "consumed";
    return result;
  } catch (error) {
    const failure = asStorageFailure(error);
    const exactRetryRemains = state.terminalResult === undefined && (
      state.recovery !== undefined || hadRecovery
    );
    if (error instanceof AtomicJsonRetryableDeleteFailure || exactRetryRemains) {
      state.status = "available";
      throw error instanceof AtomicJsonRetryableDeleteFailure
        ? error
        : new AtomicJsonRetryableDeleteFailure();
    }
    state.status = "consumed";
    throw failure;
  }
}

interface TargetState extends FileIdentity {
  readonly mode: number;
  readonly nlink: number;
}

export class StorageFailure extends Error {
  readonly code = "STORAGE_FAILED" as const;
  readonly retryable = false;

  constructor(cause?: unknown) {
    super(STORAGE_FAILURE_MESSAGE, cause === undefined ? undefined : { cause });
    this.name = "StorageFailure";
  }
}

export class AtomicJsonRetryableDeleteFailure extends StorageFailure {
  constructor() {
    super();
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

  /** Trusted persistence/native handoff only. The guard owns this handle until native close. */
  nativeOriginalHandle(): FileHandle {
    if (this.#closed) throw new StorageFailure();
    return this.#handle;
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
  return error instanceof StorageFailure ? error : new StorageFailure(error);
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
  return readAtomicJsonFile(directory, fileName, parse, expectedDirectory, false, false);
}

export async function readPrivateAtomicJson<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<T | undefined> {
  return readAtomicJsonFile(directory, fileName, parse, expectedDirectory, false, true);
}

/**
 * Reads a create-only JSON authority and recovers the sole private hard link
 * left when its writer exited after publishing the target but before removing
 * the temporary name. A temporary file is never adopted when the target is
 * absent. Sibling publications may change directory entries while the directory
 * object and the requested target remain pinned and verified.
 */
export async function readCreateOnlyAtomicJson<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
  maximumBytes = MAX_JSON_BYTES,
): Promise<T | undefined> {
  return readCreateOnlyAtomicJsonFile(directory, fileName, parse, expectedDirectory, maximumBytes);
}

/** Pure bounded authority read: a stranded publication link is unavailable, never repaired. */
export async function readOnlyCreateOnlyAtomicJson<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
  maximumBytes = MAX_JSON_BYTES,
): Promise<T | undefined> {
  const byteLimit = validateCreateOnlyJsonByteLimit(maximumBytes);
  return readAtomicJsonFile(directory, fileName, parse, expectedDirectory, false, false, byteLimit, undefined, true);
}

/** Return the exact bytes from this guarded read, preserving create-only link recovery. */
export async function readCreateOnlyAtomicJsonBytes<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
  maximumBytes = MAX_JSON_BYTES,
): Promise<{ value: T; bytes: Uint8Array } | undefined> {
  let bytes: Uint8Array | undefined;
  const value = await readCreateOnlyAtomicJsonFile(directory, fileName, parse, expectedDirectory, maximumBytes, state => {
    bytes = new Uint8Array(state.bytes);
  });
  return value === undefined || bytes === undefined ? undefined : { value, bytes };
}

async function readCreateOnlyAtomicJsonFile<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory: DirectoryIdentityToken | undefined,
  maximumBytes: number,
  observe?: (state: OriginalJsonState) => void,
): Promise<T | undefined> {
  assertFileName(fileName);
  try {
    const byteLimit = validateCreateOnlyJsonByteLimit(maximumBytes);
    await withDirectoryGuard(directory, async (guard) => {
      await recoverCreateOnlyLink(directory, fileName, guard);
    }, expectedDirectory);
    return await readAtomicJsonFile(
      directory,
      fileName,
      parse,
      expectedDirectory,
      false,
      false,
      byteLimit,
      observe,
      true,
    );
  } catch (error) {
    throw asStorageFailure(error);
  }
}

export async function readAtomicRootIndexJson<T>(
  directory: string,
  parse: (value: unknown) => T,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<T | undefined> {
  return readAtomicJsonFile(directory, ".index.json", parse, expectedDirectory, true, false);
}

async function readAtomicJsonFile<T>(
  directory: string,
  fileName: string,
  parse: (value: unknown) => T,
  expectedDirectory: DirectoryIdentityToken | undefined,
  namePolicy: boolean | "quarantined-agent-record",
  requirePrivateMode: boolean,
  maximumBytes = MAX_JSON_BYTES,
  observe?: (state: OriginalJsonState) => void,
  allowEntryChurn = false,
): Promise<T | undefined> {
  if (namePolicy === "quarantined-agent-record") {
    // Native quarantine appends its process id and monotonic counter to the exact record name.
    if (!/^r[a-f0-9]{58}\.json\.[0-9]{1,10}\.[0-9]{1,20}\.bad$/u.test(fileName)) throw new StorageFailure();
  } else {
    assertFileName(fileName, namePolicy);
  }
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
        await guard.assertStable(allowEntryChurn);
        return undefined;
      }
      if (requirePrivateMode && (before.mode & 0o777) !== 0o600) throw new StorageFailure();
      await guard.assertStable(allowEntryChurn);
      handle = await open(target, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable(allowEntryChurn);
      await assertOpenRegularFile(target, handle, before);
      const opened = await handle.stat();
      if (requirePrivateMode && (opened.mode & 0o777) !== 0o600) throw new StorageFailure();
      if (opened.size > maximumBytes) {
        throw new StorageFailure();
      }
      await guard.assertStable(allowEntryChurn);
      const bytes = await readFileHandleBounded(handle, maximumBytes);
      await guard.assertStable(allowEntryChurn);
      await assertOpenRegularFile(target, handle, before);
      if (requirePrivateMode && ((await handle.stat()).mode & 0o777) !== 0o600) throw new StorageFailure();
      const decoded = UTF8_DECODER.decode(bytes);
      const parsed = parse(parseWithoutDuplicateKeys(decoded, false));
      observe?.({ directory: guard.identityToken(), fileName, file: {dev: before.dev, ino: before.ino}, bytes: Buffer.from(bytes) });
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
  admit?: () => Promise<void>,
  assertCommit?: () => void,
): Promise<void> {
  return writeAtomicJsonFile(directory, fileName, value, expectedDirectory, false, undefined, admit, assertCommit);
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

/**
 * Publishes canonical JSON at a fixed name exactly once. The hard-link step is
 * the portable create-if-absent linearization point; unlike rename it cannot
 * replace an authority concurrently created by another onePix process.
 */
export async function writeAtomicCanonicalJsonIfAbsent(
  directory: string,
  fileName: string,
  value: unknown,
  expectedDirectory?: DirectoryIdentityToken,
  hooks: AtomicJsonCreateOnlyHooks = {},
  maximumBytes = MAX_JSON_BYTES,
): Promise<AtomicJsonCreateOnlyOutcome> {
  assertFileName(fileName);
  const byteLimit = validateCreateOnlyJsonByteLimit(maximumBytes);
  const target = join(directory, fileName);
  let temporary: string | undefined;
  let handle: FileHandle | undefined;
  let temporaryCreated = false;
  let temporaryIdentity: FileIdentity | undefined;
  try {
    return await withDirectoryGuard(directory, async (guard) => {
      if (await recoverCreateOnlyLink(directory, fileName, guard)) {
        return Object.freeze({ status: "exists" as const });
      }
      const serialized = canonicalJson(value);
      const encoded = Buffer.from(`${serialized}\n`, "utf8");
      if (encoded.byteLength > byteLimit) throw new StorageFailure();

      await guard.assertStable(true);
      for (let slot = 0; slot < CREATE_ONLY_TEMP_SLOTS; slot += 1) {
        const candidate = join(
          directory,
          `.${fileName}.create-${slot.toString().padStart(2, "0")}.tmp`,
        );
        try {
          handle = await open(
            candidate,
            constants.O_CREAT |
              constants.O_EXCL |
              constants.O_WRONLY |
              noFollowFlag(),
            0o600,
          );
          temporary = candidate;
          break;
        } catch (error) {
          if (errorCode(error) !== "EEXIST") throw error;
        }
      }
      if (handle === undefined || temporary === undefined) throw new StorageFailure();
      temporaryCreated = true;
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) throw new StorageFailure();
      temporaryIdentity = { dev: opened.dev, ino: opened.ino };
      await guard.assertStable(true);
      await assertOpenRegularFile(temporary, handle, temporaryIdentity);
      await handle.writeFile(encoded);
      await guard.assertStable(true);
      await assertOpenRegularFile(temporary, handle, temporaryIdentity);
      await handle.sync();
      await assertOpenRegularFile(temporary, handle, temporaryIdentity);
      await handle.close();
      handle = undefined;
      await guard.assertStable(true);

      await hooks.beforeLink?.();
      await guard.assertStable(true);
      hooks.assertBeforeLink?.();
      let linked = false;
      try {
        await link(temporary, target);
        linked = true;
      } catch (error) {
        if (await exactHardLinkPair(target, temporary, temporaryIdentity)) {
          linked = true;
        } else if (errorCode(error) === "EEXIST") {
          await cleanupOwnedTemp(temporary, temporaryIdentity);
          temporaryCreated = false;
          if (!await recoverCreateOnlyLink(directory, fileName, guard)) {
            throw new StorageFailure();
          }
          await guard.sync(true);
          return Object.freeze({ status: "exists" as const });
        } else {
          throw error;
        }
      }
      if (
        !linked ||
        (!await exactHardLinkPair(target, temporary, temporaryIdentity) &&
          !await exactSingleLink(target, temporaryIdentity))
      ) {
        throw new StorageFailure();
      }

      // The target now names complete, fsynced bytes. Tests may stop before or
      // after the directory sync; both leave the exact target as authority and
      // the private hard link as bounded, recoverable cleanup state.
      const paths = Object.freeze({ target, temporary });
      await hooks.afterLinkBeforeSync?.(paths);
      await guard.sync(true);
      await hooks.afterLink?.(paths);
      try {
        await unlink(temporary);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      temporaryCreated = false;
      await ownedRegularPath(target, temporaryIdentity);
      await guard.sync(true);
      return Object.freeze({ status: "created" as const });
    }, expectedDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (temporaryCreated && temporary !== undefined) {
      await cleanupOwnedTemp(temporary, temporaryIdentity);
    }
    throw asStorageFailure(error);
  }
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
  admit?: () => Promise<void>,
  assertCommit?: () => void,
): Promise<void> {
  const outcome = await writeAtomicJsonFileOwned(
    directory,
    fileName,
    value,
    expectedDirectory,
    allowRootIndex,
    serialize,
    false,
    undefined,
    admit,
    assertCommit,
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
  admit?: () => Promise<void>,
  assertCommit?: () => void,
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
      await admit?.();
      await guard.assertStable();
      await assertTargetState(target, targetBefore);
      await ownedRegularPath(temporary, temporaryIdentity);
      assertCommit?.();
      await rename(temporary, target);
      if (reserveOwnership) {
        ownership = createAtomicJsonOwnership({
          directory: guard.identityToken(),
          file: Object.freeze({ ...temporaryIdentity }),
          fileName,
          recoveryParent: recoveryParent ?? expectedDirectory ?? guard.identityToken(),
          recovery: undefined,
          status: "available",
          terminalResult: undefined,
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
    if (temporaryCreated && admit === undefined) {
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
const RECOVERY_ROOT_NAME = ".onepix-owned-delete";
const RECOVERY_SLOT_PATTERN = /^slot-(?:0[0-9]|1[0-9]|2[0-9]|3[01])$/u;
const RECOVERY_PRIVATE_PATTERN = /^private-[a-f0-9-]{36}$/u;

interface RecoveryReservationState {
  privateDirectory: DirectoryIdentityToken | undefined;
  privateRemoved?: true;
  readonly privatePath: string;
  readonly root: DirectoryIdentityToken;
  slotCreated: boolean;
  slot: DirectoryIdentityToken | undefined;
  readonly slotPath: string;
  slotRemoved?: true;
  terminalResult?: boolean;
}

interface RecoveryReservation {
  readonly directory: string;
  readonly guard: DirectoryGuard | undefined;
  readonly privateGuard: DirectoryGuard | undefined;
  readonly root: string;
  readonly rootGuard: DirectoryGuard;
  readonly state: RecoveryReservationState;
  readonly target: string;
}

function createAtomicJsonOwnership(state: AtomicJsonOwnershipState): AtomicJsonOwnership {
  const ownership = Object.freeze({}) as AtomicJsonOwnership;
  atomicJsonOwnershipState.set(ownership, state);
  return ownership;
}

async function withRecoveryReservation<T>(
  state: AtomicJsonOwnershipState,
  hooks: AtomicJsonDeleteHooks,
  operation: (reservation: RecoveryReservation) => Promise<T>,
): Promise<T> {
  const parent = state.recoveryParent.realPath;
  const root = join(parent, RECOVERY_ROOT_NAME);
  let parentGuard: DirectoryGuard | undefined;
  let rootGuard: DirectoryGuard | undefined;
  let slotGuard: DirectoryGuard | undefined;
  let privateGuard: DirectoryGuard | undefined;
  let result: T | undefined;
  let operationError: unknown;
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
    await rootGuard.assertStable(true);
    await validateRecoveryChildren(root);
    let reservation = state.recovery === undefined
      ? undefined
      : await reopenRecoveryReservation(root, rootGuard, state);
    if (reservation === undefined) {
      if (state.recovery !== undefined) throw new StorageFailure();
      await hooks.beforeSlotReserve?.(Object.freeze({ recoveryRoot: root, target: join(
        state.directory.realPath,
        state.fileName,
      ) }));
      reservation = await reserveRecoverySlot(root, rootGuard, state);
      state.recovery = reservation.state;
    }
    slotGuard = reservation.guard;
    privateGuard = reservation.privateGuard;
    if (reservation.state.terminalResult === undefined) {
      try {
        result = await operation(reservation);
      } catch (error) {
        operationError = error;
      }
    } else {
      result = reservation.state.terminalResult as T;
    }
    await closeDirectoryGuards(privateGuard, slotGuard, rootGuard, parentGuard);
    privateGuard = undefined;
    slotGuard = undefined;
    rootGuard = undefined;
    parentGuard = undefined;
    if (operationError !== undefined && reservation.state.terminalResult === undefined) {
      throw new AtomicJsonRetryableDeleteFailure();
    }
    try {
      await removeRecoveryReservation(reservation);
      state.recovery = undefined;
      if (operationError !== undefined) throw operationError;
      return result as T;
    } catch (error) {
      throw asStorageFailure(error);
    }
  } finally {
    try {
      await closeDirectoryGuards(privateGuard, slotGuard, rootGuard, parentGuard);
    } catch {
      if (state.terminalResult !== undefined) throw new StorageFailure();
      throw new AtomicJsonRetryableDeleteFailure();
    }
  }
}

async function validateRecoveryChildren(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  if (
    entries.length > MAX_RECOVERY_ENTRIES ||
    entries.some(({ name }) => !RECOVERY_SLOT_PATTERN.test(name))
  ) {
    throw new StorageFailure();
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new StorageFailure();
    const path = join(root, entry.name);
    const metadata = await lstat(path);
    if ((metadata.mode & 0o777) !== 0o700) throw new StorageFailure();
  }
}

async function reserveRecoverySlot(
  root: string,
  rootGuard: DirectoryGuard,
  ownership: AtomicJsonOwnershipState,
): Promise<RecoveryReservation> {
  for (let index = 0; index < MAX_RECOVERY_ENTRIES; index += 1) {
    const slot = join(root, recoverySlotName(index));
    const privateDirectory = join(slot, `private-${randomUUID()}`);
    try {
      await mkdir(slot, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) === "EEXIST") continue;
      throw error;
    }
    const state: RecoveryReservationState = {
      privateDirectory: undefined,
      privatePath: privateDirectory,
      root: rootGuard.identityToken(),
      slotCreated: true,
      slot: undefined,
      slotPath: slot,
    };

    // Attach the exact atomically-reserved slot before any open/stat/sync can
    // fail. A retry must reclaim this slot instead of consuming another.
    ownership.recovery = state;
    let slotGuard: DirectoryGuard | undefined;
    let privateGuard: DirectoryGuard | undefined;
    try {
      slotGuard = await openReservedSlot(rootGuard, state);
      privateGuard = await openOrCreatePrivateReservation(slotGuard, state);
      await privateGuard.assertStable();
      await slotGuard.sync(true);
      await rootGuard.sync(true);
      return {
        directory: privateDirectory,
        guard: slotGuard,
        privateGuard,
        root,
        rootGuard,
        state,
        target: join(privateDirectory, ownership.fileName),
      };
    } catch (error) {
      await closeDirectoryGuards(privateGuard, slotGuard).catch(() => undefined);
      throw error;
    }
  }
  throw new StorageFailure();
}

async function reopenRecoveryReservation(
  root: string,
  rootGuard: DirectoryGuard,
  ownership: AtomicJsonOwnershipState,
): Promise<RecoveryReservation | undefined> {
  const state = ownership.recovery;
  if (state === undefined) return undefined;
  const currentRoot = rootGuard.identityToken();
  if (
    currentRoot.dev !== state.root.dev ||
    currentRoot.ino !== state.root.ino ||
    currentRoot.realPath !== state.root.realPath
  ) throw new StorageFailure();
  const slotName = basename(state.slotPath);
  const privateName = basename(state.privatePath);
  if (
    dirname(state.slotPath) !== root ||
    dirname(state.privatePath) !== state.slotPath ||
    !RECOVERY_SLOT_PATTERN.test(slotName) ||
    !RECOVERY_PRIVATE_PATTERN.test(privateName)
  ) {
    throw new StorageFailure();
  }
  if (state.slotRemoved === true) {
    return {
      directory: state.privatePath,
      guard: undefined,
      privateGuard: undefined,
      root,
      rootGuard,
      state,
      target: join(state.privatePath, ownership.fileName),
    };
  }
  const slotGuard = await openReservedSlot(rootGuard, state);
  let privateGuard: DirectoryGuard | undefined;
  try {
    if (state.privateRemoved !== true) {
      privateGuard = await openOrCreatePrivateReservation(slotGuard, state);
      await privateGuard.assertStable(true);
    }
    return {
      directory: state.privatePath,
      guard: slotGuard,
      privateGuard: privateGuard!,
      root,
      rootGuard,
      state,
      target: join(state.privatePath, ownership.fileName),
    };
  } catch (error) {
    await closeDirectoryGuards(privateGuard, slotGuard).catch(() => undefined);
    throw error;
  }
}

async function openReservedSlot(
  rootGuard: DirectoryGuard,
  state: RecoveryReservationState,
): Promise<DirectoryGuard> {
  if (state.slot === undefined && !state.slotCreated) throw new StorageFailure();
  const slotGuard = await requireDirectoryGuard(state.slotPath, state.slot);
  try {
    assertDirectoryContainment(rootGuard, slotGuard);
    const openedIdentity = slotGuard.identityToken();
    if (state.slot === undefined) {
      state.slot = openedIdentity;
      state.slotCreated = false;
    }
    const slotMetadata = await lstat(state.slotPath);
    if ((slotMetadata.mode & 0o777) !== 0o700) throw new StorageFailure();
    await rootGuard.assertStable(true);
    await slotGuard.assertStable(true);
    return slotGuard;
  } catch (error) {
    await slotGuard.close().catch(() => undefined);
    throw error;
  }
}

async function openOrCreatePrivateReservation(
  slotGuard: DirectoryGuard,
  state: RecoveryReservationState,
): Promise<DirectoryGuard> {
  if (state.privateDirectory === undefined) {
    try {
      await mkdir(state.privatePath, { mode: 0o700 });
    } catch (error) {
      // The preceding attempt may have created the directory but reported an
      // ambiguous I/O failure. This exact random name lives inside our
      // exclusively-reserved slot, so reopening it is safe after validation.
      if (errorCode(error) !== "EEXIST" && !await pathExists(state.privatePath)) {
        throw error;
      }
    }
  }
  const privateGuard = await requireDirectoryGuard(
    state.privatePath,
    state.privateDirectory,
  );
  try {
    assertDirectoryContainment(slotGuard, privateGuard);
    const privateMetadata = await lstat(state.privatePath);
    if ((privateMetadata.mode & 0o777) !== 0o700) throw new StorageFailure();
    await privateGuard.assertStable(true);
    state.privateDirectory ??= privateGuard.identityToken();
    return privateGuard;
  } catch (error) {
    await privateGuard.close().catch(() => undefined);
    throw error;
  }
}

async function assertRecoveryReservationStable(
  reservation: RecoveryReservation,
): Promise<void> {
  await reservation.rootGuard.assertStable(true);
  if (reservation.guard === undefined || reservation.privateGuard === undefined) {
    throw new StorageFailure();
  }
  await reservation.guard.assertStable(true);
  await reservation.privateGuard.assertStable(true);
}

async function removeRecoveryReservation(reservation: RecoveryReservation): Promise<void> {
  if (reservation.state.privateRemoved !== true) {
    if (reservation.state.privateDirectory === undefined) throw new StorageFailure();
    await requireEmptyDirectory(reservation.state.privateDirectory);
    await rmdir(reservation.state.privatePath);
    reservation.state.privateRemoved = true;
    reservation.state.privateDirectory = undefined;
  }
  if (reservation.state.slotRemoved !== true) {
    if (reservation.state.slot === undefined) throw new StorageFailure();
    await requireEmptyDirectory(reservation.state.slot);
    await rmdir(reservation.state.slotPath);
    reservation.state.slotRemoved = true;
  }
  let rootGuard: DirectoryGuard | undefined;
  try {
    rootGuard = await DirectoryGuard.tryOpen(reservation.root, reservation.state.root);
  } catch (error) {
    if (!await pathExists(reservation.root)) return;
    throw error;
  }
  if (rootGuard === undefined) return;
  try {
    await rootGuard.sync(true);
  } finally {
    await rootGuard.close();
  }

  // Keep the validated shared root stable. Removing it would race peers that
  // have opened the same root but have not yet reserved a slot, and portable
  // POSIX APIs cannot conditionally rmdir the pathname by the open identity.
  // Empty fixed slots are the capacity-bearing objects and are always removed
  // above (or retained in the receipt for an exact retry on cleanup failure).
}

async function requireEmptyDirectory(expected: DirectoryIdentityToken): Promise<void> {
  const guard = await requireDirectoryGuard(expected.realPath, expected);
  try {
    const metadata = await lstat(expected.realPath);
    if ((metadata.mode & 0o777) !== 0o700) throw new StorageFailure();
    await guard.assertStable(true);
    if ((await readdir(expected.realPath)).length !== 0) throw new StorageFailure();
    await guard.assertStable(true);
  } finally {
    await guard.close();
  }
}

function recoverySlotName(index: number): string {
  return `slot-${index.toString().padStart(2, "0")}`;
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
    await childGuard.assertStable(true);
    await parentGuard.sync(true);
    await parentGuard.assertStable(true);
    await childGuard.assertStable(true);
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

async function exactHardLinkPair(
  target: string,
  temporary: string,
  expected: FileIdentity,
): Promise<boolean> {
  try {
    const [targetMetadata, temporaryMetadata] = await Promise.all([
      lstat(target),
      lstat(temporary),
    ]);
    return targetMetadata.isFile() &&
      !targetMetadata.isSymbolicLink() &&
      temporaryMetadata.isFile() &&
      !temporaryMetadata.isSymbolicLink() &&
      targetMetadata.nlink === 2 &&
      temporaryMetadata.nlink === 2 &&
      targetMetadata.dev === expected.dev &&
      targetMetadata.ino === expected.ino &&
      temporaryMetadata.dev === expected.dev &&
      temporaryMetadata.ino === expected.ino;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function exactSingleLink(path: string, expected: FileIdentity): Promise<boolean> {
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

async function recoverCreateOnlyLink(
  directory: string,
  fileName: string,
  guard: DirectoryGuard,
): Promise<boolean> {
  const target = join(directory, fileName);
  const candidates = await listCreateOnlyTemps(directory, fileName, guard);
  let targetMetadata;
  try {
    targetMetadata = await lstat(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  if (targetMetadata.isSymbolicLink() || !targetMetadata.isFile()) {
    throw new StorageFailure();
  }
  if (targetMetadata.nlink === 1) return true;
  if (targetMetadata.nlink !== 2) throw new StorageFailure();

  const matching: string[] = [];
  for (const name of candidates) {
    const path = join(directory, name);
    const metadata = await lstat(path);
    if (
      metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      metadata.nlink === 2 &&
      metadata.dev === targetMetadata.dev &&
      metadata.ino === targetMetadata.ino
    ) {
      matching.push(path);
    }
  }
  if (matching.length !== 1) throw new StorageFailure();

  await guard.assertStable(true);
  try {
    await unlink(matching[0]!);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await ownedRegularPath(target, {
    dev: targetMetadata.dev,
    ino: targetMetadata.ino,
  });
  await guard.sync(true);
  return true;
}

async function listCreateOnlyTemps(
  directory: string,
  fileName: string,
  guard: DirectoryGuard,
): Promise<string[]> {
  const names: string[] = [];
  await guard.assertStable(true);
  for (let slot = 0; slot < CREATE_ONLY_TEMP_SLOTS; slot += 1) {
    const name = `.${fileName}.create-${slot.toString().padStart(2, "0")}.tmp`;
    try {
      const metadata = await lstat(join(directory, name));
      if (metadata.isSymbolicLink() || !metadata.isFile()) throw new StorageFailure();
      names.push(name);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
  await guard.assertStable(true);
  return names;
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
  return { dev: metadata.dev, ino: metadata.ino, mode: metadata.mode, nlink: metadata.nlink };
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
