import { z } from "zod";
import { relativeArtifactPathSchema } from "./artifact.js";
import { sha256Schema } from "./media-ref.js";
import { resourceAttachmentRefSchema } from "./resource-attachment.js";
import { resourceIdSchema, resourceRevisionRefSchema, sameResourceIdentity } from "./resources.js";

export const creationResourceSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("body") }).strict(),
  z.object({ kind: z.literal("knowledge_section"), section_id: resourceIdSchema }).strict(),
  z.object({ kind: z.literal("skill_file"), path: relativeArtifactPathSchema.max(1_024) }).strict(),
]);
const index = z.number().int().safe().nonnegative();
const sourceFields = { ref: resourceRevisionRefSchema, source: creationResourceSourceSchema };
const sourceMatches = (value: { ref: z.infer<typeof resourceRevisionRefSchema>; source: z.infer<typeof creationResourceSourceSchema> }) => value.source.kind === "body" || value.source.kind === "knowledge_section" && value.ref.kind === "knowledge" || value.source.kind === "skill_file" && value.ref.kind === "skill";
export const creationResourceReadRequestSchema = z.object({
  ...sourceFields, offset: index, limit: z.number().int().min(4).max(65_536),
}).strict().refine(sourceMatches, "Source selector must belong to the resource kind");

const sourceProofFields = {
  schema_version: z.literal(1), ...sourceFields,
  trial_id: z.string().min(1).max(128).regex(/^trial_[a-zA-Z0-9_-]+$/u).optional(),
  offset: index, total_bytes: index, next_offset: index.optional(),
  format: z.enum(["json", "text"]), attachment_ref: resourceAttachmentRefSchema.optional(),
  page_digest: sha256Schema, completeness: z.enum(["whole", "partial"]),
};
const sourceProofBaseSchema = z.object(sourceProofFields).strict();
function validateSourceProof(value: z.infer<typeof sourceProofBaseSchema>, context: z.RefinementCtx): void {
  const end = value.next_offset ?? value.total_bytes;
  if (!sourceMatches(value) || value.format !== (value.source.kind === "body" ? "json" : "text")) context.addIssue({ code: "custom", message: "Source kind and format must match the exact resource" });
  if (value.trial_id && (value.ref.kind !== "skill" || value.source.kind !== "skill_file")) context.addIssue({ code: "custom", message: "Only a Skill source page can carry trial guidance" });
  if (end < value.offset || end - value.offset > 65_536 || (value.next_offset !== undefined && (end <= value.offset || end >= value.total_bytes))) context.addIssue({ code: "custom", message: "Source proof must describe possible bounded byte progress" });
  if (value.completeness !== (value.offset === 0 && end === value.total_bytes ? "whole" : "partial")) context.addIssue({ code: "custom", message: "Only a page covering the entire source is whole" });
  if (value.attachment_ref && (value.source.kind === "body" || !sameResourceIdentity(value.attachment_ref.owner, value.ref) || value.attachment_ref.byte_length !== value.total_bytes)) context.addIssue({ code: "custom", message: "Attachment must pin this resource's complete text source" });
}

/** Text-free claim for one page; content digests and authority require independent host verification. */
export const creationResourceSourceProofSchema = sourceProofBaseSchema.superRefine(validateSourceProof);

/** Proof of exactly one UTF-8 page supplied to a caller, without adoption or invocation authority. */
export const creationResourceSourcePageSchema = z.object({
  ...sourceProofFields, text: z.string().max(65_536),
}).strict().superRefine((value, context) => {
  validateSourceProof(value, context);
  const length = new TextEncoder().encode(value.text).byteLength, end = value.offset + length;
  if (length > 65_536 || !Number.isSafeInteger(end) || end > value.total_bytes || value.next_offset !== (end < value.total_bytes ? end : undefined) || (end < value.total_bytes && length === 0)) context.addIssue({ code: "custom", message: "Source page must expose exact UTF-8 progress" });
  if (value.completeness !== (value.offset === 0 && end === value.total_bytes ? "whole" : "partial")) context.addIssue({ code: "custom", message: "Only a page covering the entire source is whole" });
});
export type CreationResourceSource = z.infer<typeof creationResourceSourceSchema>;
export type CreationResourceReadRequest = z.infer<typeof creationResourceReadRequestSchema>;
export type CreationResourceSourcePage = z.infer<typeof creationResourceSourcePageSchema>;
export type CreationResourceSourceProof = z.infer<typeof creationResourceSourceProofSchema>;
