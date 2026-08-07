import {
  retrievalBoundaryError,
  sha256Utf8,
  snapshotDocumentIdInput,
  snapshotDocumentListQueryInput,
  snapshotDocumentScopeInput,
  snapshotRetrievalDocumentInput,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "./document-store.js";
import {
  snapshotRetrievalQueryInput,
  type RetrievalResultV1,
  type Retriever,
} from "./retriever.js";

export class NullDocumentStore implements DocumentStore {
  async put(document: unknown): Promise<void> {
    const snapshot = snapshotRetrievalDocumentInput(document);
    if (await sha256Utf8(snapshot.content) !== snapshot.content_sha256) throw retrievalBoundaryError();
  }

  async get(id: unknown): Promise<RetrievalDocumentV1 | undefined> {
    snapshotDocumentIdInput(id);
    return undefined;
  }

  async list(query: unknown): Promise<readonly RetrievalDocumentV1[]> {
    snapshotDocumentListQueryInput(query);
    return Object.freeze([]);
  }

  async delete(id: unknown): Promise<boolean> {
    snapshotDocumentIdInput(id);
    return false;
  }

  async clearScope(scope: unknown): Promise<number> {
    snapshotDocumentScopeInput(scope);
    return 0;
  }
}

export class NullRetriever implements Retriever {
  async retrieve(query: unknown): Promise<readonly RetrievalResultV1[]> {
    snapshotRetrievalQueryInput(query);
    return Object.freeze([]);
  }
}
