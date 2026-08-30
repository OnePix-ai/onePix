import {
  libraryActorSchema,
  libraryAuditActionSchema,
  libraryAuditEventSchema,
  libraryAuditResultSchema,
  libraryOriginSchema,
  libraryScopeSchema,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedMemoryRecordSchema,
  managedSkillRecordSchema,
  pendingLibraryApprovalSummarySchema,
  type LibraryMutationResultV1,
  type LibraryScopeV1,
  type ManagedLibraryRecordV1,
  type PendingLibraryApprovalSummaryV1,
} from "@onepix/library-management";
import { contractVersionSchema, skillReferenceSchema } from "@onepix/domain";
import { skillManifestSchema } from "@onepix/skills";
import { z } from "zod";

export const libraryRecordIdSchema = managedMemoryRecordSchema.shape.id;
export const libraryApprovalIdSchema = z.string().regex(
  /^[a-z][a-z0-9._-]{0,127}$/u,
);
export const libraryUtilityRequestIdSchema = z.string().regex(
  /^library_request_[a-z0-9]{26}$/u,
);

export const rendererLibraryKindSchema = z.enum([
  "knowledge",
  "memory",
  "skill",
]);
export const rendererLibraryStatusSchema = z.enum([
  "active",
  "disabled",
  "draft",
  "invalid",
]);
export const rendererLibraryValidationIssueSchema = z.enum([
  "skill.active_duplicate_identity",
  "skill.invalid_manifest",
  "skill.invalid_retrieval_scope",
  "skill.unknown_pipeline",
  "skill.unknown_tool",
]);

export const rendererLibraryListQuerySchema = z.object({
  kind: rendererLibraryKindSchema,
  limit: z.number().int().safe().min(1).max(100),
  offset: z.number().int().safe().nonnegative(),
  origin: libraryOriginSchema.optional(),
  scope: libraryScopeSchema.optional(),
  search: z.string().trim().min(1).max(256).optional(),
  status: rendererLibraryStatusSchema.optional(),
}).strict();

const rendererLibraryVersionSchema = contractVersionSchema.max(64);
const rendererPackagedReferenceSchema = z.object({
  id: libraryRecordIdSchema,
  version: rendererLibraryVersionSchema,
}).strict();
const rendererSkillReferenceSchema = skillReferenceSchema.safeExtend({
  version: rendererLibraryVersionSchema,
});

const rendererMemoryDraftSchema = z.object({
  content: managedMemoryRecordSchema.shape.content,
  kind: z.literal("memory"),
  name: managedMemoryRecordSchema.shape.name,
  scope: libraryScopeSchema,
}).strict();

const rendererKnowledgeCollectionDraftSchema = z.object({
  description: managedKnowledgeCollectionSchema.shape.description,
  display_name: managedKnowledgeCollectionSchema.shape.display_name,
  kind: z.literal("knowledge-collection"),
  packaged_ref: rendererPackagedReferenceSchema.optional(),
  scope: libraryScopeSchema,
  version: rendererLibraryVersionSchema,
}).strict();

const rendererKnowledgeDocumentDraftSchema = z.object({
  collection_id: managedKnowledgeDocumentSchema.shape.collection_id,
  content: managedKnowledgeDocumentSchema.shape.content,
  display_name: managedKnowledgeDocumentSchema.shape.display_name,
  kind: z.literal("knowledge-document"),
  scope: libraryScopeSchema,
}).strict();

const rendererSkillDraftSchema = z.object({
  kind: z.literal("skill"),
  manifest: skillManifestSchema,
  packaged_ref: rendererPackagedReferenceSchema.optional(),
  scope: libraryScopeSchema,
}).strict();

export const rendererLibraryDraftSchema = z.discriminatedUnion("kind", [
  rendererMemoryDraftSchema,
  rendererKnowledgeCollectionDraftSchema,
  rendererKnowledgeDocumentDraftSchema,
  rendererSkillDraftSchema,
]);

const mutationFields = {
  expected_revision: z.number().int().safe().nonnegative().nullable(),
  record_id: libraryRecordIdSchema,
  schema_version: z.literal(1),
};

