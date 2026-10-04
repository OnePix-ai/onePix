import type {
  LibraryAuditEventV1,
  LibraryMutationCommandV1,
  ManagedLibraryRecordV1,
  ManagedSkillRecordV2,
  PendingLibraryApprovalSummaryV1,
} from "./records.js";

export interface LibraryRecordRepository {
  commit(record: ManagedLibraryRecordV1, expectedRevision: number | null): Promise<boolean>;
  delete(recordId: string, expectedRevision: number): Promise<boolean>;
  get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined>;
  list(): Promise<readonly ManagedLibraryRecordV1[]>;
}

export interface LibraryAuditStore {
  append(event: LibraryAuditEventV1): Promise<void>;
  list(recordId: string, limit: number): Promise<readonly LibraryAuditEventV1[]>;
}

export interface PackagedLibraryCatalog {
  get(recordId: string): ManagedLibraryRecordV1 | undefined;
  list(): readonly ManagedLibraryRecordV1[];
}

export interface PendingLibraryApprovalV1 {
  readonly approval_id: string;
  readonly command: LibraryMutationCommandV1;
  readonly command_digest: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly schema_version: 1;
}

export interface LibraryApprovalStore {
  create(value: PendingLibraryApprovalV1): Promise<void>;
  delete(approvalId: string): Promise<boolean>;
  get(approvalId: string): Promise<PendingLibraryApprovalV1 | undefined>;
  list(limit: number): Promise<readonly PendingLibraryApprovalSummaryV1[]>;
}

export interface LibraryDigestPort {
  digest(value: unknown): Promise<string>;
}

export interface LibrarySkillValidationPort {
  validate(record: ManagedSkillRecordV2): Promise<readonly string[]>;
  activate(records: readonly ManagedSkillRecordV2[]): Promise<void>;
}

export interface LibraryMaterializationPort {
  apply(previous: ManagedLibraryRecordV1 | undefined, next: ManagedLibraryRecordV1): Promise<void>;
  remove(previous: ManagedLibraryRecordV1): Promise<void>;
}
