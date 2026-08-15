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
  agentRecordNamespaceReference,
  agentRecordOwnershipIdentifier,
  canonicalAgentJson,
  deleteAgentRecord,
  deleteAgentRecordIfOwned,
  deleteAgentRecordWithLease,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
  writeAgentRecordOwned,
  type AgentRecordOwnership,
} from "./agent-record-file.js";

const namespace = "agent-documents";
const managedProjectionNamespace = "managed-library-document-projections";
const MAX_MANAGED_PROJECTION_CHUNKS = 4_096;

export interface ManagedDocumentProjectionInput {
  readonly documents: readonly RetrievalDocumentV1[];
  readonly record_id: string;
  readonly revision: number;
  readonly scope: MemoryScopeV1;
}

interface ManagedDocumentProjectionRecordV1 {
  readonly document_ids: readonly string[];
  readonly record_id: string;
  readonly revision: number;
  readonly schema_version: 1;
  readonly scope: MemoryScopeV1;
}

function projectionIdentity(recordId: string, revision: number): string {
  return `${recordId}.r${revision}`;
}

function projectionOwnerIdentity(recordId: string): string {
  return `managed-projection-owner:${recordId}`;
}

function snapshotProjectionRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new AgentStoreError("invalid_document_projection");
  }
  return value as number;
}

