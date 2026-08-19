import { z } from "zod";

import { isoDateTimeSchema } from "./ids.js";
import { templateBundleRefSchema } from "./media-ref.js";

const revisionSchema = z.number().int().safe().nonnegative();
const colorSchema = z.string().regex(/^#[0-9A-F]{6}$/u);
const safeNameSchema = z.string().trim().min(1).max(128)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/u.test(value));
const safeDescriptionSchema = z.string().trim().max(500)
  .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const explanationSchema = z.string().trim().min(1).max(1_000)
  .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));

export const renderStyleIdSchema = z.string().regex(
  /^render_style_[a-z0-9]{26}$/u,
);

export const renderStyleTokensSchema = z.object({
  accent: colorSchema,
  ink: colorSchema,
  muted: colorSchema,
  surface: colorSchema,
  title_size_px: z.number().int().safe().min(24).max(160),
}).strict();

export const renderStyleCreateInputSchema = z.object({
  base_bundle: templateBundleRefSchema,
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  tokens: renderStyleTokensSchema,
}).strict();

export const renderStyleUpdateInputSchema = z.object({
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  expected_revision: revisionSchema,
  render_style_id: renderStyleIdSchema,
  tokens: renderStyleTokensSchema,
}).strict();

export const renderStyleRemoveInputSchema = z.object({
  expected_revision: revisionSchema,
  render_style_id: renderStyleIdSchema,
}).strict();

export const renderStyleRecordSchema = z.object({
  base_bundle: templateBundleRefSchema,
  bundle: templateBundleRefSchema,
  created_at: isoDateTimeSchema,
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  render_style_id: renderStyleIdSchema,
  revision: revisionSchema,
  schema_version: z.literal(1),
  tokens: renderStyleTokensSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((record, context) => {
  if (Date.parse(record.updated_at) < Date.parse(record.created_at)) {
    context.addIssue({
      code: "custom",
      message: "Render style update cannot precede creation",
      path: ["updated_at"],
    });
  }
});

const queryProposalSchema = z.object({
  explanation: explanationSchema,
  kind: z.literal("query"),
  render_style_ids: z.array(renderStyleIdSchema).max(50),
}).strict();

const createProposalSchema = z.object({
  explanation: explanationSchema,
  input: renderStyleCreateInputSchema,
  kind: z.literal("create"),
}).strict();

const updateProposalSchema = z.object({
  explanation: explanationSchema,
  input: renderStyleUpdateInputSchema,
  kind: z.literal("update"),
}).strict();

const removeProposalSchema = z.object({
  explanation: explanationSchema,
  input: renderStyleRemoveInputSchema,
  kind: z.literal("remove"),
}).strict();

export const renderStyleAgentProposalSchema = z.discriminatedUnion("kind", [
  queryProposalSchema,
  createProposalSchema,
  updateProposalSchema,
  removeProposalSchema,
]);

export const renderStyleAgentRequestSchema = z.object({
  instruction: z.string().trim().min(1).max(4_000),
}).strict();

export const renderStyleAgentCatalogSnapshotSchema = z.object({
  builtins: z.array(z.object({
    bundle: templateBundleRefSchema,
    display_name: z.string().min(1).max(256),
    summary: z.string().min(1).max(2_000),
  }).strict()).max(500),
  managed: z.array(renderStyleRecordSchema).max(500),
  schema_version: z.literal(1),
}).strict();

export const defaultRenderStyleTokens = Object.freeze(
  renderStyleTokensSchema.parse({
    accent: "#FF5A36",
    ink: "#171717",
    muted: "#6B6B6B",
    surface: "#FFFFFF",
    title_size_px: 72,
  }),
);

export type RenderStyleId = z.infer<typeof renderStyleIdSchema>;
export type RenderStyleTokensV1 = z.infer<typeof renderStyleTokensSchema>;
export type RenderStyleCreateInputV1 = z.infer<typeof renderStyleCreateInputSchema>;
export type RenderStyleUpdateInputV1 = z.infer<typeof renderStyleUpdateInputSchema>;
export type RenderStyleRemoveInputV1 = z.infer<typeof renderStyleRemoveInputSchema>;
export type RenderStyleRecordV1 = z.infer<typeof renderStyleRecordSchema>;
export type RenderStyleAgentProposalV1 = z.infer<typeof renderStyleAgentProposalSchema>;
export type RenderStyleAgentRequestV1 = z.infer<typeof renderStyleAgentRequestSchema>;
export type RenderStyleAgentCatalogSnapshotV1 = z.infer<
  typeof renderStyleAgentCatalogSnapshotSchema
>;