export const rendererLibraryMutationRequestSchema = z.discriminatedUnion(
  "operation",
  [
    z.object({
      ...mutationFields,
      operation: z.literal("upsert"),
      record: rendererLibraryDraftSchema,
    }).strict(),
    z.object({ ...mutationFields, operation: z.literal("activate") }).strict(),
    z.object({ ...mutationFields, operation: z.literal("delete") }).strict(),
    z.object({ ...mutationFields, operation: z.literal("disable") }).strict(),
    z.object({ ...mutationFields, operation: z.literal("restore") }).strict(),
  ],
);

const rendererManagedKnowledgeCollectionSchema = managedKnowledgeCollectionSchema
  .safeExtend({
    packaged_ref: rendererPackagedReferenceSchema.optional(),
    version: rendererLibraryVersionSchema,
  });

const rendererManagedSkillRecordSchema = managedSkillRecordSchema.safeExtend({
  packaged_ref: rendererPackagedReferenceSchema.optional(),
  validation_issues: z.array(rendererLibraryValidationIssueSchema).max(64),
});

export const rendererManagedLibraryRecordSchema: z.ZodType<ManagedLibraryRecordV1> =
  z.discriminatedUnion("kind", [
    managedMemoryRecordSchema,
    rendererManagedKnowledgeCollectionSchema,
    managedKnowledgeDocumentSchema,
    rendererManagedSkillRecordSchema,
  ]);

export const rendererLibrarySummarySchema = z.object({
  display_name: z.string().trim().min(1).max(192),
  id: libraryRecordIdSchema,
  kind: z.enum(["knowledge-collection", "knowledge-document", "memory", "skill"]),
  origin: libraryOriginSchema,
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  scope: libraryScopeSchema,
  status: rendererLibraryStatusSchema,
  skill_reference: rendererSkillReferenceSchema.optional(),
  updated_at: managedMemoryRecordSchema.shape.updated_at,
  version: rendererLibraryVersionSchema.optional(),
}).strict().superRefine((summary, context) => {
  if (summary.kind === "skill") {
    if (summary.version === undefined) {
      context.addIssue({
        code: "custom",
        message: "Skill summaries require a version",
        path: ["version"],
      });
    }
    if (summary.skill_reference === undefined) {
      context.addIssue({
        code: "custom",
        message: "Skill summaries require an executable Skill reference",
        path: ["skill_reference"],
      });
    }
    if (
      summary.version !== undefined &&
      summary.skill_reference !== undefined &&
      summary.version !== summary.skill_reference.version
    ) {
      context.addIssue({
        code: "custom",
        message: "Skill summary version must match its executable Skill reference",
        path: ["skill_reference", "version"],
      });
    }
  } else if (summary.skill_reference !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Only Skill summaries may expose an executable Skill reference",
      path: ["skill_reference"],
    });
  }
});

export const rendererLibraryAuditSchema = z.object({
  action: libraryAuditActionSchema,
  actor: libraryActorSchema,
  previous_digest: libraryAuditEventSchema.shape.previous_digest,
  result: libraryAuditResultSchema,
  resulting_digest: libraryAuditEventSchema.shape.resulting_digest,
  schema_version: z.literal(1),
  timestamp: libraryAuditEventSchema.shape.timestamp,
}).strict();

export const rendererPendingLibraryApprovalSchema: z.ZodType<PendingLibraryApprovalSummaryV1> =
  pendingLibraryApprovalSummarySchema;

export const rendererLibraryPageSchema = z.object({
  items: z.array(rendererLibrarySummarySchema).max(100),
  schema_version: z.literal(1),
  total: z.number().int().safe().nonnegative(),
}).strict();

export const rendererLibraryDetailSchema = z.object({
  audit: z.array(rendererLibraryAuditSchema).max(200),
  record: rendererManagedLibraryRecordSchema,
  schema_version: z.literal(1),
}).strict();

export const rendererLibraryMutationResultSchema: z.ZodType<LibraryMutationResultV1> =
  z.discriminatedUnion("status", [
    z.object({
      record: rendererManagedLibraryRecordSchema.nullable(),
      schema_version: z.literal(1),
      status: z.literal("applied"),
    }).strict(),
    z.object({
      approval_id: libraryApprovalIdSchema,
      expires_at: managedMemoryRecordSchema.shape.updated_at,
      schema_version: z.literal(1),
      status: z.literal("approval_required"),
    }).strict(),
    z.object({
      current: rendererManagedLibraryRecordSchema.nullable(),
      schema_version: z.literal(1),
      status: z.literal("conflict"),
    }).strict(),
    z.object({
      issues: z.array(rendererLibraryValidationIssueSchema).max(64),
      record: rendererManagedSkillRecordSchema,
      schema_version: z.literal(1),
      status: z.literal("invalid"),
    }).strict(),
  ]);

