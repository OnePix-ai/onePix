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
  AgentRecordRetryableDeleteError,
  AgentStoreError,
  agentRecordOwnershipIdentifier,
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

declare const documentCreationReceiptBrand: unique symbol;
export interface DocumentCreationReceipt {
  readonly [documentCreationReceiptBrand]: true;
}
interface DocumentCreationReceiptState {
  readonly pending: AgentRecordOwnership[];
  status: "available" | "consumed" | "in_flight";
}

export type DocumentOwnedPutOutcome =
  | { readonly ownership: AgentRecordOwnership; readonly status: "created" }
  | {
      readonly error: AgentStoreError;
      readonly ownership?: AgentRecordOwnership;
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
  readonly #beforeOwnedDelete: ((identifier: string) => Promise<void>) | undefined;
  readonly #chunkOwnerships = new WeakSet<object>();
  readonly #receipts = new WeakMap<object, DocumentCreationReceiptState>();
  readonly root: string;

  constructor(
    root: string,
    options: { readonly beforeOwnedDelete?: (identifier: string) => Promise<void> } = {},
  ) {
    this.#beforeOwnedDelete = options.beforeOwnedDelete;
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
      const ownership = outcome.ownership;
      if (ownership !== undefined) this.#chunkOwnerships.add(ownership);
      return outcome.status === "created"
        ? Object.freeze({ ownership: ownership!, status: "created" as const })
        : Object.freeze({
            error: outcome.error,
            ...(ownership === undefined ? {} : { ownership }),
            status: "failed" as const,
          });
    });
  }

  async deleteIfOwned(
    receipt: DocumentCreationReceipt,
  ): Promise<boolean> {
    const state = this.#receipts.get(receipt);
    if (state === undefined || state.status !== "available") {
      throw new AgentStoreError("invalid_ownership");
    }
    state.status = "in_flight";
    let deleted = false;
    let failure: unknown;
    for (let index = state.pending.length - 1; index >= 0; index -= 1) {
      const chunk = state.pending[index]!;
      try {
        const identifier = agentRecordOwnershipIdentifier(chunk);
        if (identifier === undefined) {
          throw new AgentStoreError("invalid_ownership");
        }
        try {
          await this.#beforeOwnedDelete?.(identifier);
        } catch {
          throw new AgentRecordRetryableDeleteError();
        }
        deleted = await deleteAgentRecordIfOwned(this.root, chunk) || deleted;
        state.pending.splice(index, 1);
      } catch (error) {
        if (!(error instanceof AgentRecordRetryableDeleteError)) {
          state.pending.splice(index, 1);
        }
        failure ??= error;
      }
    }
    if (failure !== undefined) {
      state.status = state.pending.length === 0 ? "consumed" : "available";
      throw failure instanceof AgentStoreError
        ? failure
        : new AgentStoreError("storage_failed");
    }
    state.status = "consumed";
    return deleted;
  }

  createReceipt(
    documentId: string,
    chunks: readonly AgentRecordOwnership[],
  ): DocumentCreationReceipt {
    const parsedDocumentId = invalidBoundary(
      () => snapshotDocumentIdInput(documentId),
      "invalid_ownership",
    );
    const identifiers = chunks.map(agentRecordOwnershipIdentifier);
    if (
      identifiers.some((identifier) =>
        identifier === undefined || !identifier.startsWith(`${parsedDocumentId}.chunk-`)
      ) ||
      chunks.some((chunk) => !this.#chunkOwnerships.has(chunk)) ||
      new Set(identifiers).size !== identifiers.length
    ) {
      throw new AgentStoreError("invalid_ownership");
    }
    for (const chunk of chunks) this.#chunkOwnerships.delete(chunk);
    const receipt = Object.freeze({}) as DocumentCreationReceipt;
    this.#receipts.set(receipt, {
      pending: [...chunks],
      status: "available",
    });
    return receipt;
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
