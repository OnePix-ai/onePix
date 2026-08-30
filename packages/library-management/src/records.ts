import {
  preflightSafeJsonValue,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import {
  contractVersionSchema,
  isoDateTimeSchema,
  projectIdSchema,
  sha256Schema,
} from "@onepix/domain";
import {
  compiledSkillBundleV2Schema,
  skillManifestSchema,
} from "@onepix/skills";
import { z } from "zod";

const textEncoder = new TextEncoder();

function utf8ByteLimit(maximum: number): (value: string, context: z.RefinementCtx) => void {
  return (value, context) => {
    if (textEncoder.encode(value).byteLength > maximum) {
      context.addIssue({ code: "custom", message: "Text exceeds UTF-8 byte limit" });
    }
  };
}

export const libraryActorSchema = z.enum(["agent", "human", "system"]);
export const libraryOriginSchema = z.enum(["agent-created", "human-created", "packaged"]);
export const libraryScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

export type LibraryActor = z.infer<typeof libraryActorSchema>;
export type LibraryOrigin = z.infer<typeof libraryOriginSchema>;
export type LibraryScopeV1 = z.infer<typeof libraryScopeSchema>;

const managedFields = {
  created_at: isoDateTimeSchema,
  id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  origin: libraryOriginSchema,
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  scope: libraryScopeSchema,
  updated_at: isoDateTimeSchema,
};

export const managedMemoryRecordSchema = z.object({
  ...managedFields,
  content: z.string().trim().min(1).max(32_768).superRefine(utf8ByteLimit(32_768)),
  kind: z.literal("memory"),
  name: z.string().trim().min(1).max(128).superRefine(utf8ByteLimit(128)),
  status: z.enum(["active", "disabled"]),
}).strict();

export const managedKnowledgeCollectionSchema = z.object({
  ...managedFields,
  description: z.string().trim().max(1_024).superRefine(utf8ByteLimit(1_024)),
  display_name: z.string().trim().min(1).max(128).superRefine(utf8ByteLimit(128)),
  kind: z.literal("knowledge-collection"),
  packaged_ref: z.object({ id: z.string(), version: contractVersionSchema }).strict().optional(),
  status: z.enum(["active", "disabled"]),
  version: contractVersionSchema,
}).strict();

export const managedKnowledgeDocumentSchema = z.object({
  ...managedFields,
  collection_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  content: z.string().trim().min(1).max(262_144).superRefine(utf8ByteLimit(262_144)),
  display_name: z.string().trim().min(1).max(192).superRefine(utf8ByteLimit(192)),
  kind: z.literal("knowledge-document"),
  status: z.enum(["active", "disabled"]),
}).strict();

export const skillDefinitionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manifest-v1"), manifest: skillManifestSchema }).strict(),
  z.object({ bundle: compiledSkillBundleV2Schema, kind: z.literal("bundle-v2") }).strict(),
]);

export const managedSkillRecordSchema = z.object({
  ...managedFields,
  definition: skillDefinitionSchema,
  kind: z.literal("skill"),
  packaged_ref: z.object({ id: z.string(), version: contractVersionSchema }).strict().optional(),
  status: z.enum(["active", "disabled", "draft", "invalid"]),
  validation_issues: z.array(z.string().min(1).max(256).superRefine(utf8ByteLimit(256))).max(64),
}).strict().superRefine((record, context) => {
  if (record.status === "active" && record.validation_issues.length > 0) {
    context.addIssue({
      code: "custom",
      message: "Active Skills cannot have validation issues",
      path: ["validation_issues"],
    });
  }
});

export const managedLibraryRecordSchema = z.discriminatedUnion("kind", [
  managedMemoryRecordSchema,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedSkillRecordSchema,
]);

export type ManagedMemoryRecordV1 = z.infer<typeof managedMemoryRecordSchema>;
export type ManagedKnowledgeCollectionV1 = z.infer<typeof managedKnowledgeCollectionSchema>;
export type ManagedKnowledgeDocumentV1 = z.infer<typeof managedKnowledgeDocumentSchema>;
export type ManagedSkillRecordV2 = z.infer<typeof managedSkillRecordSchema>;
export type ManagedLibraryRecordV1 = z.infer<typeof managedLibraryRecordSchema>;

export type LibraryMutationOperation = "activate" | "delete" | "disable" | "restore" | "upsert";

export interface PendingLibraryApprovalSummaryV1 {
  readonly actor: "agent";
  readonly approval_id: string;
  readonly created_at: string;
  readonly expected_revision: number | null;
  readonly expires_at: string;
  readonly operation: LibraryMutationOperation;
  readonly record_id: string;
  readonly schema_version: 1;
}

export interface LibraryMutationCommandV1 {
  readonly actor: "agent" | "human" | "system";
  readonly approval_id?: string;
  readonly expected_revision: number | null;
  readonly operation: LibraryMutationOperation;
  readonly record?: ManagedLibraryRecordV1;
  readonly record_id: string;
  readonly schema_version: 1;
}

export type LibraryMutationResultV1 =
  | { readonly schema_version: 1; readonly status: "applied"; readonly record: ManagedLibraryRecordV1 | null }
  | { readonly approval_id: string; readonly expires_at: string; readonly schema_version: 1; readonly status: "approval_required" }
  | { readonly current: ManagedLibraryRecordV1 | null; readonly schema_version: 1; readonly status: "conflict" }
  | { readonly issues: readonly string[]; readonly record: ManagedLibraryRecordV1; readonly schema_version: 1; readonly status: "invalid" };

