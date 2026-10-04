import { z } from "zod";
import { isoDateTimeSchema, taskIdSchema } from "./ids.js";
import { resourceRefSchema, sha256Schema } from "./media-ref.js";
import { resourceIdSchema, resourceRevisionRefSchema, resourceScopeSchema } from "./resources.js";
const text = (limit: number, min = 0) => z.string().min(min).max(limit).refine(value => new TextEncoder().encode(value).byteLength <= limit);
const url = z.url().max(4_096).refine(value => ["https:", "http:"].includes(new URL(value).protocol));
const relativePath = text(1_024, 1).refine(path => !path.includes("\\") && !path.includes("\0") && !/^(?:\/|[a-z]:)/iu.test(path) && path.split("/").every(part => part !== "" && part !== "." && part !== ".."));
export const knowledgeOriginSchema = z.discriminatedUnion("kind", [z.object({
  kind: z.literal("imported_file"),
  display_name: text(192, 1).refine(value => !/[\\/\p{Cc}]/u.test(value))
}).strict(), z.object({
  kind: z.literal("url"),
  url
}).strict(), z.object({
  kind: z.literal("file"),
  scope: resourceScopeSchema,
  relative_path: relativePath
}).strict(), z.object({
  kind: z.literal("media"),
  scope: resourceScopeSchema,
  resource: resourceRefSchema
}).strict(), z.object({
  kind: z.literal("authored"),
  description: text(2_048, 1)
}).strict()]);
export const knowledgeUsageSchema = z.discriminatedUnion("state", [z.object({
  state: z.literal("unknown")
}).strict(), z.object({
  state: z.literal("restricted"),
  notes: text(2_048, 1)
}).strict(), z.object({
  state: z.literal("license_reference"),
  reference_url: url,
  notes: text(2_048)
}).strict()]);
const excerptFields = {
  content_digest: sha256Schema,
  offset: z.number().int().safe().nonnegative(),
  byte_length: z.number().int().min(1).max(4_096),
  quote: text(4_096, 1)
};
export const knowledgeEvidenceSourceSchema = z.discriminatedUnion("kind", [z.object({
  kind: z.literal("source_excerpt"),
  ...excerptFields
}).strict(), z.object({
  kind: z.literal("knowledge_section"),
  ref: resourceRevisionRefSchema.refine(ref => ref.kind === "knowledge"),
  section_id: resourceIdSchema,
  ...excerptFields
}).strict()]).refine(value => new TextEncoder().encode(value.quote).byteLength === value.byte_length && Number.isSafeInteger(value.offset + value.byte_length), "Evidence must name an exact bounded UTF-8 byte range");
export const knowledgeConclusionSchema = z.enum(["supported", "contradicted", "inconclusive"]);
const assessmentSchema = z.object({
  id: resourceIdSchema,
  claim: text(2_048, 1),
  conclusion: knowledgeConclusionSchema,
  rationale: text(2_048, 1),
  sources: z.array(knowledgeEvidenceSourceSchema).min(1).max(8)
}).strict();
export const knowledgeHumanReviewRefSchema = z.object({
  assessment_id: resourceIdSchema,
  task_id: taskIdSchema,
  event_id: text(256, 1),
  digest: sha256Schema,
  scope: resourceScopeSchema,
  subject_digest: sha256Schema,
  conclusion: knowledgeConclusionSchema
}).strict();
/** Assessments are authored judgments. Only a resolved original user event establishes human review. */
export const knowledgeEvidenceSchema = z.object({
  authority: z.object({
    level: z.enum(["unassessed", "primary", "secondary", "commentary"]),
    rationale: text(2_048)
  }).strict().refine(value => value.level === "unassessed" || value.rationale.trim().length > 0, "Source authority assessment requires a rationale"),
  inference: z.object({
    rationale: text(2_048, 1),
    sources: z.array(knowledgeEvidenceSourceSchema).min(1).max(8)
  }).strict().nullable(),
  assessments: z.array(assessmentSchema).max(16),
  human_reviews: z.array(knowledgeHumanReviewRefSchema).max(16)
}).strict().superRefine((value, ctx) => {
  const assessments = new Set(value.assessments.map(entry => entry.id));
  if (assessments.size !== value.assessments.length || new Set(value.human_reviews.map(entry => entry.assessment_id)).size !== value.human_reviews.length) ctx.addIssue({
    code: "custom",
    message: "Assessment and current human-review identities must be unique"
  });
  if (value.human_reviews.some(entry => !assessments.has(entry.assessment_id))) ctx.addIssue({
    code: "custom",
    message: "Human review must name an existing assessment"
  });
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 65_536) ctx.addIssue({
    code: "custom",
    message: "Knowledge evidence exceeds its 64 KiB boundary"
  });
});
export type KnowledgeEvidenceSource = z.infer<typeof knowledgeEvidenceSourceSchema>;
export type KnowledgeHumanReviewRef = z.infer<typeof knowledgeHumanReviewRefSchema>;
export const knowledgeInterpretationSchema = z.enum(["source_material", "inference"]);
export const knowledgeSourceMetadataSchema = z.object({
  source_digest: sha256Schema,
  origin: knowledgeOriginSchema,
  usage: knowledgeUsageSchema,
  interpretation: knowledgeInterpretationSchema,
  evidence: knowledgeEvidenceSchema,
  captured_at: isoDateTimeSchema,
  attribution: text(2_048)
}).strict().refine(value => value.interpretation === "inference" === (value.evidence.inference !== null), "Inference requires its actual rationale and evidence");
