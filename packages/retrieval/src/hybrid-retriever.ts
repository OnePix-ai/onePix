import { MAX_MEMORY_QUERY_LIMIT } from "@onepix/memory";
import { retrievalBoundaryError, sha256Utf8, snapshotRetrievalDocumentInput, type DocumentStore, type RetrievalDocumentV1 } from "./document-store.js";
import { EmbeddingError, validateEmbeddingVector, type EmbeddingOptions, type EmbeddingPort } from "./embedding.js";
import { DeterministicTokenRetriever, InMemoryDocumentStore } from "./in-memory-retrieval.js";
import { snapshotRetrievalQueryInput, tokenizeRetrievalText, type RetrievalQueryV1, type RetrievalResultV1, type Retriever } from "./retriever.js";

export interface HybridRetrievalReport {
  readonly mode: "hybrid" | "keyword_only";
  readonly fallback_reason?: "embedding_unconfigured" | "embedding_failed" | "invalid_embedding";
  readonly results: readonly RetrievalResultV1[];
}
/** Embedding is opt-in host authority. No backend, transport, or hash-vector substitute is created here. */
export class HybridRetriever implements Retriever {
  readonly #documents: DocumentStore;
  readonly #embedding: EmbeddingPort | undefined;
  constructor(options: { readonly documents: DocumentStore; readonly embedding?: EmbeddingPort }) {
    this.#documents = options.documents;
    this.#embedding = options.embedding;
    Object.freeze(this);
  }
  async retrieve(query: RetrievalQueryV1): Promise<readonly RetrievalResultV1[]> {
    return (await this.retrieveWithReport(query)).results;
  }
  async retrieveWithReport(rawQuery: RetrievalQueryV1, options: EmbeddingOptions = {}): Promise<HybridRetrievalReport> {
    options.signal?.throwIfAborted();
    let query: RetrievalQueryV1;
    let documents: readonly RetrievalDocumentV1[];
    let keyword: readonly RetrievalResultV1[];
    try {
      query = snapshotRetrievalQueryInput(rawQuery);
      documents = await this.#read(query);
      // Use the existing scorer against the same immutable, verified snapshot as
      // semantic ranking. A backend never sees another scope or unselected chunk.
      const snapshot = new InMemoryDocumentStore();
      for (const document of documents) await snapshot.put(document);
      keyword = await new DeterministicTokenRetriever(snapshot).retrieve({ ...query, limit: MAX_MEMORY_QUERY_LIMIT });
    } catch { throw retrievalBoundaryError(); }
    const fallback = (reason: NonNullable<HybridRetrievalReport["fallback_reason"]>): HybridRetrievalReport => Object.freeze({ mode: "keyword_only", fallback_reason: reason, results: Object.freeze(keyword.slice(0, query.limit)) });
    if (!this.#embedding) return fallback("embedding_unconfigured");
    if (!documents.length || !tokenizeRetrievalText(query.query).length) return Object.freeze({ mode: "hybrid", results: Object.freeze([]) });
    let vectors: readonly (readonly number[])[];
    try {
      const texts = [query.query, ...documents.map(document => document.content)];
      const received: (readonly number[])[] = [];
      for (let offset = 0; offset < texts.length; offset += 64) {
        options.signal?.throwIfAborted();
        const batch = texts.slice(offset, offset + 64);
        const embedded = await this.#embedding.embed(batch, options);
        if (!Array.isArray(embedded) || embedded.length !== batch.length) throw new EmbeddingError("invalid_embedding_vector");
        received.push(...embedded);
      }
      const dimensions = received[0]?.length ?? 0;
      vectors = received.map(vector => validateEmbeddingVector(vector, dimensions));
      // Components can be finite while a squared norm overflows. Reject that
      // too, rather than letting NaN corrupt sorting or turn an error into a hit.
      for (const vector of vectors) if (!Number.isFinite(norm(vector))) throw new EmbeddingError("invalid_embedding_vector");
      if (norm(vectors[0]!) === 0) throw new EmbeddingError("invalid_embedding_vector");
    } catch (error) {
      options.signal?.throwIfAborted();
      return fallback(error instanceof EmbeddingError ? "invalid_embedding" : "embedding_failed");
    }
    options.signal?.throwIfAborted();
    const queryVector = vectors[0]!;
    const semantic = documents.map((document, index) => ({ document, score: cosine(queryVector, vectors[index + 1]!) }))
      .filter(item => item.score > 0)
      .sort((left, right) => right.score - left.score || compareDocuments(left.document, right.document, query));
    const semanticRanks = new Map(semantic.map((item, index) => [item.document.id, index + 1]));
    const keywordRanks = new Map(keyword.map((item, index) => [item.chunk_id, index + 1]));
    const results = documents.flatMap(document => {
      const lexical = keywordRanks.get(document.id), meaning = semanticRanks.get(document.id);
      if (lexical === undefined && meaning === undefined) return [];
      // Reciprocal rank fusion keeps the channels comparable without assuming a
      // provider-specific cosine scale or altering existing keyword scoring.
      const score = Math.round(((lexical ? 1 / (60 + lexical) : 0) + (meaning ? 1 / (60 + meaning) : 0)) * 1_000_000) / 1_000_000;
      return [Object.freeze({ chunk_id: document.id, content: document.content, content_sha256: document.content_sha256, display_label: document.display_label ?? document.document_id ?? document.id, document_id: document.document_id ?? document.id, scope: document.scope, score })];
    }).sort((left, right) => right.score - left.score || query.scopes.indexOf(left.scope) - query.scopes.indexOf(right.scope) || compare(left.document_id, right.document_id) || compare(left.chunk_id, right.chunk_id)).slice(0, query.limit);
    return Object.freeze({ mode: "hybrid", results: Object.freeze(results) });
  }
  async #read(query: RetrievalQueryV1): Promise<readonly RetrievalDocumentV1[]> {
    const ids = query.admitted_chunks?.map(proof => proof.chunk_id) ?? query.chunk_ids;
    const raw = ids === undefined ? await this.#documents.list({ limit: MAX_MEMORY_QUERY_LIMIT, scopes: query.scopes }) : await Promise.all(ids.map(id => this.#documents.get(id)));
    if (!Array.isArray(raw) || raw.length > (ids?.length ?? MAX_MEMORY_QUERY_LIMIT)) throw retrievalBoundaryError();
    const documents: RetrievalDocumentV1[] = [];
    const seen = new Set<string>();
    for (const [index, value] of raw.entries()) {
      const document = snapshotRetrievalDocumentInput(value);
      if (seen.has(document.id) || !query.scopes.includes(document.scope) || ids && document.id !== ids[index] || await sha256Utf8(document.content) !== document.content_sha256) throw retrievalBoundaryError();
      const proof = query.admitted_chunks?.find(item => item.chunk_id === document.id);
      if (proof && (document.document_id !== proof.document_id || document.source_sha256 !== proof.source_sha256 || document.display_label !== proof.display_label || document.scope !== proof.scope || document.content_sha256 !== proof.content_digest || new TextEncoder().encode(document.content).byteLength !== proof.byte_length)) throw retrievalBoundaryError();
      seen.add(document.id); documents.push(document);
    }
    return Object.freeze(documents);
  }
}
function norm(vector: readonly number[]): number { return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)); }
function cosine(left: readonly number[], right: readonly number[]): number {
  const denominator = norm(left) * norm(right);
  if (denominator === 0) return 0;
  const dot = left.reduce((sum, value, index) => sum + value * right[index]!, 0);
  return Math.round(Math.max(-1, Math.min(1, dot / denominator)) * 1_000_000) / 1_000_000;
}
function compare(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
function compareDocuments(left: RetrievalDocumentV1, right: RetrievalDocumentV1, query: RetrievalQueryV1): number {
  return query.scopes.indexOf(left.scope) - query.scopes.indexOf(right.scope) || compare(left.document_id ?? left.id, right.document_id ?? right.id) || compare(left.id, right.id);
}
