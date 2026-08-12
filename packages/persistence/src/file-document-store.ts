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
  deleteAgentRecordIfOwned,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
  writeAgentRecordOwned,
  type AgentRecordOwnership,
} from "./agent-record-file.js";

const namespace = "agent-documents";

export interface DocumentCreationReceipt {
  readonly chunks: readonly DocumentChunkOwnership[];
  readonly document_id: string;
}

export interface DocumentChunkOwnership {
  readonly artifact: AgentRecordOwnership;
  readonly chunk_id: string;
  readonly document_id: string;
}

export type DocumentOwnedPutOutcome =
  | { readonly ownership: DocumentChunkOwnership; readonly status: "created" }
  | {
      readonly error: AgentStoreError;
      readonly ownership?: DocumentChunkOwnership;
      readonly status: "failed";
    };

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

  async putOwned(rawDocument: RetrievalDocumentV1): Promise<DocumentOwnedPutOutcome> {
    const document = verifyDocument(rawDocument);
    const documentId = document.document_id;
    if (typeof documentId !== "string") {
      return Object.freeze({
        error: new AgentStoreError("invalid_document_record"),
        status: "failed",
      });
    }
    return withAgentRecordLease(this.root, namespace, document.id, async () => {
      if (await this.get(document.id) !== undefined) {
        return Object.freeze({
          error: new AgentStoreError("immutable_document_conflict"),
          status: "failed" as const,
        });
      }
      const outcome = await writeAgentRecordOwned(this.root, namespace, document.id, document);
      const ownership = outcome.ownership === undefined
        ? undefined
        : Object.freeze({
            artifact: outcome.ownership,
            chunk_id: document.id,
            document_id: documentId,
          });
      return outcome.status === "created"
        ? Object.freeze({ ownership: ownership!, status: "created" as const })
        : Object.freeze({
            error: outcome.error,
            ...(ownership === undefined ? {} : { ownership }),
            status: "failed" as const,
          });
    });
  }

  async deleteIfOwned(receipt: DocumentCreationReceipt): Promise<boolean> {
    if (
      receipt === null ||
      typeof receipt !== "object" ||
      typeof receipt.document_id !== "string" ||
      !Array.isArray(receipt.chunks)
    ) {
      throw new AgentStoreError("invalid_ownership");
    }
    let deleted = false;
    let failure: unknown;
    for (const chunk of [...receipt.chunks].reverse()) {
      if (
        chunk === null ||
        typeof chunk !== "object" ||
        chunk.document_id !== receipt.document_id ||
        chunk.chunk_id !== chunk.artifact.identifier
      ) {
        throw new AgentStoreError("invalid_ownership");
      }
      try {
        deleted = await deleteAgentRecordIfOwned(this.root, chunk.artifact) || deleted;
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
    return deleted;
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
