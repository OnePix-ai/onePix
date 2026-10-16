import { z } from "zod";
import { defaultRenderStyleSpec } from "./render-style.js";
import { resourceAttachmentRefSchema } from "./resource-attachment.js";
import { resourceRevisionRefSchema, resourceRevisionMetadataSchema, sameResourceRevision, type ResourceRevisionRef } from "./resources.js";
import { styleCaptionRulesSchema, styleLayoutRecipeSchema, styleProfileBodySchema, styleRegionSchema, styleRulesSchema, type StyleProfileBody } from "./style-profile.js";

const text = (max: number) => z.string().max(max).refine(value => new TextEncoder().encode(value).byteLength <= max);
export const styleComponentTypes = ["layout", "brand", "art", "camera"] as const;
export type StyleComponentType = typeof styleComponentTypes[number];
export const styleColorRoleSchema = z.enum(["surface", "ink", "muted", "accent"]);
export const styleRevisionRefSchema = resourceRevisionRefSchema.extend({ kind: z.literal("style") }).strict();
export type StyleRevisionRef = z.infer<typeof styleRevisionRefSchema>;
const image = resourceAttachmentRefSchema.refine(ref => ref.owner.kind === "style" && ["image/png", "image/jpeg", "image/webp"].includes(ref.media_type) && ref.byte_length > 0, "Style images require controlled image bytes");
export const styleMechanismSchema = z.enum(["local-render", "local-motion", "prompt-guidance", "reference-conditioning", "native-parameter"]);
export const styleEffectPolicySchema = z.object({ importance: z.enum(["required", "preferred"]), mechanisms: z.array(styleMechanismSchema).min(1).max(5).refine(values => new Set(values).size === values.length) }).strict();
const generationPolicy = styleEffectPolicySchema.refine(value => value.mechanisms.every(mechanism => mechanism !== "local-render" && mechanism !== "local-motion"), "Art effects require generation mechanisms");

