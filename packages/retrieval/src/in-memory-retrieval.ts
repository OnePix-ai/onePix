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
      const exactIds=parsed.admitted_chunks?.map(proof=>proof.chunk_id)??parsed.chunk_ids;
      const rawDocuments = exactIds === undefined ? await this.#documents.list({
        limit: MAX_MEMORY_QUERY_LIMIT,
        scopes: parsed.scopes,
      }) : await Promise.all(exactIds.map(async id => {
        const document = await this.#documents.get(id);
        if (!document || document.id !== id || !parsed.scopes.includes(document.scope)) throw retrievalBoundaryError();
        const proof=parsed.admitted_chunks?.find(proof=>proof.chunk_id===id);
        if(proof&&(document.document_id!==proof.document_id||document.source_sha256!==proof.source_sha256||document.display_label!==proof.display_label||document.scope!==proof.scope||document.content_sha256!==proof.content_digest||new TextEncoder().encode(document.content).byteLength!==proof.byte_length))throw retrievalBoundaryError();
        return document;
      }));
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
          const documentTokens = tokenizeRetrievalText(document.content);
          const matchingTokens = documentTokens.filter((token) => queryTokens.has(token));
          const matchedTerms = new Set(matchingTokens);
          const score = roundScore(
            matchedTerms.size / queryTokens.size +
            matchingTokens.length / Math.max(1, documentTokens.length),
          );
          return score === 0
            ? undefined
            : Object.freeze({
                chunk_id: document.id,
                content: document.content,
                content_sha256: document.content_sha256,
                display_label: document.display_label ?? document.document_id ?? document.id,
                document_id: document.document_id ?? document.id,
                scope: document.scope,
                score,
              });
        })
        .filter((result): result is RetrievalResultV1 => result !== undefined)
        .sort((left, right) =>
          right.score - left.score ||
          parsed.scopes.indexOf(left.scope) - parsed.scopes.indexOf(right.scope) ||
          compareText(left.document_id, right.document_id) ||
          compareText(left.chunk_id, right.chunk_id)
        )
        .slice(0, parsed.limit);
      return Object.freeze(results);
    } catch {
      throw retrievalBoundaryError();
    }
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function roundScore(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  if (!Number.isFinite(rounded)) throw retrievalBoundaryError();
  return rounded;
}
