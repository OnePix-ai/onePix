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
const safeTagSchema = z.string().trim().min(1).max(48)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}._ -]*$/u);
const catalogMetadataValueSchema = z.string().trim().min(1).max(128)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));

export const renderStyleIdSchema = z.string().regex(
  /^render_style_[a-z0-9]{26}$/u,
);

export const renderStyleSpecSchema = z.object({
  colors: z.object({
    accent: colorSchema,
    ink: colorSchema,
    muted: colorSchema,
    surface: colorSchema,
  }).strict(),
  composition: z.object({
    density: z.enum(["compact", "balanced", "spacious"]),
    text_align: z.enum(["left", "center", "right"]),
  }).strict(),
  media: z.object({
    corner_radius_px: z.number().int().safe().min(0).max(64),
    fit: z.enum(["cover", "contain"]),
    position: z.enum(["center", "top", "bottom"]),
  }).strict(),
  typography: z.object({
    body_line_height: z.number().finite().min(1.1).max(2),
    body_size_px: z.number().int().safe().min(18).max(48),
    letter_spacing_em: z.number().finite().min(-0.04).max(0.12),
    title_line_height: z.number().finite().min(0.9).max(1.5),
    title_size_px: z.number().int().safe().min(24).max(160),
    title_weight: z.number().int().safe().min(300).max(900).multipleOf(50),
  }).strict(),
}).strict();

const uniqueTagsSchema = (maximum: number) => z.array(safeTagSchema).max(maximum)
  .superRefine((values, context) => {
    const identities = new Set<string>();
    for (const [index, value] of values.entries()) {
      const identity = value.normalize("NFKC").toLocaleLowerCase("und");
      if (identities.has(identity)) {
        context.addIssue({
          code: "custom",
          message: "Render style tags must be unique",
          path: [index],
        });
      }
      identities.add(identity);
    }
  });

const uniqueCatalogMetadataSchema = (maximum: number) =>
  z.array(catalogMetadataValueSchema).max(maximum).superRefine((values, context) => {
    const identities = new Set<string>();
    for (const [index, value] of values.entries()) {
      const identity = value.normalize("NFKC").toLocaleLowerCase("und");
      if (identities.has(identity)) {
        context.addIssue({
          code: "custom",
          message: "Render style catalog metadata must be unique",
          path: [index],
        });
      }
      identities.add(identity);
    }
  });

const moodSchema = z.enum([
  "calm",
  "energetic",
  "editorial",
  "natural",
  "playful",
  "premium",
  "technical",
  "warm",
  "bold",
  "minimal",
]);

export const renderStyleIntentSchema = z.object({
  content_focus: z.enum(["visual", "balanced", "text"]),
  moods: z.array(moodSchema).max(4).superRefine((values, context) => {
    const seen = new Set<string>();
    for (const [index, value] of values.entries()) {
      if (seen.has(value)) {
        context.addIssue({
          code: "custom",
          message: "Render style moods must be unique",
          path: [index],
        });
      }
      seen.add(value);
    }
  }),
  use_cases: uniqueTagsSchema(8),
}).strict();

export const renderStyleCreateInputSchema = z.object({
  base_bundle: templateBundleRefSchema,
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  intent: renderStyleIntentSchema,
  spec: renderStyleSpecSchema,
}).strict();

export const renderStyleUpdateInputSchema = z.object({
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  expected_revision: revisionSchema,
  intent: renderStyleIntentSchema,
  render_style_id: renderStyleIdSchema,
  spec: renderStyleSpecSchema,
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
  intent: renderStyleIntentSchema,
  render_style_id: renderStyleIdSchema,
  revision: revisionSchema,
  schema_version: z.literal(2),
  spec: renderStyleSpecSchema,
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
  matches: z.array(z.discriminatedUnion("kind", [
    z.object({
      bundle: templateBundleRefSchema,
      kind: z.literal("system"),
    }).strict(),
    z.object({
      kind: z.literal("custom"),
      render_style_id: renderStyleIdSchema,
    }).strict(),
  ])).max(50),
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

const renderStyleAgentSystemCatalogEntrySchema = z.object({
  bundle: templateBundleRefSchema,
  canvas: z.object({
    dpr: z.literal(1),
    height: z.number().int().positive().max(16_384),
    width: z.number().int().positive().max(16_384),
  }).strict(),
  category: z.enum(["static", "image", "video"]),
  compatible_inputs: z.array(z.enum(["image", "video"])).max(2),
  display_name: z.string().min(1).max(256),
  summary: z.string().min(1).max(2_000),
  tags: uniqueCatalogMetadataSchema(16),
  visual_traits: uniqueCatalogMetadataSchema(16),
}).strict();

export const renderStyleAgentCatalogSnapshotSchema = z.object({
  builtins: z.array(renderStyleAgentSystemCatalogEntrySchema).max(500),
  managed: z.array(z.object({
    base: renderStyleAgentSystemCatalogEntrySchema,
    record: renderStyleRecordSchema,
  }).strict()).max(500),
  schema_version: z.literal(2),
}).strict();

export const defaultRenderStyleSpec = Object.freeze(
  renderStyleSpecSchema.parse({
    colors: {
      accent: "#FF5A36",
      ink: "#171717",
      muted: "#6B6B6B",
      surface: "#FFFFFF",
    },
    composition: { density: "balanced", text_align: "left" },
    media: { corner_radius_px: 0, fit: "cover", position: "center" },
    typography: {
      body_line_height: 1.5,
      body_size_px: 28,
      letter_spacing_em: 0,
      title_line_height: 1.1,
      title_size_px: 72,
      title_weight: 700,
    },
  }),
);

export const defaultRenderStyleIntent = Object.freeze(
  renderStyleIntentSchema.parse({
    content_focus: "balanced",
    moods: [],
    use_cases: [],
  }),
);

export type RenderStyleId = z.infer<typeof renderStyleIdSchema>;
export type RenderStyleSpecV2 = z.infer<typeof renderStyleSpecSchema>;
export type RenderStyleIntentV2 = z.infer<typeof renderStyleIntentSchema>;
export type RenderStyleCreateInputV2 = z.infer<typeof renderStyleCreateInputSchema>;
export type RenderStyleUpdateInputV2 = z.infer<typeof renderStyleUpdateInputSchema>;
export type RenderStyleRemoveInputV2 = z.infer<typeof renderStyleRemoveInputSchema>;
export type RenderStyleRecordV2 = z.infer<typeof renderStyleRecordSchema>;
export type RenderStyleAgentProposalV2 = z.infer<typeof renderStyleAgentProposalSchema>;
export type RenderStyleAgentRequestV2 = z.infer<typeof renderStyleAgentRequestSchema>;
export type RenderStyleAgentCatalogSnapshotV2 = z.infer<
  typeof renderStyleAgentCatalogSnapshotSchema
>;
