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
  maxArrayItems: 1_024,
  maxDepth: 8,
  maxNodes: 2_048,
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
  readonly admitted_chunks?: readonly {
    readonly chunk_id:string; readonly document_id:string; readonly source_sha256:string;
    readonly content_digest:string; readonly byte_length:number; readonly scope:MemoryScopeV1; readonly display_label:string;
  }[];
  /** Exact caller-verified selection. An empty selection performs no scope sweep. */
  readonly chunk_ids?: readonly DocumentId[];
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

export const admittedRetrievalChunksSchema = z.array(z.object({
  chunk_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  document_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  content_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  byte_length: z.number().int().min(1).max(65_536),
  scope: memoryScopeSchema,
  display_label: z.string().min(1).max(192),
}).strict()).max(1_024).refine(
  chunks => new Set(chunks.map(chunk => chunk.chunk_id)).size === chunks.length,
  "Admitted chunk identities must be unique",
);

const retrievalQuerySchema = z
  .object({
    admitted_chunks: admittedRetrievalChunksSchema.optional(),
    chunk_ids: z.array(z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u)).max(1_024).optional(),
    limit: z.number().int().min(1).max(MAX_MEMORY_QUERY_LIMIT),
    query: z.string(),
    scopes: z.array(memoryScopeSchema).min(1).max(MAX_MEMORY_QUERY_SCOPES),
  })
  .strict()
  .superRefine((query, context) => {
    if (new Set(query.scopes).size !== query.scopes.length) {
      context.addIssue({ code: "custom", message: "Retrieval query scopes must be unique" });
    }
    if (query.chunk_ids && new Set(query.chunk_ids).size !== query.chunk_ids.length) {
      context.addIssue({ code: "custom", message: "Retrieval chunk selection must be unique" });
    }
    if (query.admitted_chunks && (query.chunk_ids || new Set(query.admitted_chunks.map(proof=>proof.chunk_id)).size!==query.admitted_chunks.length)) context.addIssue({code:"custom",message:"Admitted proof selection must be unambiguous"});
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
    ...(parsed.data.admitted_chunks===undefined?{}:{admitted_chunks:Object.freeze(parsed.data.admitted_chunks.map(proof=>Object.freeze({...proof})))}),
    ...(parsed.data.chunk_ids === undefined ? {} : { chunk_ids: Object.freeze([...parsed.data.chunk_ids]) }),
    limit: parsed.data.limit,
    query: parsed.data.query,
    scopes: Object.freeze([...parsed.data.scopes]),
  });
}

export function tokenizeRetrievalText(text: string): readonly string[] {
  if (typeof text !== "string") throw retrievalBoundaryError();
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Han text usually has no whitespace word boundaries. Keep exact phrases and
  // add adjacent pairs so a task sentence can recall a phrase within a source.
  return Object.freeze(words.flatMap(word => {
    const pairs: string[] = [];
    for (const run of word.matchAll(/\p{Script=Han}{2,}/gu)) {
      const characters = [...run[0]];
      for (let index = 0; index + 1 < characters.length; index += 1) {
        const pair = characters[index]! + characters[index + 1]!;
        if (pair !== word) pairs.push(pair);
      }
    }
    return [word, ...pairs];
  }));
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
