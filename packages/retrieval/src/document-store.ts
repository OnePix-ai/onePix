import {
  preflightSafeJsonValue,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import type { OnePixErrorRecord } from "@onepix/domain";
import { onePixErrorRecordSchema, taskIdSchema, type TaskId } from "@onepix/domain";
import { z } from "zod";

export const MAX_RETRIEVAL_DOCUMENT_BYTES = 65_536;
export const MAX_RETRIEVAL_DOCUMENT_LABEL_BYTES = 192;
export const MAX_DOCUMENT_QUERY_LIMIT = 64;
export const MAX_DOCUMENT_QUERY_SCOPES = 32;

const globalIdPattern = /^[a-z][a-z0-9._-]{0,127}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

const documentSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 64,
  maxDepth: 16,
  maxNodes: 256,
  maxObjectKeys: 16,
  maxSerializedBytes: MAX_RETRIEVAL_DOCUMENT_BYTES,
  maxStringBytes: MAX_RETRIEVAL_DOCUMENT_BYTES,
};

const querySafetyOptions: JsonPreflightOptions = {
  maxArrayItems: MAX_DOCUMENT_QUERY_SCOPES,
  maxDepth: 8,
  maxNodes: 128,
  maxObjectKeys: 8,
  maxSerializedBytes: 16_384,
  maxStringBytes: 1_024,
};

const scalarSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 0,
  maxDepth: 1,
  maxNodes: 2,
  maxObjectKeys: 0,
  maxSerializedBytes: 512,
  maxStringBytes: 256,
};

const retrievalInputError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "INPUT_INVALID",
  message: "Invalid retrieval input",
  retryable: false,
}));

export type DocumentId = string;
export type Sha256 = string;
export type DocumentScopeV1 =
  | `run:${TaskId}`
  | `project:${string}`
  | `user:${string}`
  | `episodic:${string}`
  | `artifact:${string}`;

export interface DocumentListQueryV1 {
  readonly limit: number;
  readonly scopes: readonly DocumentScopeV1[];
}

export interface RetrievalDocumentV1 {
  readonly content: string;
  readonly content_sha256: Sha256;
  readonly display_label?: string;
  readonly document_id?: DocumentId;
  readonly id: DocumentId;
  readonly schema_version: 1;
  readonly scope: DocumentScopeV1;
  readonly source_sha256?: Sha256;
}

export interface DocumentStore {
  put(document: RetrievalDocumentV1): Promise<void>;
  get(id: string): Promise<RetrievalDocumentV1 | undefined>;
  list(query: DocumentListQueryV1): Promise<readonly RetrievalDocumentV1[]>;
  delete(id: string): Promise<boolean>;
  clearScope(scope: DocumentScopeV1): Promise<number>;
}

const documentIdSchema = z.string().regex(globalIdPattern);
const sha256Schema = z.string().regex(sha256Pattern);
export const documentScopeSchema = z.string().refine((value) => {
  const separator = value.indexOf(":");
  if (separator <= 0) return false;
  const kind = value.slice(0, separator);
  const payload = value.slice(separator + 1);
  if (kind === "run") return taskIdSchema.safeParse(payload).success;
  if (kind === "artifact") return sha256Pattern.test(payload);
  return ["project", "user", "episodic"].includes(kind) && globalIdPattern.test(payload);
}, "Invalid document scope") as z.ZodType<DocumentScopeV1>;

const documentListQuerySchema = z.object({
  limit: z.number().int().min(1).max(MAX_DOCUMENT_QUERY_LIMIT),
  scopes: z.array(documentScopeSchema).min(1).max(MAX_DOCUMENT_QUERY_SCOPES),
}).strict().refine(query => new Set(query.scopes).size === query.scopes.length, "Document query scopes must be unique");

const retrievalDocumentSchema = z
  .object({
    content: z.string(),
    content_sha256: sha256Schema,
    display_label: z.string().min(1).superRefine((value, context) => {
      if (new TextEncoder().encode(value).byteLength > MAX_RETRIEVAL_DOCUMENT_LABEL_BYTES) {
        context.addIssue({ code: "custom", message: "Document label is too large" });
      }
    }).optional(),
    document_id: documentIdSchema.optional(),
    id: documentIdSchema,
    schema_version: z.literal(1),
    scope: documentScopeSchema,
    source_sha256: sha256Schema.optional(),
  })
  .strict()
  .superRefine((document, context) => {
    const metadata = [
      document.display_label,
      document.document_id,
      document.source_sha256,
    ];
    const metadataCount = metadata.filter((value) => value !== undefined).length;
    if (metadataCount !== 0 && metadataCount !== metadata.length) {
      context.addIssue({ code: "custom", message: "Document import metadata is incomplete" });
      return;
    }
    if (
      document.document_id !== undefined
    ) {
      const prefix = `${document.document_id}.chunk-`;
      const suffix = document.id.startsWith(prefix) ? document.id.slice(prefix.length) : "";
      if (!/^\d{4}$/u.test(suffix)) {
        context.addIssue({ code: "custom", message: "Document chunk identity is invalid" });
      }
    }
  }) as z.ZodType<RetrievalDocumentV1>;

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

function snapshotWithSchema<T>(
  value: unknown,
  schema: z.ZodType<T>,
  options: JsonPreflightOptions,
): T {
  const snapshot = preflightSafeJsonValue(value, options);
  if (!snapshot.ok) throw retrievalInputError;
  const parsed = schema.safeParse(snapshot.value);
  if (!parsed.success) throw retrievalInputError;
  return deepFreeze(parsed.data);
}

export function snapshotRetrievalDocumentInput(value: unknown): RetrievalDocumentV1 {
  return snapshotWithSchema(value, retrievalDocumentSchema, documentSafetyOptions);
}

export function snapshotDocumentListQueryInput(value: unknown): DocumentListQueryV1 {
  return snapshotWithSchema(value, documentListQuerySchema, querySafetyOptions);
}

export function snapshotDocumentIdInput(value: unknown): string {
  return snapshotWithSchema(value, documentIdSchema, scalarSafetyOptions);
}

export function snapshotDocumentScopeInput(value: unknown): DocumentScopeV1 {
  return snapshotWithSchema(value, documentScopeSchema, scalarSafetyOptions);
}

export function retrievalBoundaryError(): OnePixErrorRecord {
  return retrievalInputError;
}

export async function sha256Utf8(content: string): Promise<Sha256> {
  if (typeof content !== "string") throw retrievalInputError;
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    throw retrievalInputError;
  }
}
