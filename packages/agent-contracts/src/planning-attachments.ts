import { z } from "zod";
import { preflightJsonValue } from "./safety.js";
import { isoDateTimeSchema, resourceScopeSchema, sha256Schema, taskSessionIdSchema } from "@onepix/domain";
const identifier = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u);
export const planningAttachmentImportFailureCodeSchema = z.enum([
  "invalid_resource_grant", "invalid_import_input", "document_too_large",
  "invalid_display_name", "unsupported_document_type", "malformed_utf8",
  "binary_document", "empty_document", "invalid_subtitle_document",
  "document_chunk_failed", "document_too_many_chunks", "document_label_too_large",
  "document_id_conflict", "project_file_unavailable",
]);
export const planningAttachmentImportFailureSchema = z.object({
  schema_version: z.literal(1),
  code: planningAttachmentImportFailureCodeSchema,
}).strict();
export const planningAttachmentOwnerReferenceSchema = z.object({
  owner_id: identifier,
  owner_token: sha256Schema
}).strict();
export const planningAttachmentOwnerSchema = planningAttachmentOwnerReferenceSchema.extend({
  schema_version: z.literal(1),
  scope: resourceScopeSchema,
  workspace_digest: sha256Schema,
  task_session_id: taskSessionIdSchema.optional(),
  created_at: isoDateTimeSchema
}).strict();
export const planningAttachmentImportInputSchema = z.object({
  kind: z.enum(["file_picker", "project_file"]),
  request_digest: sha256Schema,
  source_node: identifier.optional(),
  source_scope: resourceScopeSchema.optional(),
  source_proof: sha256Schema.optional()
}).strict();
export const planningAttachmentChunkProofSchema = z.object({
  chunk_id: identifier,
  content_digest: sha256Schema,
  display_label: z.string().min(1).max(192).refine(value => new TextEncoder().encode(value).byteLength <= 192),
  byte_length: z.number().int().min(1).max(65_536)
}).strict();
export const planningAttachmentReceiptSchema = z.object({
  schema_version: z.literal(1),
  owner_id: identifier,
  operation_id: identifier,
  document_id: identifier,
  display_label: z.string().min(1).max(192).refine(value => new TextEncoder().encode(value).byteLength <= 192),
  scope: z.string().min(1).max(256),
  source_sha256: sha256Schema,
  import_input: planningAttachmentImportInputSchema,
  chunks: z.array(planningAttachmentChunkProofSchema).min(1).max(1_024),
  receipt_digest: sha256Schema
}).strict().refine(value => new Set(value.chunks.map(chunk => chunk.chunk_id)).size === value.chunks.length && value.chunks.every(chunk => chunk.chunk_id.startsWith(`${value.document_id}.chunk-`)), "Receipt requires unique original document chunks");
export type PlanningAttachmentOwnerV1 = z.infer<typeof planningAttachmentOwnerSchema>;
export type PlanningAttachmentOwnerReferenceV1 = z.infer<typeof planningAttachmentOwnerReferenceSchema>;
export type PlanningAttachmentReceiptV1 = z.infer<typeof planningAttachmentReceiptSchema>;
export type PlanningAttachmentChunkProofV1 = z.infer<typeof planningAttachmentChunkProofSchema>;

/** Host control requests may carry the owner token; never use this snapshot for model/history data. */
export function snapshotPlanningAttachmentHostInput(value: unknown, kind: "control" | "plan" = "control") {
  const result = preflightJsonValue(value, {
    maxArrayItems: kind === "plan" ? 128 : 32,
    maxDepth: 16,
    maxNodes: kind === "plan" ? 4096 : 128,
    maxObjectKeys: 64,
    maxSerializedBytes: kind === "plan" ? 524288 : 8192,
    maxStringBytes: kind === "plan" ? 524288 : 4096
  });
  if (!result.ok) throw Error("invalid_import_request");
  return result.value;
}
export type PlanningAttachmentImportInputV1 = z.infer<typeof planningAttachmentImportInputSchema>;
