import { MAX_MEMORY_QUERY_LIMIT } from "@onepix/memory";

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
  tokenizeRetrievalText,
  type RetrievalResultV1,
  type Retriever,
} from "./retriever.js";

export class InMemoryDocumentStore implements DocumentStore {
  readonly #documents = new Map<string, RetrievalDocumentV1>();

  async put(document: unknown): Promise<void> {
    const snapshot = snapshotRetrievalDocumentInput(document);
    if (await sha256Utf8(snapshot.content) !== snapshot.content_sha256) {
      throw retrievalBoundaryError();
    }
    this.#documents.set(snapshot.id, snapshot);
  }

  async get(id: unknown): Promise<RetrievalDocumentV1 | undefined> {
    const parsedId = snapshotDocumentIdInput(id);
    const document = this.#documents.get(parsedId);
    return document === undefined ? undefined : snapshotRetrievalDocumentInput(document);
  }

  async list(query: unknown): Promise<readonly RetrievalDocumentV1[]> {
    const parsed = snapshotDocumentListQueryInput(query);
    const scopes = new Set(parsed.scopes);
    return Object.freeze(
      [...this.#documents.values()]
        .filter((document) => scopes.has(document.scope))
        .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
        .slice(0, parsed.limit)
        .map((document) => snapshotRetrievalDocumentInput(document)),
    );
  }

  async delete(id: unknown): Promise<boolean> {
    return this.#documents.delete(snapshotDocumentIdInput(id));
  }

  async clearScope(scope: unknown): Promise<number> {
    const parsedScope = snapshotDocumentScopeInput(scope);
    let deleted = 0;
    for (const [id, document] of this.#documents) {
      if (document.scope === parsedScope && this.#documents.delete(id)) deleted += 1;
    }
    return deleted;
  }
}

export class DeterministicTokenRetriever implements Retriever {
  readonly #documents: DocumentStore;

  constructor(documents: DocumentStore) {
    this.#documents = documents;
    Object.freeze(this);
  }

  async retrieve(query: unknown): Promise<readonly RetrievalResultV1[]> {
    try {
      const parsed = snapshotRetrievalQueryInput(query);
      const queryTokens = new Set(tokenizeRetrievalText(parsed.query));
      if (queryTokens.size === 0) return Object.freeze([]);
      const rawDocuments = await this.#documents.list({
        limit: MAX_MEMORY_QUERY_LIMIT,
        scopes: parsed.scopes,
      });
      const documents: RetrievalDocumentV1[] = [];
      for (const rawDocument of rawDocuments) {
        const document = snapshotRetrievalDocumentInput(rawDocument);
        if (await sha256Utf8(document.content) !== document.content_sha256) {
          throw retrievalBoundaryError();
        }
        documents.push(document);
      }
      const results = documents
        .map((document): RetrievalResultV1 | undefined => {
          const documentTokens = new Set(tokenizeRetrievalText(document.content));
          let score = 0;
          for (const token of queryTokens) {
            if (documentTokens.has(token)) score += 1;
          }
          return score === 0
            ? undefined
            : Object.freeze({
                content: document.content,
                content_sha256: document.content_sha256,
                document_id: document.id,
                scope: document.scope,
                score,
              });
        })
        .filter((result): result is RetrievalResultV1 => result !== undefined)
        .sort((left, right) => right.score - left.score || (left.document_id < right.document_id ? -1 : left.document_id > right.document_id ? 1 : 0))
        .slice(0, parsed.limit);
      return Object.freeze(results);
    } catch {
      throw retrievalBoundaryError();
    }
  }
}