function verifyManagedProjection(value: unknown): ManagedDocumentProjectionRecordV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentStoreError("invalid_document_projection");
  }
  const raw = value as Partial<ManagedDocumentProjectionRecordV1>;
  if (
    Object.keys(raw).sort().join("\u0000") !==
      "document_ids\u0000record_id\u0000revision\u0000schema_version\u0000scope" ||
    raw.schema_version !== 1 ||
    !Array.isArray(raw.document_ids) ||
    raw.document_ids.length === 0 ||
    raw.document_ids.length > MAX_MANAGED_PROJECTION_CHUNKS
  ) {
    throw new AgentStoreError("invalid_document_projection");
  }
  try {
    const recordId = snapshotDocumentIdInput(raw.record_id);
    const revision = snapshotProjectionRevision(raw.revision);
    const scope = snapshotDocumentScopeInput(raw.scope);
    const documentIds = raw.document_ids.map(snapshotDocumentIdInput);
    if (new Set(documentIds).size !== documentIds.length) {
      throw new AgentStoreError("invalid_document_projection");
    }
    return Object.freeze({
      document_ids: Object.freeze([...documentIds].sort()),
      record_id: recordId,
      revision,
      schema_version: 1,
      scope,
    });
  } catch (error) {
    if (error instanceof AgentStoreError) throw error;
    throw new AgentStoreError("invalid_document_projection");
  }
}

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
  readonly #beforeManagedProjectionWrite: (() => Promise<void>) | undefined;
  readonly #managedProjectionPutOwned:
    ((document: RetrievalDocumentV1) => Promise<DocumentOwnedPutOutcome>) | undefined;
  readonly #chunkOwnerships = new WeakSet<object>();
  readonly #receipts = new WeakMap<object, DocumentCreationReceiptState>();
  readonly root: string;

  constructor(
    root: string,
    options: {
      readonly beforeManagedProjectionWrite?: () => Promise<void>;
      readonly beforeOwnedDelete?: (identifier: string) => Promise<void>;
      readonly managedProjectionPutOwned?: (
        document: RetrievalDocumentV1,
      ) => Promise<DocumentOwnedPutOutcome>;
    } = {},
  ) {
    this.#beforeManagedProjectionWrite = options.beforeManagedProjectionWrite;
    this.#beforeOwnedDelete = options.beforeOwnedDelete;
    this.#managedProjectionPutOwned = options.managedProjectionPutOwned;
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

  async putManagedDocumentProjection(rawInput: ManagedDocumentProjectionInput): Promise<void> {
    let projection: ManagedDocumentProjectionRecordV1;
    let documents: readonly RetrievalDocumentV1[];
    try {
      const recordId = snapshotDocumentIdInput(rawInput.record_id);
      const revision = snapshotProjectionRevision(rawInput.revision);
      const scope = snapshotDocumentScopeInput(rawInput.scope);
      if (
        !Array.isArray(rawInput.documents) ||
        rawInput.documents.length === 0 ||
        rawInput.documents.length > MAX_MANAGED_PROJECTION_CHUNKS
      ) {
        throw new AgentStoreError("invalid_document_projection");
      }
      documents = Object.freeze(rawInput.documents.map(verifyDocument));
      const expectedDocumentId = projectionIdentity(recordId, revision);
      if (
        documents.some((document) =>
          document.document_id !== expectedDocumentId || document.scope !== scope
        ) ||
        new Set(documents.map(({ id }) => id)).size !== documents.length
      ) {
        throw new AgentStoreError("invalid_document_projection");
      }
      projection = verifyManagedProjection({
        document_ids: documents.map(({ id }) => id),
        record_id: recordId,
        revision,
        schema_version: 1,
        scope,
      });
    } catch (error) {
      if (error instanceof AgentStoreError) throw error;
      throw new AgentStoreError("invalid_document_projection");
    }

    await withAgentRecordLease(
      this.root,
      managedProjectionNamespace,
      projectionOwnerIdentity(projection.record_id),
      async () => {
        const indexId = projectionIdentity(projection.record_id, projection.revision);
        const existingProjection = await readAgentRecord(
          this.root,
          managedProjectionNamespace,
          indexId,
          verifyManagedProjection,
          (record) => projectionIdentity(record.record_id, record.revision),
        );
        if (
          existingProjection !== undefined &&
          canonicalAgentJson(existingProjection) !== canonicalAgentJson(projection)
        ) {
          throw new AgentStoreError("immutable_document_projection_conflict");
        }
        if (existingProjection === undefined) {
          for (const document of documents) {
            if (await this.get(document.id) !== undefined) {
              throw new AgentStoreError("immutable_document_projection_conflict");
            }
          }
          await writeAgentRecord(this.root, managedProjectionNamespace, indexId, projection);
        }

        try {
          await this.#beforeManagedProjectionWrite?.();
        } catch {
          throw new AgentStoreError("storage_failed");
        }
        const created: Array<{
          readonly id: string;
          readonly ownership: AgentRecordOwnership;
        }> = [];
        try {
          for (const document of documents) {
            const outcome = await (this.#managedProjectionPutOwned === undefined
              ? this.putOwned(document)
              : this.#managedProjectionPutOwned(document));
            if (outcome.status === "created") {
              created.push({ id: document.id, ownership: outcome.ownership });
              continue;
            }
            if (outcome.ownership !== undefined) {
              created.push({ id: document.id, ownership: outcome.ownership });
              throw outcome.error;
            }
            const existing = await this.get(document.id);
            if (
              existingProjection === undefined ||
              existing === undefined ||
              canonicalAgentJson(existing) !== canonicalAgentJson(document)
            ) {
              throw outcome.error;
            }
          }
        } catch {
          if (created.length === 0) {
            await deleteAgentRecord(this.root, managedProjectionNamespace, indexId);
          } else {
            await writeAgentRecord(this.root, managedProjectionNamespace, indexId, {
              ...projection,
              document_ids: created.map(({ id }) => id),
            });
            const receipt = this.createReceipt(
              projectionIdentity(projection.record_id, projection.revision),
              created.map(({ ownership }) => ownership),
            );
            await this.deleteIfOwned(receipt);
            await deleteAgentRecord(this.root, managedProjectionNamespace, indexId);
          }
          throw new AgentStoreError("storage_failed");
        }
      },
    );
  }

  async deleteManagedDocumentProjections(
    rawRecordId: string,
    rawRevision?: number,
  ): Promise<boolean> {
    const recordId = invalidBoundary(
      () => snapshotDocumentIdInput(rawRecordId),
      "invalid_identifier",
    );
    const revision = rawRevision === undefined
      ? undefined
      : snapshotProjectionRevision(rawRevision);
    return withAgentRecordLease(
      this.root,
      managedProjectionNamespace,
      projectionOwnerIdentity(recordId),
      async () => {
        try {
          const documentReference = await agentRecordNamespaceReference(this.root, namespace);
          const projectionReference = await agentRecordNamespaceReference(
            this.root,
            managedProjectionNamespace,
          );
          const projections = (await listAgentRecords(
            this.root,
            managedProjectionNamespace,
            verifyManagedProjection,
            (record) => projectionIdentity(record.record_id, record.revision),
            projectionReference.identity,
          )).filter((projection) =>
            projection.record_id === recordId &&
            (revision === undefined || projection.revision === revision)
          ).sort((left, right) => left.revision - right.revision);
          let deleted = false;
          for (const projection of projections) {
            const expectedDocumentId = projectionIdentity(recordId, projection.revision);
            for (const chunkId of projection.document_ids) {
              const current = await readAgentRecord(
                this.root,
                namespace,
                chunkId,
                verifyDocument,
                (document) => document.id,
                documentReference.identity,
              );
              if (current !== undefined && (
                current.document_id !== expectedDocumentId || current.scope !== projection.scope
              )) {
                throw new AgentStoreError("storage_failed");
              }
              await this.#beforeOwnedDelete?.(chunkId);
              deleted = await withAgentRecordLease(this.root, namespace, chunkId, () =>
                deleteAgentRecordWithLease(
                  this.root,
                  namespace,
                  chunkId,
                  documentReference.identity,
                )
              ) || deleted;
            }
            const indexId = projectionIdentity(recordId, projection.revision);
            await withAgentRecordLease(this.root, managedProjectionNamespace, indexId, () =>
              deleteAgentRecordWithLease(
                this.root,
                managedProjectionNamespace,
                indexId,
                projectionReference.identity,
              )
            );
          }
          return deleted;
        } catch (error) {
          if (error instanceof AgentStoreError) throw error;
          throw new AgentStoreError("storage_failed");
        }
      },
    );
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
