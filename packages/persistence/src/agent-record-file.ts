import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  readdir,
  rename,
  unlink,
} from "node:fs/promises";
import { isAbsolute, join, normalize, resolve } from "node:path";

import {
  AtomicJsonRetryableDeleteFailure,
  DirectoryGuard,
  ensureTasksRoot,
  atomicJsonOwnershipMatches,
  deleteAtomicJsonIfOwned,
  errorCode,
  noFollowFlag,
  readAtomicJson,
  writeAtomicCanonicalJson,
  writeAtomicCanonicalJsonOwned,
  type AtomicJsonOwnership,
  type DirectoryIdentityToken,
  type TaskDirectoryReference,
} from "./atomic-json.js";
import { withProcessRootLock } from "./task-lock.js";

export const agentStoreNamespaces = Object.freeze([
  "agent-activities",
  "agent-documents",
  "agent-memory",
  "agent-sessions",
  "agent-traces",
  "managed-libraries",
  "managed-library-approvals",
  "managed-library-audit",
  "managed-library-document-projections",
  "task-conversations",
  "task-session-search",
  "task-sessions",
]);

const recordFilePattern = /^r[a-f0-9]{58}\.json$/u;

export class AgentStoreError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "AgentStoreError";
  }
}

declare const agentRecordOwnershipBrand: unique symbol;
export interface AgentRecordOwnership {
  readonly [agentRecordOwnershipBrand]: true;
}
interface AgentRecordOwnershipState {
  readonly artifact: AtomicJsonOwnership;
  readonly identifier: string;
  readonly namespace: string;
}
const agentRecordOwnershipState = new WeakMap<object, AgentRecordOwnershipState>();

export function agentRecordOwnershipIdentifier(
  ownership: AgentRecordOwnership,
): string | undefined {
  return agentRecordOwnershipState.get(ownership)?.identifier;
}

export type AgentRecordOwnedWriteOutcome =
  | { readonly ownership: AgentRecordOwnership; readonly status: "created" }
  | {
      readonly error: AgentStoreError;
      readonly ownership?: AgentRecordOwnership;
      readonly status: "failed";
    };

function validateRoot(root: string): string {
  if (
    typeof root !== "string" ||
    !isAbsolute(root) ||
    root.includes("\u0000") ||
    normalize(root) !== root ||
    resolve(root) !== root
  ) {
    throw new AgentStoreError("invalid_storage_root");
  }
  return root;
}

function namespacePath(root: string, namespace: string): string {
  if (!agentStoreNamespaces.includes(namespace)) {
    throw new AgentStoreError("invalid_storage_namespace");
  }
  return join(validateRoot(root), namespace);
}

export function recordFileName(identifier: string): string {
  const digest = createHash("sha256").update(identifier, "utf8").digest("hex");
  return `r${digest.slice(0, 58)}.json`;
}

export function canonicalAgentJson(value: unknown): string {
  return canonicalValue(value, new WeakSet<object>());
}

