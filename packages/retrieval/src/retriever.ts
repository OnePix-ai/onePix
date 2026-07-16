import {
  preflightSafeJsonValue,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import {
  MAX_MEMORY_QUERY_LIMIT,
  MAX_MEMORY_QUERY_SCOPES,
  memoryScopeSchema,
  type MemoryScopeV1,
} from "@onepix/memory";
import { z } from "zod";

import { retrievalBoundaryError, type DocumentId, type Sha256 } from "./document-store.js";

const retrievalQuerySafetyOptions: JsonPreflightOptions = {
  maxArrayItems: MAX_MEMORY_QUERY_SCOPES,
  maxDepth: 8,
  maxNodes: 128,
  maxObjectKeys: 8,
  maxSerializedBytes: 65_536,
  maxStringBytes: 65_536,
};

export interface RetrievalQueryV1 {
  readonly limit: number;
  readonly query: string;
  readonly scopes: readonly MemoryScopeV1[];
}

export interface RetrievalResultV1 {
  readonly content: string;
  readonly content_sha256: Sha256;
  readonly document_id: DocumentId;
  readonly scope: MemoryScopeV1;
  readonly score: number;
}

export interface Retriever {
  retrieve(query: RetrievalQueryV1): Promise<readonly RetrievalResultV1[]>;
}

const retrievalQuerySchema = z
  .object({
    limit: z.number().int().min(1).max(MAX_MEMORY_QUERY_LIMIT),
    query: z.string(),
    scopes: z.array(memoryScopeSchema).min(1).max(MAX_MEMORY_QUERY_SCOPES),
  })
  .strict()
  .superRefine((query, context) => {
    if (new Set(query.scopes).size !== query.scopes.length) {
      context.addIssue({ code: "custom", message: "Retrieval query scopes must be unique" });
    }
  }) as z.ZodType<RetrievalQueryV1>;

export function snapshotRetrievalQueryInput(value: unknown): RetrievalQueryV1 {
  const snapshot = preflightSafeJsonValue(value, retrievalQuerySafetyOptions);
  if (!snapshot.ok) throw retrievalBoundaryError();
  const parsed = retrievalQuerySchema.safeParse(snapshot.value);
  if (!parsed.success) throw retrievalBoundaryError();
  return Object.freeze({
    limit: parsed.data.limit,
    query: parsed.data.query,
    scopes: Object.freeze([...parsed.data.scopes]),
  });
}

export function tokenizeRetrievalText(text: string): readonly string[] {
  if (typeof text !== "string") throw retrievalBoundaryError();
  return Object.freeze(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}