export const libraryMutationOperationSchema = z.enum(["activate", "delete", "disable", "restore", "upsert"]);
export const pendingLibraryApprovalSummarySchema: z.ZodType<PendingLibraryApprovalSummaryV1> =
  z.object({
    actor: z.literal("agent"),
    approval_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
    created_at: isoDateTimeSchema,
    expected_revision: z.number().int().safe().nonnegative().nullable(),
    expires_at: isoDateTimeSchema,
    operation: libraryMutationOperationSchema,
    record_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
    schema_version: z.literal(1),
  }).strict();
export const libraryMutationCommandSchema = z.object({
  actor: libraryActorSchema,
  approval_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u).optional(),
  expected_revision: z.number().int().safe().nonnegative().nullable(),
  operation: libraryMutationOperationSchema,
  record: managedLibraryRecordSchema.optional(),
  record_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  schema_version: z.literal(1),
}).strict().superRefine((command, context) => {
  if (command.record !== undefined && command.record.id !== command.record_id) {
    context.addIssue({ code: "custom", message: "Command record ID must match record_id", path: ["record_id"] });
  }
  if (command.operation === "upsert" && command.record === undefined) {
    context.addIssue({ code: "custom", message: "Upsert requires a record", path: ["record"] });
  }
}) as unknown as z.ZodType<LibraryMutationCommandV1>;

export const libraryMutationResultSchema: z.ZodType<LibraryMutationResultV1> = z.discriminatedUnion("status", [
  z.object({ schema_version: z.literal(1), status: z.literal("applied"), record: managedLibraryRecordSchema.nullable() }).strict(),
  z.object({ approval_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u), expires_at: isoDateTimeSchema, schema_version: z.literal(1), status: z.literal("approval_required") }).strict(),
  z.object({ current: managedLibraryRecordSchema.nullable(), schema_version: z.literal(1), status: z.literal("conflict") }).strict(),
  z.object({ issues: z.array(z.string().min(1).max(256)).max(64), record: managedLibraryRecordSchema, schema_version: z.literal(1), status: z.literal("invalid") }).strict(),
]);

export const libraryAuditActionSchema = libraryMutationOperationSchema;
export const libraryAuditResultSchema = z.enum([
  "applied",
  "approval-required",
  "conflict",
  "denied",
  "invalid",
  "materialization-failed",
]);
export const libraryAuditEventSchema = z.object({
  action: libraryAuditActionSchema,
  actor: libraryActorSchema,
  event_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  previous_digest: sha256Schema.nullable(),
  record_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  result: libraryAuditResultSchema,
  resulting_digest: sha256Schema.nullable(),
  schema_version: z.literal(1),
  timestamp: isoDateTimeSchema,
}).strict().superRefine((event, context) => {
  if (event.action === "delete" && event.result !== "denied" && event.resulting_digest !== null) {
    context.addIssue({
      code: "custom",
      message: "Delete audit events cannot have a resulting digest",
      path: ["resulting_digest"],
    });
  }
  if (event.result === "denied" && event.previous_digest !== event.resulting_digest) {
    context.addIssue({
      code: "custom",
      message: "Denied audit events must preserve the digest",
      path: ["resulting_digest"],
    });
  }
});

export type LibraryAuditAction = z.infer<typeof libraryAuditActionSchema>;
export type LibraryAuditResult = z.infer<typeof libraryAuditResultSchema>;
export type LibraryAuditEventV1 = z.infer<typeof libraryAuditEventSchema>;

export class LibraryInputError extends Error {
  constructor() {
    super("Invalid library input");
    this.name = "LibraryInputError";
  }
}

const recordSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 8_192,
  maxDepth: 192,
  maxNodes: 32_768,
  maxObjectKeys: 1_024,
  maxSerializedBytes: 1_048_576,
  maxStringBytes: 786_432,
};

const auditSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 0,
  maxDepth: 8,
  maxNodes: 32,
  maxObjectKeys: 16,
  maxSerializedBytes: 16_384,
  maxStringBytes: 1_024,
};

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
  if (!snapshot.ok) throw new LibraryInputError();
  const parsed = schema.safeParse(snapshot.value);
  if (!parsed.success) throw new LibraryInputError();
  return deepFreeze(parsed.data);
}

export function snapshotManagedLibraryRecordInput(value: unknown): ManagedLibraryRecordV1 {
  return snapshotWithSchema(value, managedLibraryRecordSchema, recordSafetyOptions);
}

export function snapshotLocalLibraryRecordInput(value: unknown): ManagedLibraryRecordV1 {
  const record = snapshotManagedLibraryRecordInput(value);
  if (record.origin === "packaged") throw new LibraryInputError();
  return record;
}

export function snapshotPackagedLibraryRecordInput(value: unknown): ManagedLibraryRecordV1 {
  const record = snapshotManagedLibraryRecordInput(value);
  if (record.origin !== "packaged") throw new LibraryInputError();
  return record;
}

export function snapshotLibraryMutationCommandInput(value: unknown): LibraryMutationCommandV1 {
  return snapshotWithSchema(value, libraryMutationCommandSchema, recordSafetyOptions);
}

export function snapshotLibraryMutationResultInput(value: unknown): LibraryMutationResultV1 {
  return snapshotWithSchema(value, libraryMutationResultSchema, recordSafetyOptions);
}

export function snapshotLibraryAuditEventInput(value: unknown): LibraryAuditEventV1 {
  return snapshotWithSchema(value, libraryAuditEventSchema, auditSafetyOptions);
}

export function snapshotPendingLibraryApprovalSummaryInput(
  value: unknown,
): PendingLibraryApprovalSummaryV1 {
  return snapshotWithSchema(value, pendingLibraryApprovalSummarySchema, auditSafetyOptions);
}
