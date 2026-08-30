import { createHash } from "node:crypto";

import { preflightSafeJsonValue } from "@onepix/agent-contracts";
import { isoDateTimeSchema } from "@onepix/domain";
import {
  snapshotLibraryMutationCommandInput,
  snapshotLocalLibraryRecordInput,
  type LibraryApprovalStore,
  type LibraryMutationCommandV1,
  type LibraryRecordRepository,
  type ManagedLibraryRecordV1,
  type PendingLibraryApprovalV1,
  type PendingLibraryApprovalSummaryV1,
} from "@onepix/library-management";

import {
  AgentStoreError,
  deleteAgentRecordWithLease,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const RECORD_NAMESPACE = "managed-libraries";
const APPROVAL_NAMESPACE = "managed-library-approvals";
const IDENTIFIER = /^[a-z][a-z0-9._-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const operations = new Set(["activate", "delete", "disable", "restore", "upsert"]);
const approvalSafety = {
  maxArrayItems: 8_192,
  maxDepth: 192,
  maxNodes: 32_768,
  maxObjectKeys: 1_024,
  maxSerializedBytes: 1_048_576,
  maxStringBytes: 786_432,
};

interface StoredApproval {
  readonly actor: "agent";
  readonly approval_id: string;
  readonly command_digest: string;
  readonly created_at: string;
  readonly expected_revision: number | null;
  readonly expires_at: string;
  readonly operation: LibraryMutationCommandV1["operation"];
  readonly record_id: string;
  readonly schema_version: 1;
}

interface StoredCandidate {
  readonly approval_id: string;
  readonly candidate_key: string;
  readonly command_digest: string;
  readonly record: ManagedLibraryRecordV1;
  readonly schema_version: 1;
}

type StoredApprovalEntry = StoredApproval | StoredCandidate;

function invalidBoundary<T>(operation: () => T, code: string): T {
  try {
    return operation();
  } catch {
    throw new AgentStoreError(code);
  }
}

function parseIdentifier(value: unknown): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    throw new AgentStoreError("invalid_identifier");
  }
  return value;
}

function parseRevision(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new AgentStoreError("invalid_revision");
  }
  return value;
}

function candidateKey(approvalId: string): string {
  return `candidate.${createHash("sha256").update(approvalId, "utf8").digest("hex")}`;
}

function projectStoredLegacySkillRecord(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as Record<string, unknown>).kind !== "skill" ||
    !Object.hasOwn(value, "manifest") ||
    Object.hasOwn(value, "definition")
  ) {
    return value;
  }
  const { manifest, ...record } = value as Record<string, unknown>;
  return {
    ...record,
    definition: { kind: "manifest-v1", manifest },
  };
}

function snapshotStoredLocalLibraryRecordInput(value: unknown): ManagedLibraryRecordV1 {
  return snapshotLocalLibraryRecordInput(projectStoredLegacySkillRecord(value));
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentStoreError("invalid_library_approval");
  }
  const object = value as Record<string, unknown>;
  const actual = Object.keys(object).sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new AgentStoreError("invalid_library_approval");
  }
  return object;
}

function parseApprovalInput(value: unknown): PendingLibraryApprovalV1 {
  const preflight = preflightSafeJsonValue(value, approvalSafety);
  if (!preflight.ok) throw new AgentStoreError("invalid_library_approval");
  const input = exactObject(preflight.value, [
    "approval_id", "command", "command_digest", "created_at", "expires_at", "schema_version",
  ]);
  const approvalId = parseIdentifier(input.approval_id);
  if (typeof input.command_digest !== "string" || !DIGEST.test(input.command_digest)) {
    throw new AgentStoreError("invalid_library_approval");
  }
  if (
    input.schema_version !== 1 ||
    typeof input.created_at !== "string" ||
    typeof input.expires_at !== "string" ||
    !isoDateTimeSchema.safeParse(input.created_at).success ||
    !isoDateTimeSchema.safeParse(input.expires_at).success
  ) {
    throw new AgentStoreError("invalid_library_approval");
  }
  const command = invalidBoundary(
    () => snapshotLibraryMutationCommandInput(input.command),
    "invalid_library_approval",
  );
  if (command.actor !== "agent" || (command.approval_id !== undefined && command.approval_id !== approvalId)) {
    throw new AgentStoreError("invalid_library_approval");
  }
  const record = command.record === undefined
    ? undefined
    : invalidBoundary(() => snapshotLocalLibraryRecordInput(command.record), "invalid_library_approval");
  return Object.freeze({
    approval_id: approvalId,
    command: Object.freeze({ ...command, ...(record === undefined ? {} : { record }) }),
    command_digest: input.command_digest,
    created_at: input.created_at,
    expires_at: input.expires_at,
    schema_version: 1,
  });
}