export const rendererLibraryDeniedSchema = z.object({
  denied: z.literal(true),
}).strict();

export const libraryUtilityErrorCodeSchema = z.enum([
  "APPROVAL_FAILED",
  "INPUT_INVALID",
  "NOT_FOUND",
  "STORAGE_FAILED",
  "TASK_CANCELLED",
  "TASK_INTERRUPTED",
]);
export const libraryUtilityErrorSchema = z.object({
  code: libraryUtilityErrorCodeSchema,
  retryable: z.boolean(),
}).strict();
export const libraryUtilityOperationSchema = z.enum([
  "approve",
  "deny",
  "get",
  "history",
  "list",
  "mutate",
  "pending",
]);

const utilityEnvelope = {
  request_id: libraryUtilityRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

export const libraryUtilityCommandSchema = z.discriminatedUnion("type", [
  z.object({
    ...utilityEnvelope,
    query: rendererLibraryListQuerySchema,
    type: z.literal("library.list"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    record_id: libraryRecordIdSchema,
    type: z.literal("library.get"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: rendererLibraryMutationRequestSchema,
    type: z.literal("library.mutate"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    approval_id: libraryApprovalIdSchema,
    type: z.literal("library.approve"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    approval_id: libraryApprovalIdSchema,
    type: z.literal("library.deny"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    record_id: libraryRecordIdSchema,
    type: z.literal("library.history"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    type: z.literal("library.pending"),
  }).strict(),
]);

export const libraryUtilityEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...utilityEnvelope,
    page: rendererLibraryPageSchema,
    type: z.literal("library.listed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    detail: rendererLibraryDetailSchema,
    type: z.literal("library.got"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    result: rendererLibraryMutationResultSchema,
    type: z.literal("library.mutated"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    result: rendererLibraryMutationResultSchema,
    type: z.literal("library.approved"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    result: rendererLibraryDeniedSchema,
    type: z.literal("library.denied"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    audit: z.array(rendererLibraryAuditSchema).max(200),
    type: z.literal("library.history-listed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    approvals: z.array(rendererPendingLibraryApprovalSchema).max(100),
    type: z.literal("library.pending-listed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    error: libraryUtilityErrorSchema,
    operation: libraryUtilityOperationSchema,
    type: z.literal("library.failed"),
  }).strict(),
]);

export interface RendererLibraryListQueryV1 {
  readonly kind: "knowledge" | "memory" | "skill";
  readonly limit: number;
  readonly offset: number;
  readonly origin?: "agent-created" | "human-created" | "packaged";
  readonly scope?: LibraryScopeV1;
  readonly search?: string;
  readonly status?: "active" | "disabled" | "draft" | "invalid";
}

export type RendererLibrarySummaryV1 = z.infer<typeof rendererLibrarySummarySchema>;

export interface RendererLibraryPageV1 {
  readonly items: readonly RendererLibrarySummaryV1[];
  readonly schema_version: 1;
  readonly total: number;
}

export type RendererLibraryAuditV1 = z.infer<typeof rendererLibraryAuditSchema>;
export type RendererPendingLibraryApprovalV1 = z.infer<
  typeof rendererPendingLibraryApprovalSchema
>;

export interface RendererLibraryDetailV1 {
  readonly audit: readonly RendererLibraryAuditV1[];
  readonly record: ManagedLibraryRecordV1;
  readonly schema_version: 1;
}

export type RendererLibraryDraftV1 = z.infer<typeof rendererLibraryDraftSchema>;
export type RendererLibraryMutationRequestV1 = z.infer<
  typeof rendererLibraryMutationRequestSchema
>;
export type LibraryUtilityErrorV1 = z.infer<typeof libraryUtilityErrorSchema>;
export type LibraryUtilityOperation = z.infer<typeof libraryUtilityOperationSchema>;

export type { LibraryMutationResultV1 } from "@onepix/library-management";