export const styleDecorationSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u), kind: z.enum(["rect", "line", "panel"]), region: styleRegionSchema,
  color: styleColorRoleSchema, opacity: z.number().finite().min(0).max(1),
  border_width_px: z.number().int().min(0).max(16), border_color: styleColorRoleSchema,
  corner_radius_px: z.number().int().min(0).max(64), placement: z.enum(["below-media", "above-media", "above-text"]),
}).strict();
export const styleLayoutSpecSchema = z.object({
  schema_version: z.literal(1), mode: z.enum(["flow", "fixed"]),
  composition: styleRulesSchema.shape.composition, media: styleRulesSchema.shape.media, typography: styleRulesSchema.shape.typography,
  caption: styleCaptionRulesSchema.omit({ background: true, text_color: true }).extend({ background: styleColorRoleSchema.nullable(), text_color: styleColorRoleSchema }).strict(),
  title_color: styleColorRoleSchema, title_background: styleColorRoleSchema.nullable(),
  layout_recipes: z.array(styleLayoutRecipeSchema).max(16),
  decorations: z.array(styleDecorationSchema).max(8),
}).strict().superRefine((value, ctx) => {
  if (value.mode === "fixed" && !value.layout_recipes.length) ctx.addIssue({ code: "custom", path: ["layout_recipes"], message: "Fixed layout requires an explicit recipe" });
  if (new Set(value.decorations.map(item => item.id)).size !== value.decorations.length || new Set(value.layout_recipes.map(item => item.id)).size !== value.layout_recipes.length) ctx.addIssue({ code: "custom", message: "Layout identities must be unique" });
});
export type StyleLayoutSpecV1 = z.infer<typeof styleLayoutSpecSchema>;
export const styleBrandSpecSchema = z.object({
  schema_version: z.literal(1), colors: styleRulesSchema.shape.colors,
  palette: z.array(z.string().regex(/^#[0-9A-F]{6}$/u)).max(8), fonts: styleRulesSchema.shape.fonts,
  logo: image.nullable(), locked: z.array(z.enum(["colors", "fonts", "logo"])).max(3).refine(values => new Set(values).size === values.length),
  generation_palette: z.boolean(),
}).strict();
export type StyleBrandSpecV1 = z.infer<typeof styleBrandSpecSchema>;
export const styleArtSpecSchema = z.object({
  schema_version: z.literal(1), medium: z.enum(["photographic", "cinematic", "illustration", "2d-animation", "3d-animation", "watercolor", "ink", "unspecified"]),
  palette: text(512), texture: text(512), lighting: text(512), details: text(2048),
  reference_images: z.array(z.object({ file: image, purpose: text(512) }).strict()).max(4),
  native_preset: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u).nullable(), policy: generationPolicy,
}).strict();
export const styleCameraSpecSchema = z.object({
  schema_version: z.literal(1), framing: z.enum(["wide", "medium", "close-up", "extreme-close-up", "unspecified"]),
  angle: z.enum(["eye-level", "low", "high", "overhead", "unspecified"]), focal_intent: text(512),
  motion: z.enum(["still", "pan", "tilt", "push-in", "pull-out", "tracking", "unspecified"]), strength: z.number().finite().min(0).max(1),
  pacing: z.enum(["slow", "balanced", "fast", "unspecified"]), transition: z.enum(["cut", "crossfade", "unspecified"]),
  applies_to: z.array(z.enum(["image", "video", "existing"])).min(1).max(3).refine(values => new Set(values).size === values.length), policy: styleEffectPolicySchema,
}).strict();
export const stylePresetSpecSchema = z.object({ schema_version: z.literal(1), layout: styleRevisionRefSchema, brand: styleRevisionRefSchema.nullable(), art: styleRevisionRefSchema.nullable(), camera: styleRevisionRefSchema.nullable() }).strict();
const asset = <const K extends string, T extends z.ZodType>(kind: K, spec: T) => z.object({ schema_version: z.literal(2), style_type: z.literal(kind), description: text(8192), spec }).strict();
export const styleAssetBodySchema = z.discriminatedUnion("style_type", [
  asset("layout", styleLayoutSpecSchema), asset("brand", styleBrandSpecSchema), asset("art", styleArtSpecSchema), asset("camera", styleCameraSpecSchema), asset("preset", stylePresetSpecSchema),
]);
export type StyleAssetBodyV2 = z.infer<typeof styleAssetBodySchema>;
/** V1 is preserved source data. All sources compile through the same scene kernel. */
export const styleSourceBodySchema = z.union([styleAssetBodySchema, styleProfileBodySchema]);
export type StyleSourceBody = z.infer<typeof styleSourceBodySchema>;
export const styleSourceRevisionSchema = z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict();
export type StyleSourceRevision = z.infer<typeof styleSourceRevisionSchema>;
export interface StyleSourceSnapshot { readonly ref: ResourceRevisionRef; readonly body: StyleSourceBody }
export const styleSlotsSchema = z.object({ layout: styleRevisionRefSchema.nullable().optional(), brand: styleRevisionRefSchema.nullable().optional(), art: styleRevisionRefSchema.nullable().optional(), camera: styleRevisionRefSchema.nullable().optional() }).strict();
export const styleSelectionSchema = z.object({ schema_version: z.literal(1), preset: styleRevisionRefSchema.nullable().optional(), components: styleSlotsSchema.optional(), shots: z.array(z.object({ shot_id: z.string().min(1).max(128), components: styleSlotsSchema }).strict()).max(64).optional() }).strict().superRefine((value, ctx) => {
  if (new Set(value.shots?.map(shot => shot.shot_id)).size !== (value.shots?.length ?? 0)) ctx.addIssue({ code: "custom", path: ["shots"], message: "Style shot identities must be unique" });
  if (new Set(styleSelectionReferences(value).map(ref => JSON.stringify(ref))).size > 64) ctx.addIssue({ code: "custom", message: "A work may reference at most 64 unique style revisions" });
});
export type StyleSelection = z.infer<typeof styleSelectionSchema>;

export const defaultStyleBrand: StyleBrandSpecV1 = {
  schema_version: 1, colors: structuredClone(defaultRenderStyleSpec.colors), palette: [],
  fonts: [
    { kind: "packaged", id: "noto-sans", digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add" },
    { kind: "packaged", id: "noto-sans-sc", digest: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547" },
  ], logo: null, locked: [], generation_palette: false,
};
export const defaultStyleLayout: StyleLayoutSpecV1 = {
  schema_version: 1, mode: "flow", composition: structuredClone(defaultRenderStyleSpec.composition), media: structuredClone(defaultRenderStyleSpec.media),
  typography: { ...defaultRenderStyleSpec.typography, panel: { schema_version: 1, horizontal_padding_em: 0.3, vertical_padding_em: 0.2, height: "content", title_anchor: "bottom", caption_anchor: "top" } },
  caption: { safe_area: { top: 0.05, right: 0.06, bottom: 0.08, left: 0.06 }, max_lines: 3, background: "surface", text_color: "muted" },
  title_color: "ink", title_background: "surface", layout_recipes: [], decorations: [],
};

export function styleAssetDependencies(body: StyleSourceBody): ResourceRevisionRef[] {
  if (body.schema_version === 1 || body.style_type !== "preset") return [];
  return styleComponentTypes.flatMap(slot => body.spec[slot] ? [body.spec[slot]!] : []);
}
export function styleSelectionReferences(value: { preset?: ResourceRevisionRef | null | undefined; components?: z.infer<typeof styleSlotsSchema> | undefined; shots?: readonly { components: z.infer<typeof styleSlotsSchema> }[] | undefined }): ResourceRevisionRef[] {
  return [value.preset, ...Object.values(value.components ?? {}), ...(value.shots ?? []).flatMap(shot => Object.values(shot.components))].filter((ref): ref is ResourceRevisionRef => Boolean(ref));
}
export function assertStyleDependencyScope(owner: ResourceRevisionRef, ref: ResourceRevisionRef): void {
  if (ref.kind !== "style" || ref.scope.kind === "project" && (owner.scope.kind !== "project" || owner.scope.project_id !== ref.scope.project_id)) throw new Error("Style component scope is not accessible from its owner");
}
export function findStyleComponent<K extends StyleComponentType>(ref: ResourceRevisionRef, slot: K, sources: readonly StyleSourceSnapshot[], owner?: ResourceRevisionRef): Extract<StyleAssetBodyV2, { style_type: K }> {
  if (owner) assertStyleDependencyScope(owner, ref);
  const found = sources.find(source => sameResourceRevision(source.ref, ref));
  if (!found) throw new Error(`Missing exact ${slot} style revision`);
  const body = styleAssetBodySchema.parse(found.body);
  if (body.style_type !== slot) throw new Error(`Expected a ${slot} style component`);
  return body as Extract<StyleAssetBodyV2, { style_type: K }>;
}

/** Materialized rules are derived data, never saved under a fabricated source digest. */
export function materializeStyleSource(raw: StyleSourceBody, sources: readonly StyleSourceSnapshot[] = [], owner?: ResourceRevisionRef): StyleProfileBody {
  const body = styleSourceBodySchema.parse(raw);
  if (body.schema_version === 1) return body;
  let layout = defaultStyleLayout, brand = defaultStyleBrand;
  if (body.style_type === "layout") layout = body.spec;
  if (body.style_type === "brand") brand = body.spec;
  if (body.style_type === "preset") {
    const leaf = findStyleComponent(body.spec.layout, "layout", sources, owner);
    if (leaf.style_type === "layout") layout = leaf.spec;
    for (const slot of ["brand", "art", "camera"] as const) {
      const ref = body.spec[slot]; if (!ref) continue;
      const value = findStyleComponent(ref, slot, sources, owner);
      if (value.style_type === "brand") brand = value.spec;
    }
  }
  return styleProfileBodySchema.parse({
    schema_version: 1, description: body.description,
    guidance: { intent: { content_focus: "balanced", moods: [], use_cases: [] }, reference_images: [], motion: { amount: "unspecified", transition: "unspecified", rationale: "Generation effects are resolved separately from local rendering" } },
    rules: { colors: brand.colors, fonts: brand.fonts, composition: layout.composition, media: layout.media, typography: layout.typography, caption: { ...layout.caption, background: layout.caption.background === null ? null : brand.colors[layout.caption.background], text_color: brand.colors[layout.caption.text_color] } },
    locked_rules: brand.locked.filter((group): group is "fonts" | "colors" => group === "fonts" || group === "colors"), layout_recipes: layout.mode === "fixed" ? layout.layout_recipes : [],
  });
}

export type StyleResolutionOrigin = "shot" | "task" | "preset" | "project-default" | "global-default" | "neutral";
export type ResolvedStyleSlots = Record<StyleComponentType, { ref: ResourceRevisionRef | null; origin: StyleResolutionOrigin }>;
export function resolveStyleSelection(input: { selection: StyleSelection; project_default?: StyleSelection; global_default?: StyleSelection; neutral: ResourceRevisionRef; assets: readonly StyleSourceSnapshot[] }): { task: ResolvedStyleSlots; shots: { shot_id: string; slots: ResolvedStyleSlots }[] } {
  const selection = styleSelectionSchema.parse(input.selection);
  type SlotValues = Partial<Record<StyleComponentType, ResourceRevisionRef | null | undefined>>;
  const fromPreset = (layer: StyleSelection): SlotValues => {
    if (layer.preset === null) return { layout: null, brand: null, art: null, camera: null };
    if (!layer.preset) return {};
    const source = input.assets.find(value => sameResourceRevision(value.ref, layer.preset!));
    if (!source || source.body.schema_version !== 2 || source.body.style_type !== "preset") throw new Error("Missing exact style preset revision");
    return source.body.spec;
  };
  const layers: { slots: SlotValues; origin: StyleResolutionOrigin }[] = [
    { slots: selection.components ?? {}, origin: "task" }, { slots: fromPreset(selection), origin: "preset" },
    ...(input.project_default ? [{ slots: { ...fromPreset(input.project_default), ...input.project_default.components }, origin: "project-default" as const }] : []),
    ...(input.global_default ? [{ slots: { ...fromPreset(input.global_default), ...input.global_default.components }, origin: "global-default" as const }] : []),
  ];
  const resolve = (shot?: z.infer<typeof styleSlotsSchema>): ResolvedStyleSlots => Object.fromEntries(styleComponentTypes.map(slot => {
    const found = [...(shot ? [{ slots: shot, origin: "shot" as const }] : []), ...layers].find(layer => layer.slots[slot] !== undefined);
    const ref = found?.slots[slot] ?? (slot === "layout" ? input.neutral : null);
    if (ref && !sameResourceRevision(ref, input.neutral)) findStyleComponent(ref, slot, input.assets);
    return [slot, { ref, origin: found?.origin ?? "neutral" }];
  })) as ResolvedStyleSlots;
  const result = { task: resolve(), shots: (selection.shots ?? []).map(shot => ({ shot_id: shot.shot_id, slots: resolve(shot.components) })) };
  const refs = [result.task, ...result.shots.map(shot => shot.slots)].flatMap(slots => Object.values(slots).flatMap(value => value.ref ? [value.ref] : []));
  if (new Set(refs.map(ref => JSON.stringify(ref))).size > 64) throw new Error("Resolved styles exceed 64 unique revisions");
  return result;
}

export function styleParameterEffects(layout: StyleLayoutSpecV1) {
  const uses = (role: z.infer<typeof styleColorRoleSchema>) => layout.title_color === role || layout.title_background === role || layout.caption.background === role || layout.caption.text_color === role || layout.decorations.some(value => value.color === role && value.opacity > 0 || value.border_color === role && value.border_width_px > 0 && value.opacity > 0);
  return [
    ...(["accent", "muted", "ink", "surface"] as const).map(role => ({ path: `brand.colors.${role}`, state: uses(role) || role === "surface" ? "applicable" as const : "not-applicable" as const, consumer: "scene-compiler", mechanism: "local-render", invalidation: "composition", reason: uses(role) || role === "surface" ? "Bound to scene pixels" : "No layer uses this color role" })),
    { path: "layout.composition.density", state: layout.mode === "flow" ? "applicable" as const : "not-applicable" as const, consumer: "scene-compiler", mechanism: "local-render", invalidation: "composition", reason: layout.mode === "flow" ? "Controls automatic layout spacing" : "Fixed regions define their own spacing" },
  ];
}