function toStoredApproval(value: PendingLibraryApprovalV1): StoredApproval {
  return Object.freeze({
    actor: "agent",
    approval_id: value.approval_id,
    command_digest: value.command_digest,
    created_at: value.created_at,
    expected_revision: value.command.expected_revision,
    expires_at: value.expires_at,
    operation: value.command.operation,
    record_id: value.command.record_id,
    schema_version: 1,
  });
}

function parseStoredApproval(value: unknown): StoredApproval {
  const input = exactObject(value, [
    "actor", "approval_id", "command_digest", "created_at", "expected_revision", "expires_at",
    "operation", "record_id", "schema_version",
  ]);
  const approvalId = parseIdentifier(input.approval_id);
  const recordId = parseIdentifier(input.record_id);
  const revision = parseRevision(input.expected_revision);
  if (
    input.actor !== "agent" ||
    input.schema_version !== 1 ||
    typeof input.command_digest !== "string" || !DIGEST.test(input.command_digest) ||
    typeof input.created_at !== "string" || !isoDateTimeSchema.safeParse(input.created_at).success ||
    typeof input.expires_at !== "string" || !isoDateTimeSchema.safeParse(input.expires_at).success ||
    typeof input.operation !== "string" || !operations.has(input.operation)
  ) {
    throw new AgentStoreError("invalid_library_approval");
  }
  return Object.freeze({
    actor: "agent",
    approval_id: approvalId,
    command_digest: input.command_digest,
    created_at: input.created_at,
    expected_revision: revision,
    expires_at: input.expires_at,
    operation: input.operation as LibraryMutationCommandV1["operation"],
    record_id: recordId,
    schema_version: 1,
  });
}

function parseStoredCandidate(value: unknown): StoredCandidate {
  const input = exactObject(value, [
    "approval_id", "candidate_key", "command_digest", "record", "schema_version",
  ]);
  if (
    typeof input.candidate_key !== "string" ||
    !/^candidate\.[a-f0-9]{64}$/u.test(input.candidate_key) ||
    typeof input.command_digest !== "string" || !DIGEST.test(input.command_digest) ||
    input.schema_version !== 1
  ) {
    throw new AgentStoreError("invalid_library_approval");
  }
  const approvalId = parseIdentifier(input.approval_id);
  const record = invalidBoundary(
    () => snapshotStoredLocalLibraryRecordInput(input.record),
    "invalid_library_approval",
  );
  return Object.freeze({
    approval_id: approvalId,
    candidate_key: input.candidate_key,
    command_digest: input.command_digest,
    record,
    schema_version: 1,
  });
}

function parseStoredApprovalEntry(value: unknown): StoredApprovalEntry {
  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "candidate_key")
  ) {
    return parseStoredCandidate(value);
  }
  return parseStoredApproval(value);
}

function storedApprovalEntryId(value: StoredApprovalEntry): string {
  return "candidate_key" in value ? value.candidate_key : value.approval_id;
}

export class FileLibraryRecordRepository implements LibraryRecordRepository {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async commit(rawRecord: ManagedLibraryRecordV1, expectedRevision: number | null): Promise<boolean> {
    const record = invalidBoundary(
      () => snapshotLocalLibraryRecordInput(rawRecord),
      "invalid_library_record",
    );
    const expected = parseRevision(expectedRevision);
    return withAgentRecordLease(this.root, RECORD_NAMESPACE, record.id, async () => {
      const current = await this.get(record.id);
      if (expected === null) {
        if (current !== undefined || record.revision !== 0) return false;
      } else if (
        current === undefined ||
        current.revision !== expected ||
        record.revision !== current.revision + 1
      ) {
        return false;
      }
      await writeAgentRecord(this.root, RECORD_NAMESPACE, record.id, record);
      return true;
    });
  }

  async delete(rawRecordId: string, expectedRevision: number): Promise<boolean> {
    const recordId = parseIdentifier(rawRecordId);
    const expected = parseRevision(expectedRevision);
    if (expected === null) throw new AgentStoreError("invalid_revision");
    return withAgentRecordLease(this.root, RECORD_NAMESPACE, recordId, async () => {
      const current = await this.get(recordId);
      if (current === undefined || current.revision !== expected) return false;
      return deleteAgentRecordWithLease(this.root, RECORD_NAMESPACE, recordId);
    });
  }

  async get(rawRecordId: string): Promise<ManagedLibraryRecordV1 | undefined> {
    const recordId = parseIdentifier(rawRecordId);
    return readAgentRecord(
      this.root,
      RECORD_NAMESPACE,
      recordId,
      (value) => snapshotStoredLocalLibraryRecordInput(value),
      (record) => record.id,
    );
  }

  async list(): Promise<readonly ManagedLibraryRecordV1[]> {
    const records = await listAgentRecords(
      this.root,
      RECORD_NAMESPACE,
      (value) => snapshotStoredLocalLibraryRecordInput(value),
      (record) => record.id,
    );
    return Object.freeze([...records].sort((left, right) =>
      left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id)
    ));
  }
}

