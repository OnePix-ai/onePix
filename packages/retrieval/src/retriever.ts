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

import {
  MAX_RETRIEVAL_DOCUMENT_LABEL_BYTES,
  retrievalBoundaryError,
  type DocumentId,
  type Sha256,
} from "./document-store.js";

const retrievalQuerySafetyOptions: JsonPreflightOptions = {
  maxArrayItems: MAX_MEMORY_QUERY_SCOPES,
  maxDepth: 8,
  maxNodes: 128,
  maxObjectKeys: 8,
  maxSerializedBytes: 65_536,
  maxStringBytes: 65_536,
};

const citationSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 0,
  maxDepth: 4,
  maxNodes: 16,
  maxObjectKeys: 8,
  maxSerializedBytes: 8_192,
  maxStringBytes: 1_024,
};

export interface RetrievalQueryV1 {
  readonly limit: number;
  readonly query: string;
  readonly scopes: readonly MemoryScopeV1[];
}

export interface RetrievalResultV1 {
  readonly chunk_id: DocumentId;
  readonly content: string;
  readonly content_sha256: Sha256;
  readonly display_label: string;
  readonly document_id: DocumentId;
  readonly scope: MemoryScopeV1;
  readonly score: number;
}

export interface RetrievalCitationV1 {
  readonly chunk_id: DocumentId;
  readonly content_digest: Sha256;
  readonly display_label: string;
  readonly document_id: DocumentId;
  readonly scope: MemoryScopeV1;
}

export class RetrievalCitationError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "RetrievalCitationError";
  }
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

const citationSchema = z
  .object({
    chunk_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
    content_digest: z.string().regex(/^[a-f0-9]{64}$/u),
    display_label: z.string().min(1).superRefine((value, context) => {
      if (new TextEncoder().encode(value).byteLength > MAX_RETRIEVAL_DOCUMENT_LABEL_BYTES) {
        context.addIssue({ code: "custom", message: "Citation label is too large" });
      }
    }),
    document_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
    scope: memoryScopeSchema,
  })
  .strict() as z.ZodType<RetrievalCitationV1>;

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

export function citationForResult(result: RetrievalResultV1): RetrievalCitationV1 {
  return snapshotCitation({
    chunk_id: result.chunk_id,
    content_digest: result.content_sha256,
    display_label: result.display_label,
    document_id: result.document_id,
    scope: result.scope,
  });
}

export function verifyCitation(
  rawCitation: RetrievalCitationV1,
  context: readonly RetrievalResultV1[],
): RetrievalCitationV1 {
  const citation = snapshotCitation(rawCitation);
  const matches = context.filter((result) => result.chunk_id === citation.chunk_id);
  if (matches.length !== 1) throw new RetrievalCitationError("citation_not_found");
  const result = matches[0]!;
  if (result.content_sha256 !== citation.content_digest) {
    throw new RetrievalCitationError("citation_digest_mismatch");
  }
  if (
    result.document_id !== citation.document_id ||
    result.display_label !== citation.display_label ||
    result.scope !== citation.scope
  ) {
    throw new RetrievalCitationError("citation_mismatch");
  }
  return citation;
}

function snapshotCitation(value: unknown): RetrievalCitationV1 {
  try {
    const snapshot = preflightSafeJsonValue(value, citationSafetyOptions);
    if (!snapshot.ok) throw new RetrievalCitationError("invalid_citation");
    const parsed = citationSchema.safeParse(snapshot.value);
    if (!parsed.success) throw new RetrievalCitationError("invalid_citation");
    return Object.freeze(parsed.data);
  } catch {
    throw new RetrievalCitationError("invalid_citation");
  }
}
