import { z } from "zod";
import { resourceAttachmentRefSchema } from "./resource-attachment.js";
import { resourceIdSchema } from "./resources.js";
import { sha256Schema } from "./media-ref.js";
import { renderStyleIntentSchema, renderStyleSpecSchema } from "./render-style.js";

const text = (limit: number, minimum = 0) => z.string().min(minimum).max(limit)
  .refine(value => new TextEncoder().encode(value).byteLength <= limit);
const normalized = z.number().finite().min(0).max(1);
const color = z.string().regex(/^#[0-9A-F]{6}$/u);
const styleFile = resourceAttachmentRefSchema.refine(ref => ref.owner.kind === "style", "Style reference files must belong to the style owner");

export const titleFontIdSchema = z.enum(["noto-sans-sc", "smiley-sans", "zcool-kuaile", "lxgw-marker-gothic", "zhuque-fangsong", "ma-shan-zheng"]);
export type TitleFontId = z.infer<typeof titleFontIdSchema>;
export const packagedStyleFontIdSchema = z.enum(["noto-sans", ...titleFontIdSchema.options]);
export type PackagedStyleFontId = z.infer<typeof packagedStyleFontIdSchema>;

export const styleFontReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("packaged"), id: packagedStyleFontIdSchema, digest: sha256Schema }).strict(),
  z.object({
    kind: z.literal("attachment"),
    family: text(128, 1).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)),
    file: styleFile.refine(ref => ["font/woff", "font/woff2"].includes(ref.media_type) && ref.byte_length > 0, "A custom font requires nonempty controlled WOFF/WOFF2 bytes")
  }).strict()
]);
export type StyleFontReference = z.infer<typeof styleFontReferenceSchema>;

export const styleRegionSchema = z.object({
  x: normalized, y: normalized,
  width: z.number().finite().positive().max(1), height: z.number().finite().positive().max(1)
}).strict().refine(rect => rect.x + rect.width <= 1 && rect.y + rect.height <= 1, "Layout region must fit the normalized scene canvas");
const layerSchema = z.enum(["media", "title", "caption"]);
export const styleLayoutRecipeSchema = z.object({
  id: resourceIdSchema,
  description: text(2_048),
  regions: z.object({ media: styleRegionSchema.optional(), title: styleRegionSchema.optional(), caption: styleRegionSchema.optional() }).strict(),
  layers: z.array(layerSchema).min(1).max(3)
}).strict().superRefine((value, context) => {
  const roles = Object.keys(value.regions);
  if (new Set(value.layers).size !== value.layers.length || roles.length !== value.layers.length || value.layers.some(role => value.regions[role] === undefined)) {
    context.addIssue({ code: "custom", path: ["layers"], message: "Each declared region must appear in the layer order exactly once" });
  }
});
export type StyleLayoutRecipe = z.infer<typeof styleLayoutRecipeSchema>;

export const styleCaptionRulesSchema = z.object({
  safe_area: z.object({ top: normalized, right: normalized, bottom: normalized, left: normalized }).strict()
    .refine(area => area.left + area.right < 1 && area.top + area.bottom < 1, "Caption safe area must leave visible space"),
  max_lines: z.number().int().min(1).max(8),
  background: color.nullable(),
  text_color: color,
  outline: z.object({ color, width_px: z.number().int().min(1).max(8) }).strict().optional(),
}).strict();
export const styleRulesSchema = renderStyleSpecSchema.extend({
  typography: renderStyleSpecSchema.shape.typography.extend({
    // Absent on previously pinned profiles; no implicit normalization changes
    // their content digest, fixed panel geometry or glyph scale.
    panel: z.object({
      schema_version: z.literal(1),
      horizontal_padding_em: z.number().finite().min(0).max(2),
      vertical_padding_em: z.number().finite().min(0).max(1),
      height: z.literal("content"),
      title_anchor: z.literal("bottom"),
      caption_anchor: z.literal("top"),
    }).strict().optional(),
  }).strict(),
  fonts: z.array(styleFontReferenceSchema).min(1).max(4).refine(fonts => {
    const keys = fonts.map(font => font.kind === "packaged" ? `packaged:${font.id}` : `attachment:${font.file.id}`);
    return new Set(keys).size === keys.length;
  }, "A font may appear once in the ordered fallback list"),
  caption: styleCaptionRulesSchema
}).strict();
export const styleRuleGroupSchema = z.enum(["colors", "composition", "media", "typography", "fonts", "caption"]);
export const styleRuleOverridesSchema = styleRulesSchema.partial().strict();
export type StyleRules = z.infer<typeof styleRulesSchema>;
export type StyleRuleOverrides = z.infer<typeof styleRuleOverridesSchema>;
export type StyleRuleGroup = z.infer<typeof styleRuleGroupSchema>;

/** Descriptive guidance and optional local recipes never prescribe a whole-film media strategy. */
export const styleProfileBodySchema = z.object({
  schema_version: z.literal(1),
  description: text(8_192),
  guidance: z.object({
    intent: renderStyleIntentSchema,
    reference_images: z.array(z.object({
      file: styleFile.refine(ref => ["image/png", "image/jpeg", "image/webp"].includes(ref.media_type) && ref.byte_length > 0, "Style image guidance requires controlled image bytes"),
      purpose: text(2_048, 1)
    }).strict()).max(16),
    motion: z.object({
      amount: z.enum(["none", "subtle", "active", "unspecified"]),
      transition: z.enum(["cut", "crossfade", "unspecified"]),
      rationale: text(2_048)
    }).strict()
  }).strict(),
  rules: styleRulesSchema,
  locked_rules: z.array(styleRuleGroupSchema).max(6).refine(values => new Set(values).size === values.length, "Locked rule groups must be unique"),
  layout_recipes: z.array(styleLayoutRecipeSchema).max(16).refine(values => new Set(values.map(value => value.id)).size === values.length, "Local recipe identities must be unique")
}).strict();
export type StyleProfileBody = z.infer<typeof styleProfileBodySchema>;

export class StyleRuleConflict extends Error {
  readonly groups: readonly StyleRuleGroup[];
  constructor(groups: readonly StyleRuleGroup[]) {
    super(`Locked style rules: ${groups.join(", ")}`);
    this.name = "StyleRuleConflict";
    this.groups = Object.freeze([...groups]);
  }
}

/** Resolve a detached scene override; both sides are schema-normalized before lock comparison. */
export function resolveStyleRules(rawProfile: StyleProfileBody, rawOverrides: StyleRuleOverrides = {}): StyleRules {
  const profile = styleProfileBodySchema.parse(rawProfile);
  const overrides = styleRuleOverridesSchema.parse(rawOverrides);
  const rules = styleRulesSchema.parse({ ...profile.rules, ...overrides });
  const changedLocks = profile.locked_rules.filter(group => JSON.stringify(profile.rules[group]) !== JSON.stringify(rules[group]));
  if (changedLocks.length) throw new StyleRuleConflict(changedLocks);
  return rules;
}