export class FileLibraryApprovalStore implements LibraryApprovalStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async create(rawValue: PendingLibraryApprovalV1): Promise<void> {
    const value = parseApprovalInput(rawValue);
    const metadata = toStoredApproval(value);
    const key = candidateKey(value.approval_id);
    await withAgentRecordLease(this.root, APPROVAL_NAMESPACE, value.approval_id, async () => {
      if (
        await this.readMetadata(value.approval_id) !== undefined ||
        await this.readCandidate(value.approval_id) !== undefined
      ) {
        throw new AgentStoreError("immutable_approval_conflict");
      }
      if (value.command.record !== undefined) {
        await writeAgentRecord(this.root, APPROVAL_NAMESPACE, key, Object.freeze({
          approval_id: value.approval_id,
          candidate_key: key,
          command_digest: value.command_digest,
          record: value.command.record,
          schema_version: 1,
        }));
      }
      await writeAgentRecord(this.root, APPROVAL_NAMESPACE, value.approval_id, metadata);
    });
  }

  async delete(rawApprovalId: string): Promise<boolean> {
    const approvalId = parseIdentifier(rawApprovalId);
    const key = candidateKey(approvalId);
    return withAgentRecordLease(this.root, APPROVAL_NAMESPACE, approvalId, async () => {
      const metadata = await this.readMetadata(approvalId);
      const metadataDeleted = metadata === undefined
        ? false
        : await deleteAgentRecordWithLease(this.root, APPROVAL_NAMESPACE, approvalId);
      const candidateDeleted = await deleteAgentRecordWithLease(this.root, APPROVAL_NAMESPACE, key);
      return metadataDeleted || candidateDeleted;
    });
  }

  async get(rawApprovalId: string): Promise<PendingLibraryApprovalV1 | undefined> {
    const approvalId = parseIdentifier(rawApprovalId);
    return withAgentRecordLease(this.root, APPROVAL_NAMESPACE, approvalId, () =>
      this.getWithLease(approvalId)
    );
  }

  async list(limit: number): Promise<readonly PendingLibraryApprovalSummaryV1[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new AgentStoreError("invalid_limit");
    }
    const now = Date.now();
    const entries = await listAgentRecords(
      this.root,
      APPROVAL_NAMESPACE,
      parseStoredApprovalEntry,
      storedApprovalEntryId,
    );
    return Object.freeze(entries
      .filter((entry): entry is StoredApproval => !("candidate_key" in entry))
      .filter((entry) => Date.parse(entry.expires_at) > now)
      .sort((left, right) =>
        right.created_at.localeCompare(left.created_at) ||
        left.approval_id.localeCompare(right.approval_id)
      )
      .slice(0, limit)
      .map((entry) => Object.freeze({
        actor: entry.actor,
        approval_id: entry.approval_id,
        created_at: entry.created_at,
        expected_revision: entry.expected_revision,
        expires_at: entry.expires_at,
        operation: entry.operation,
        record_id: entry.record_id,
        schema_version: 1 as const,
      })));
  }

  private async getWithLease(approvalId: string): Promise<PendingLibraryApprovalV1 | undefined> {
    const metadata = await this.readMetadata(approvalId);
    if (metadata === undefined || Date.parse(metadata.expires_at) <= Date.now()) return undefined;
    const candidate = await this.readCandidate(approvalId);
    if (
      candidate !== undefined &&
      (candidate.approval_id !== approvalId || candidate.command_digest !== metadata.command_digest)
    ) {
      throw new AgentStoreError("invalid_library_approval");
    }
    const command = invalidBoundary(() => snapshotLibraryMutationCommandInput({
      actor: metadata.actor,
      expected_revision: metadata.expected_revision,
      operation: metadata.operation,
      ...(candidate === undefined ? {} : { record: candidate.record }),
      record_id: metadata.record_id,
      schema_version: 1,
    }), "invalid_library_approval");
    return Object.freeze({
      approval_id: metadata.approval_id,
      command,
      command_digest: metadata.command_digest,
      created_at: metadata.created_at,
      expires_at: metadata.expires_at,
      schema_version: 1,
    });
  }

  private async readMetadata(approvalId: string): Promise<StoredApproval | undefined> {
    return readAgentRecord(
      this.root,
      APPROVAL_NAMESPACE,
      approvalId,
      parseStoredApproval,
      (value) => value.approval_id,
    );
  }

  private async readCandidate(approvalId: string): Promise<StoredCandidate | undefined> {
    const key = candidateKey(approvalId);
    return readAgentRecord(
      this.root,
      APPROVAL_NAMESPACE,
      key,
      parseStoredCandidate,
      (value) => value.candidate_key,
    );
  }
}