function canonicalValue(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new AgentStoreError("record_not_json");
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    throw new AgentStoreError("record_not_json");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => canonicalValue(entry, ancestors)).join(",")}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new AgentStoreError("record_not_json");
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    return `{${Object.keys(descriptors).sort().map((key) => {
      const descriptor = descriptors[key]!;
      if (!("value" in descriptor) || !descriptor.enumerable) {
        throw new AgentStoreError("record_not_json");
      }
      return `${JSON.stringify(key)}:${canonicalValue(descriptor.value, ancestors)}`;
    }).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

function recordDigest(record: unknown): string {
  return createHash("sha256").update(canonicalAgentJson(record), "utf8").digest("hex");
}

function envelope(record: unknown): object {
  return {
    digest: recordDigest(record),
    record,
    schema_version: 1,
  };
}

function parseEnvelope<T>(value: unknown, parse: (record: unknown) => T): T {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentStoreError("record_envelope_invalid");
  }
  const keys = Object.keys(value).sort();
  if (keys.join("\u0000") !== "digest\u0000record\u0000schema_version") {
    throw new AgentStoreError("record_envelope_invalid");
  }
  const raw = value as { digest?: unknown; record?: unknown; schema_version?: unknown };
  if (
    raw.schema_version !== 1 ||
    typeof raw.digest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(raw.digest) ||
    recordDigest(raw.record) !== raw.digest
  ) {
    throw new AgentStoreError("record_digest_invalid");
  }
  return parse(raw.record);
}

async function ensureNamespace(root: string, namespace: string) {
  return ensureTasksRoot(namespacePath(root, namespace));
}

export async function agentRecordNamespaceReference(
  root: string,
  namespace: string,
): Promise<TaskDirectoryReference> {
  return ensureNamespace(root, namespace);
}

export async function writeAgentRecord(
  root: string,
  namespace: string,
  identifier: string,
  record: unknown,
): Promise<void> {
  const directory = await ensureNamespace(root, namespace);
  await writeAtomicCanonicalJson(
    directory.path,
    recordFileName(identifier),
    envelope(record),
    directory.identity,
  );
}

export async function writeAgentRecordOwned(
  root: string,
  namespace: string,
  identifier: string,
  record: unknown,
): Promise<AgentRecordOwnedWriteOutcome> {
  const recoveryRoot = await ensureTasksRoot(root);
  const directory = await ensureNamespace(root, namespace);
  const outcome = await writeAtomicCanonicalJsonOwned(
    directory.path,
    recordFileName(identifier),
    envelope(record),
    directory.identity,
    recoveryRoot.identity,
  );
  let ownership: AgentRecordOwnership | undefined;
  if (outcome.ownership !== undefined) {
    ownership = Object.freeze({}) as AgentRecordOwnership;
    agentRecordOwnershipState.set(ownership, Object.freeze({
      artifact: outcome.ownership,
      identifier,
      namespace,
    }));
  }
  return outcome.status === "created"
    ? Object.freeze({ ownership: ownership!, status: "created" })
    : Object.freeze({
        error: new AgentStoreError("storage_failed"),
        ...(ownership === undefined ? {} : { ownership }),
        status: "failed",
      });
}

export async function deleteAgentRecordIfOwned(
  root: string,
  ownership: AgentRecordOwnership,
): Promise<boolean> {
  try {
    const state = agentRecordOwnershipState.get(ownership);
    if (state === undefined) throw new AgentStoreError("invalid_ownership");
    const directory = await ensureNamespace(root, state.namespace);
    if (
      !agentStoreNamespaces.includes(state.namespace) ||
      !atomicJsonOwnershipMatches(
        state.artifact,
        directory.identity,
        recordFileName(state.identifier),
      )
    ) {
      throw new AgentStoreError("invalid_ownership");
    }
    return withAgentRecordLease(root, state.namespace, state.identifier, () =>
      deleteAtomicJsonIfOwned(state.artifact)
    );
  } catch (error) {
    if (error instanceof AtomicJsonRetryableDeleteFailure) {
      throw new AgentRecordRetryableDeleteError();
    }
    if (error instanceof AgentStoreError) throw error;
    throw new AgentStoreError("storage_failed");
  }
}

export class AgentRecordRetryableDeleteError extends AgentStoreError {
  constructor() {
    super("storage_failed");
  }
}

export async function readAgentRecord<T>(
  root: string,
  namespace: string,
  identifier: string,
  parse: (record: unknown) => T,
  recordIdentifier: (record: T) => string,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<T | undefined> {
  const directory = await ensureNamespace(root, namespace);
  const pinnedIdentity = expectedDirectory ?? directory.identity;
  const fileName = recordFileName(identifier);
  const read = async () => {
    const record = await readAtomicJson(
      directory.path,
      fileName,
      (value) => parseEnvelope(value, parse),
      pinnedIdentity,
    );
    if (record !== undefined && (
      recordIdentifier(record) !== identifier ||
      recordFileName(recordIdentifier(record)) !== fileName
    )) {
      throw new AgentStoreError("record_identifier_mismatch");
    }
    return record;
  };
  try {
    return await retryAgentRecordRead(read);
  } catch {
    if (expectedDirectory !== undefined) {
      try {
        const guard = await DirectoryGuard.tryOpen(directory.path, pinnedIdentity);
        if (guard === undefined) throw new AgentStoreError("storage_failed");
        await guard.close();
      } catch {
        throw new AgentStoreError("storage_failed");
      }
    }
    if (await quarantinePath(directory.path, fileName)) {
      throw new AgentStoreError("record_quarantined");
    }
    throw new AgentStoreError("storage_failed");
  }
}

export async function listAgentRecords<T>(
  root: string,
  namespace: string,
  parse: (record: unknown) => T,
  recordIdentifier: (record: T) => string,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<readonly T[]> {
  const directory = await ensureNamespace(root, namespace);
  const pinnedIdentity = expectedDirectory ?? directory.identity;
  let pinnedGuard: DirectoryGuard | undefined;
  try {
    if (expectedDirectory !== undefined) {
      pinnedGuard = await DirectoryGuard.tryOpen(directory.path, pinnedIdentity);
      if (pinnedGuard === undefined) throw new AgentStoreError("storage_failed");
    }
    const records: T[] = [];
    for (const entry of await readdir(directory.path, { withFileTypes: true })) {
      if (!recordFilePattern.test(entry.name)) continue;
      if (!entry.isFile() || entry.isSymbolicLink()) {
        await quarantinePath(directory.path, entry.name);
        throw new AgentStoreError("record_quarantined");
      }
      const read = async () => {
        const record = await readAtomicJson(
          directory.path,
          entry.name,
          (value) => parseEnvelope(value, parse),
          pinnedIdentity,
        );
        if (
          record === undefined ||
          recordFileName(recordIdentifier(record)) !== entry.name
        ) {
          throw new AgentStoreError("record_identifier_mismatch");
        }
        return record;
      };
      try {
        records.push(await retryAgentRecordRead(read));
      } catch {
        try {
          await pinnedGuard?.assertStable(true);
        } catch {
          throw new AgentStoreError("storage_failed");
        }
        await quarantinePath(directory.path, entry.name);
        throw new AgentStoreError("record_quarantined");
      }
    }
    await pinnedGuard?.assertStable(true);
    return records;
  } finally {
    await pinnedGuard?.close().catch(() => undefined);
  }
}

async function retryAgentRecordRead<T>(
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch {
    return read();
  }
}

export async function deleteAgentRecord(
  root: string,
  namespace: string,
  identifier: string,
): Promise<boolean> {
  return withAgentRecordLease(root, namespace, identifier, () =>
    deleteAgentRecordWithLease(root, namespace, identifier)
  );
}

/** The caller must hold the matching agent-record lease. */
export async function deleteAgentRecordWithLease(
  root: string,
  namespace: string,
  identifier: string,
  expectedDirectory?: DirectoryIdentityToken,
): Promise<boolean> {
  const directory = await ensureNamespace(root, namespace);
  const path = join(directory.path, recordFileName(identifier));
  let guard: DirectoryGuard | undefined;
  try {
    guard = await DirectoryGuard.tryOpen(
      directory.path,
      expectedDirectory ?? directory.identity,
    );
    if (guard === undefined) throw new AgentStoreError("storage_failed");
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.nlink !== 1) {
      await quarantinePath(directory.path, recordFileName(identifier));
      throw new AgentStoreError("record_quarantined");
    }
    await guard.assertStable(true);
    const confirmed = await lstat(path);
    if (
      confirmed.isSymbolicLink() ||
      !confirmed.isFile() ||
      confirmed.nlink !== 1 ||
      confirmed.dev !== metadata.dev ||
      confirmed.ino !== metadata.ino
    ) {
      throw new AgentStoreError("storage_failed");
    }
    await guard.assertStable(true);
    await unlink(path);
    await guard.sync(true);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  } finally {
    await guard?.close().catch(() => undefined);
  }
}

export async function withAgentRecordLease<T>(
  root: string,
  namespace: string,
  identifier: string,
  operation: () => Promise<T>,
): Promise<T> {
  const directory = await ensureNamespace(root, namespace);
  const digest = createHash("sha256").update(identifier, "utf8").digest("hex");
  const scope = `record-${digest.slice(0, 40)}`;
  return withProcessRootLock(directory.path, scope, async () => {
    const leaseName = `l${digest.slice(0, 52)}.lease`;
    const leasePath = join(directory.path, leaseName);
    let handle;
    for (let attempt = 0; attempt < 500; attempt += 1) {
      try {
        handle = await open(
          leasePath,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
          0o600,
        );
        break;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw new AgentStoreError("storage_failed");
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
      }
    }
    if (handle === undefined) throw new AgentStoreError("record_lease_timeout");
    const identity = await handle.stat();
    try {
      await handle.sync();
      await handle.close();
      handle = undefined;
      return await operation();
    } finally {
      await handle?.close().catch(() => undefined);
      try {
        const current = await lstat(leasePath);
        if (current.dev === identity.dev && current.ino === identity.ino) {
          await unlink(leasePath);
        }
      } catch {}
    }
  });
}

async function quarantinePath(directory: string, fileName: string): Promise<boolean> {
  const source = join(directory, fileName);
  try {
    await lstat(source);
    await rename(source, join(directory, `${fileName}.${randomUUID()}.bad`));
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw new AgentStoreError("storage_failed");
  }
}

export async function recoverInterruptedAgentStoreWrites(
  root: string,
): Promise<{ readonly quarantined: number }> {
  validateRoot(root);
  let quarantined = 0;
  for (const namespace of agentStoreNamespaces) {
    const directoryPath = namespacePath(root, namespace);
    let entries;
    try {
      const metadata = await lstat(directoryPath);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new AgentStoreError("storage_failed");
      }
      entries = await readdir(directoryPath, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      if (
        entry.name.endsWith(".tmp") ||
        entry.name.endsWith(".lease") ||
        entry.isSymbolicLink()
      ) {
        quarantined += Number(await quarantinePath(directoryPath, entry.name));
      }
    }
  }
  return { quarantined };
}
