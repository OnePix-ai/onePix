import { createHash } from "node:crypto";

import type { MemoryScopeV1 } from "@onepix/memory";
import {
  snapshotDocumentIdInput,
  snapshotDocumentListQueryInput,
  snapshotDocumentScopeInput,
  snapshotRetrievalDocumentInput,
  type DocumentListQueryV1,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";

import {
  AgentStoreError,
  deleteAgentRecord,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const namespace = "agent-documents";

function invalidBoundary<T>(operation: () => T, code: string): T {
  try {
    return operation();
  } catch {
    throw new AgentStoreError(code);
  }
}

function verifyDocument(value: unknown): RetrievalDocumentV1 {
  const document = invalidBoundary(
    () => snapshotRetrievalDocumentInput(value),
    "invalid_document_record",
  );
  const digest = createHash("sha256").update(document.content, "utf8").digest("hex");
  if (digest !== document.content_sha256) {
    throw new AgentStoreError("document_digest_mismatch");
  }
  return document;
}

export class FileDocumentStore implements DocumentStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async put(rawDocument: RetrievalDocumentV1): Promise<void> {
    const document = verifyDocument(rawDocument);
    await withAgentRecordLease(this.root, namespace, document.id, () =>
      writeAgentRecord(this.root, namespace, document.id, document)
    );
  }

  async get(rawId: string): Promise<RetrievalDocumentV1 | undefined> {
    const id = invalidBoundary(() => snapshotDocumentIdInput(rawId), "invalid_identifier");
    const document = await readAgentRecord(
      this.root,
      namespace,
      id,
      verifyDocument,
      (record) => record.id,
    );
    return document;
  }

  async list(rawQuery: DocumentListQueryV1): Promise<readonly RetrievalDocumentV1[]> {
    const query = invalidBoundary(
      () => snapshotDocumentListQueryInput(rawQuery),
      "invalid_document_query",
    );
    const scopes = new Set(query.scopes);
    const records = await listAgentRecords(
      this.root,
      namespace,
      verifyDocument,
      (record) => record.id,
    );
    return Object.freeze(records
      .filter((record) => scopes.has(record.scope))
      .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
      .slice(0, query.limit));
  }

  async delete(rawId: string): Promise<boolean> {
    const id = invalidBoundary(() => snapshotDocumentIdInput(rawId), "invalid_identifier");
    return deleteAgentRecord(this.root, namespace, id);
  }

  async deleteDocument(rawDocumentId: string): Promise<boolean> {
    const documentId = invalidBoundary(
      () => snapshotDocumentIdInput(rawDocumentId),
      "invalid_identifier",
    );
    const records = await listAgentRecords(
      this.root,
      namespace,
      verifyDocument,
      (record) => record.id,
    );
    const chunkIds = records
      .filter((record) => record.document_id === documentId)
      .map((record) => record.id)
      .sort();
    let deleted = false;
    for (const chunkId of chunkIds) {
      deleted = await deleteAgentRecord(this.root, namespace, chunkId) || deleted;
    }
    return deleted;
  }

  async clearScope(rawScope: MemoryScopeV1): Promise<number> {
    const scope = invalidBoundary(
      () => snapshotDocumentScopeInput(rawScope),
      "invalid_document_scope",
    );
    const records = await listAgentRecords(
      this.root,
      namespace,
      verifyDocument,
      (record) => record.id,
    );
    let deleted = 0;
    for (const record of records) {
      if (record.scope === scope && await deleteAgentRecord(this.root, namespace, record.id)) {
        deleted += 1;
      }
    }
    return deleted;
  }
}
