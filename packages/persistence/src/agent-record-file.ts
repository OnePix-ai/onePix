import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
} from "node:fs/promises";
import { isAbsolute, join, normalize, resolve } from "node:path";

import {
  DirectoryGuard,
  ensureTasksRoot,
  getExistingTasksRoot,
  errorCode,
  readAtomicJson,
  type DirectoryIdentityToken,
  type TaskDirectoryReference,
} from "./atomic-json.js";
import { heldRecordLease, withRecordLease } from "./agent-record-lease.js";

export const agentStoreNamespaces = Object.freeze([
  "agent-activities",
  "workspace-root-registrations-v2", "workspace-owners-v2", "workspace-operations-v2", "workspace-imports-v2",
  "workspace-owners-v1",
  "workspace-operations-v1",
  "workspace-imports-v1",
  "creation-source-adoptions-v1",
  "agent-documents",
  "planning-attachments-v1",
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
  "task-session-composition-history",
  "creation-sessions-v1",
  "creation-quality-reports-v1",
  "creation-admissions-v1",
  "creation-task-admissions-v1",
  "creation-compositions-v1",
  "producer-checkpoints-v1",
  "producer-final-checkpoints-v1",
  "composition-preparations-v1",
  "composition-executions-v1",
  "pipeline-run-compositions-v1",
  "pipeline-terminal-captures-v1",
  "pipeline-source-materializations-v1",
  "style-render-attempts-v1",
  "creation-state-retirements-v1",
  "creation-initializations-v1", "creation-intents-v1",
  "creation-model-pins-v1",
  "creation-research-v1",
  "creation-planning-v1",
  "creation-documents-v1",
  "creation-journals-v1",
  "style-preview-operations-v1",
  "system-resource-availability-v1",
  "system-style-preparations-v1",
  "skill-evaluation-attempts-v1",
  "skill-evaluation-task-operations-v1",
  "settings-resource-effects-v1",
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
  readonly directory: DirectoryIdentityToken;
  readonly identity: string;
  readonly sha256: string;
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

function encodedRecord(record: unknown): Uint8Array {
  const bytes = Buffer.from(`${canonicalAgentJson(envelope(record))}\n`, "utf8");
  if (bytes.length > 1024 * 1024) throw new AgentStoreError("storage_failed");
  return bytes;
}

export async function writeAgentRecord(
  root: string, namespace: string, identifier: string, record: unknown,
  publication?:{check():Promise<void>;assertActive():void},
  options?: { readonly createOnly?: boolean },
): Promise<void> {
  const bytes = encodedRecord(record);
  await withAgentRecordLease(root, namespace, identifier, async () => {
    await publication?.check();
    await heldRecordLease(root, namespace).write({ name: recordFileName(identifier), bytes, createOnly: options?.createOnly ?? false },
      () => { heldRecordLease(root, namespace); publication?.assertActive(); });
  });
}

export async function writeAgentRecordOwned(
  root: string, namespace: string, identifier: string, record: unknown,
): Promise<AgentRecordOwnedWriteOutcome> {
  let ownership: AgentRecordOwnership | undefined;
  try {
    const directory = await ensureNamespace(root, namespace);
    const bytes = encodedRecord(record);
    await withAgentRecordLease(root, namespace, identifier, async () => {
      await heldRecordLease(root, namespace).write({ name: recordFileName(identifier), bytes, createOnly: true }, identity => {
        heldRecordLease(root, namespace);
        ownership = Object.freeze({}) as AgentRecordOwnership;
        agentRecordOwnershipState.set(ownership, Object.freeze({ directory: directory.identity, identity,
          sha256: createHash("sha256").update(bytes).digest("hex"), identifier, namespace }));
      });
    });
    return Object.freeze({ ownership: ownership!, status: "created" });
  } catch {
    return Object.freeze({ error: new AgentStoreError("storage_failed"),
      ...(ownership === undefined ? {} : { ownership }), status: "failed" });
  }
}

export async function deleteAgentRecordIfOwned(root: string, ownership: AgentRecordOwnership): Promise<boolean> {
  const state = agentRecordOwnershipState.get(ownership);
  if (state === undefined) throw new AgentStoreError("invalid_ownership");
  try {
    return await withAgentRecordLease(root, state.namespace, state.identifier, async () => {
      const guard = await DirectoryGuard.tryOpen(namespacePath(root, state.namespace), state.directory);
      if (guard === undefined) throw new AgentStoreError("storage_failed");
      try {
        return await heldRecordLease(root, state.namespace).delete({ name: recordFileName(state.identifier),
          identity: state.identity, sha256: state.sha256 });
      } finally { await guard.close(); }
    });
  } catch (error) {
    if (error instanceof AgentStoreError) throw error;
    throw new AgentRecordRetryableDeleteError();
  }
}

export class AgentRecordRetryableDeleteError extends AgentStoreError {
  constructor() {
    super("storage_failed");
  }
}

/** Retired library source facet: existing directories only, no repair, lease or quarantine. */
export async function readSourceAgentRecord<T>(
  root: string,
  namespace: string,
  identifier: string,
  parse: (record: unknown) => T,
  recordIdentifier: (record: T) => string,
): Promise<T | undefined> {
  const directory = await getExistingTasksRoot(namespacePath(root, namespace));
  if (directory === undefined) return undefined;
  const name = recordFileName(identifier);
  const record = await readAtomicJson(directory.path, name, value => parseEnvelope(value, parse), directory.identity);
  if (record !== undefined && (recordIdentifier(record) !== identifier || recordFileName(recordIdentifier(record)) !== name)) {
    throw new AgentStoreError("record_identifier_mismatch");
  }
  return record;
}

export async function listSourceAgentRecords<T>(
  root: string,
  namespace: string,
  parse: (record: unknown) => T,
  recordIdentifier: (record: T) => string,
): Promise<readonly T[]> {
  const directory = await getExistingTasksRoot(namespacePath(root, namespace));
  if (directory === undefined) return Object.freeze([]);
  const guard = await DirectoryGuard.tryOpen(directory.path, directory.identity);
  if (guard === undefined) throw new AgentStoreError("storage_failed");
  try {
    const records: T[] = [];
    for (const entry of await readdir(directory.path, { withFileTypes: true })) {
      if (!recordFilePattern.test(entry.name)) continue;
      const record = await readAtomicJson(directory.path, entry.name, value => parseEnvelope(value, parse), directory.identity);
      if (record === undefined || recordFileName(recordIdentifier(record)) !== entry.name) {
        throw new AgentStoreError("record_identifier_mismatch");
      }
      records.push(record);
    }
    await guard.assertStable(true);
    return Object.freeze(records);
  } finally {
    await guard.close();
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
  return readWithQuarantine(root, namespace, fileName, read, pinnedIdentity);

}

/** Every record must match an exact identity; immutable multi-index records may name their finite alternate keys. */
export async function listAgentRecords<T>(
  root: string,
  namespace: string,
  parse: (record: unknown) => T,
  recordIdentifier: (record: T) => string | readonly string[],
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
      const read = async () => {
        const record = await readAtomicJson(
          directory.path,
          entry.name,
          (value) => parseEnvelope(value, parse),
          pinnedIdentity,
        );
        if (
          record === undefined ||
          ![recordIdentifier(record)].flat().some(identifier => recordFileName(identifier) === entry.name)
        ) {
          throw new AgentStoreError("record_identifier_mismatch");
        }
        return record;
      };
      records.push(await readWithQuarantine(root, namespace, entry.name, read, pinnedIdentity));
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
  const guard = await DirectoryGuard.tryOpen(directory.path, expectedDirectory ?? directory.identity);
  if (guard === undefined) throw new AgentStoreError("storage_failed");
  try { return await heldRecordLease(root, namespace).delete({ name: recordFileName(identifier) }); }
  finally { await guard.close(); }
}

export async function withAgentRecordLease<T>(
  root: string, namespace: string, _identifier: string, operation: () => Promise<T>,
): Promise<T> {
  const directory = await ensureNamespace(root, namespace);
  const guard = await DirectoryGuard.tryOpen(directory.path, directory.identity);
  if (guard === undefined) throw new AgentStoreError("storage_failed");
  try {
    return await withRecordLease({ root: validateRoot(root), namespace,
      directory: guard.identityToken(), originalHandle: guard.nativeOriginalHandle() }, operation);
  } finally {
    // withRecordLease joins actual native child close before the original guard is released.
    await guard.close();
  }
}

async function readWithQuarantine<T>(
  root: string, namespace: string, fileName: string, read: () => Promise<T>, expected: DirectoryIdentityToken,
): Promise<T> {
  try { return await retryAgentRecordRead(read); }
  catch {
    return withAgentRecordLease(root, namespace, fileName, async () => {
      // A concurrent atomic writer may have fixed/replaced the record while we
      // acquired the OS guard. Never quarantine from a stale failed read.
      const directory = await DirectoryGuard.tryOpen(namespacePath(root, namespace), expected);
      if (directory === undefined) throw new AgentStoreError("storage_failed");
      try {
        try { return await retryAgentRecordRead(read); }
        catch {
          if (await heldRecordLease(root, namespace).quarantine(fileName)) throw new AgentStoreError("record_quarantined");
          throw new AgentStoreError("storage_failed");
        }
      } finally { await directory.close(); }
    });
  }
}

export async function recoverInterruptedAgentStoreWrites(
  root: string,
): Promise<{ readonly quarantined: number }> {
  validateRoot(root);
  let quarantined = 0;
  for (const namespace of agentStoreNamespaces) {
    const directoryPath = namespacePath(root, namespace);
    try {
      const metadata = await lstat(directoryPath);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new AgentStoreError("storage_failed");
      }
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      throw error;
    }
    await withAgentRecordLease(root, namespace, "recovery", async () => {
      // Re-enumerate after acquiring the same guard as every record writer.
      for (const entry of await readdir(directoryPath, { withFileTypes: true })) {
        // Preserve reserved/previously quarantined entries, including links.
        // Long names remain untouched: the native isolation suffix needs room.
        if (entry.name === "record-namespace.lock" || entry.name.endsWith(".bad")
          || Buffer.byteLength(entry.name) > 220) continue;
        if (entry.name.endsWith(".tmp") || entry.name.endsWith(".lease") || entry.isSymbolicLink()) {
          quarantined += Number(await heldRecordLease(root, namespace).quarantine(entry.name));
        }
      }
    });
  }
  return { quarantined };
}
