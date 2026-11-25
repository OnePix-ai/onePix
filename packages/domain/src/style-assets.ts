import { z } from "zod";
import { defaultRenderStyleSpec } from "./render-style.js";
import { resourceAttachmentRefSchema } from "./resource-attachment.js";
import { resourceRefSchema, sha256Schema } from "./media-ref.js";
import { resourceRevisionRefSchema, resourceRevisionMetadataSchema, sameResourceRevision, type ResourceRevisionRef } from "./resources.js";
import { packagedStyleFontIdSchema, styleCaptionRulesSchema, styleLayoutRecipeSchema, styleProfileBodySchema, styleRegionSchema, styleRulesSchema, titleFontIdSchema, type StyleProfileBody } from "./style-profile.js";

export const stylePreviewCaseSchema=z.object({schema_version:z.literal(1),id:z.enum(["short-drama-presentation","human-short","scene-long-zh","english-numeric"]),aspect:z.enum(["9:16","16:9","1:1"])}).strict();
export type StylePreviewCase=z.infer<typeof stylePreviewCaseSchema>;
export function isShortDramaCaptionStyle(id: string): boolean {
  return /^(?:onepix-neutral|onepix\.short-drama\.(?:portrait|landscape))(?:\.layout)?$/u.test(id);
}
const text = (max: number) => z.string().max(max).refine(value => new TextEncoder().encode(value).byteLength <= max);
export const styleComponentTypes = ["layout", "brand", "art", "camera"] as const;
export type StyleComponentType = typeof styleComponentTypes[number];
export const styleColorRoleSchema = z.enum(["surface", "ink", "muted", "accent","palette-0","palette-1","palette-2","palette-3","palette-4","palette-5","palette-6","palette-7"]);
export const styleRevisionRefSchema = resourceRevisionRefSchema.extend({ kind: z.literal("style") }).strict();
export type StyleRevisionRef = z.infer<typeof styleRevisionRefSchema>;
export const styleExecutionSummarySchema=z.object({schema_version:z.literal(1),root:styleRevisionRefSchema,layout_shots:z.number().int().min(0).max(64),prompt_guidance_shots:z.number().int().min(0).max(64),local_motion_shots:z.number().int().min(0).max(64),transition_boundaries:z.number().int().min(0).max(64),skipped_effects:z.number().int().min(0).max(2048),pending_effects:z.number().int().min(0).max(2048),visual_assessment:z.literal("not-assessed")}).strict();
export type StyleExecutionSummaryV1=z.infer<typeof styleExecutionSummarySchema>;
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
  title_font: titleFontIdSchema.optional(),
  title_visible: z.boolean().optional(),
  typography_scale: z.enum(["width", "short-edge"]).optional(),
  layout_recipes: z.array(styleLayoutRecipeSchema).max(16),
  locked:z.array(z.enum(["composition","media","typography","caption"])).max(4).refine(values=>new Set(values).size===values.length).optional(),
  decorations: z.array(styleDecorationSchema).max(8),
  logo:z.object({region:styleRegionSchema,fit:z.enum(["contain","cover"]),opacity:z.number().min(0).max(1),corner_radius_px:z.number().int().min(0).max(64)}).strict().nullable().optional(),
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
export function styleBrandColor(brand:StyleBrandSpecV1,role:z.infer<typeof styleColorRoleSchema>):string {
 if(role.startsWith("palette-")){const color=brand.palette[Number(role.slice(8))];if(!color)throw new TypeError(`Brand has no color for ${role}`);return color;}
 return brand.colors[role as keyof typeof brand.colors];
}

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
export const stylePresetSpecSchema = z.object({ schema_version: z.literal(1), layout: styleRevisionRefSchema, brand: styleRevisionRefSchema.nullable(), art: styleRevisionRefSchema.nullable(), camera: styleRevisionRefSchema.nullable(), title_font: titleFontIdSchema.optional() }).strict();
const asset = <const K extends string, T extends z.ZodType>(kind: K, spec: T) => z.object({ schema_version: z.literal(2), style_type: z.literal(kind), description: text(8192), spec }).strict();
export const styleAssetBodySchema = z.discriminatedUnion("style_type", [
  asset("layout", styleLayoutSpecSchema), asset("brand", styleBrandSpecSchema), asset("art", styleArtSpecSchema), asset("camera", styleCameraSpecSchema), asset("preset", stylePresetSpecSchema),
]);
export type StyleAssetBodyV2 = z.infer<typeof styleAssetBodySchema>;
/** V1 is preserved source data. All sources compile through the same scene kernel. */
export const styleSourceBodySchema = z.union([styleAssetBodySchema, styleProfileBodySchema]);
export type StyleSourceBody = z.infer<typeof styleSourceBodySchema>;
export function styleRequiresLocalProjection(body:StyleSourceBody):boolean{return body.schema_version===1||body.style_type==="layout"||body.style_type==="brand"||body.style_type==="preset";}
export const styleSourceRevisionSchema = z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict();
export type StyleSourceRevision = z.infer<typeof styleSourceRevisionSchema>;
export interface StyleSourceSnapshot { readonly ref: ResourceRevisionRef; readonly body: StyleSourceBody }
export const styleSlotsSchema = z.object({ layout: styleRevisionRefSchema.nullable().optional(), brand: styleRevisionRefSchema.nullable().optional(), art: styleRevisionRefSchema.nullable().optional(), camera: styleRevisionRefSchema.nullable().optional() }).strict();
const fontName = text(256).refine(value => value.trim().length > 0 && !/[\x00-\x1f\x7f]/u.test(value), "Invalid font name");
export const taskFontPinSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("packaged"), id: packagedStyleFontIdSchema, digest: sha256Schema, name: fontName }).strict(),
  z.object({ kind: z.literal("system"), name: fontName, resource: resourceRefSchema }).strict(),
]);
export type TaskFontPin = z.infer<typeof taskFontPinSchema>;
export const taskTextStyleSchema = z.object({
  color: z.string().regex(/^#[A-Fa-f0-9]{6}$/u).optional(),
  size_px: z.number().int().min(12).max(240).optional(),
  weight: z.number().int().min(100).max(900).multipleOf(100).optional(),
  italic: z.boolean().optional(),
}).strict();
export type TaskTextStyle = z.infer<typeof taskTextStyleSchema>;
export const styleSelectionSchema = z.object({ schema_version: z.literal(1), preset: styleRevisionRefSchema.nullable().optional(), components: styleSlotsSchema.optional(),
  title_font: titleFontIdSchema.optional().describe("Local display font for the main title and opening/ending cards. Omit to inherit. A font explicitly set on the template takes precedence."),
  title_font_pin: taskFontPinSchema.optional().describe("Exact locally resolved font for titles and opening/ending cards."),
  subtitle_font_pin: taskFontPinSchema.optional().describe("Exact locally resolved font for dialogue subtitles."),
  title_typography: taskTextStyleSchema.optional().describe("Local title styling overrides in output pixels."),
  subtitle_typography: taskTextStyleSchema.optional().describe("Local dialogue subtitles styling overrides in output pixels."),
  shots: z.array(z.object({ shot_id: z.string().min(1).max(128), components: styleSlotsSchema }).strict()).max(64).optional() }).strict().superRefine((value, ctx) => {
  if (new Set(value.shots?.map(shot => shot.shot_id)).size !== (value.shots?.length ?? 0)) ctx.addIssue({ code: "custom", path: ["shots"], message: "Style shot identities must be unique" });
  if (new Set(styleSelectionReferences(value).map(ref => JSON.stringify(ref))).size > 64) ctx.addIssue({ code: "custom", message: "A work may reference at most 64 unique style revisions" });
});
export type StyleSelection = z.infer<typeof styleSelectionSchema>;
export function styleFontOverrides(...selections: readonly (StyleSelection | undefined)[]): Pick<StyleSelection, "title_font" | "title_font_pin" | "subtitle_font_pin" | "title_typography" | "subtitle_typography"> {
  const overrides: ReturnType<typeof styleFontOverrides> = {};
  for (const selection of selections) {
    if (!selection) continue;
    if (selection.title_font !== undefined) overrides.title_font = selection.title_font;
    if (selection.title_font_pin !== undefined) overrides.title_font_pin = selection.title_font_pin;
    if (selection.subtitle_font_pin !== undefined) overrides.subtitle_font_pin = selection.subtitle_font_pin;
    if (selection.title_typography !== undefined) overrides.title_typography = { ...overrides.title_typography, ...selection.title_typography };
    if (selection.subtitle_typography !== undefined) overrides.subtitle_typography = { ...overrides.subtitle_typography, ...selection.subtitle_typography };
  }
  return overrides;
}

/** Style resource identity stays pinned independently of local text appearance. */
export function styleComponentSelection(selection?: StyleSelection) {
  const { title_font, title_font_pin, subtitle_font_pin, title_typography, subtitle_typography, ...components } = selection ?? { schema_version: 1 as const };
  return components;
}

export function hasStyleComponentSelection(selection?: StyleSelection): boolean {
  return selection?.preset !== undefined || Object.values(selection?.components ?? {}).some(ref => ref !== undefined) || selection?.shots !== undefined;
}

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
    rules: { colors: brand.colors, fonts: brand.fonts, composition: layout.composition, media: layout.media, typography: layout.typography, caption: { ...layout.caption, background: layout.caption.background === null ? null : styleBrandColor(brand,layout.caption.background), text_color: styleBrandColor(brand,layout.caption.text_color) } },
    locked_rules: [...(layout.locked??[]),...brand.locked.filter((group): group is "fonts" | "colors" => group === "fonts" || group === "colors")], layout_recipes: layout.mode === "fixed" ? layout.layout_recipes : [],
  });
}

export type StyleResolutionOrigin = "shot" | "task" | "preset" | "project-default" | "global-default" | "neutral";
export type ResolvedStyleSlots = Record<StyleComponentType, { ref: ResourceRevisionRef | null; origin: StyleResolutionOrigin }>;
/** Locks survive replacement and explicit clearing at each still-active selection layer. */
export function assertStyleComponentLocks(before:Partial<Record<StyleComponentType,ResourceRevisionRef|null|undefined>>,after:Partial<Record<StyleComponentType,ResourceRevisionRef|null|undefined>>,sources:readonly StyleSourceSnapshot[]):void {
 const canonical=(value:unknown):string=>JSON.stringify(value&&typeof value==="object"?Array.isArray(value)?value.map(item=>JSON.parse(canonical(item))):Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,JSON.parse(canonical(item))])):value);
 for(const slot of ["layout","brand"] as const){
  const original=before[slot],replacement=after[slot];if(!original||replacement&&sameResourceRevision(original,replacement))continue;
  if(slot==="brand"){
   const prior=findStyleComponent(original,"brand",sources).spec,next=replacement?findStyleComponent(replacement,"brand",sources).spec:defaultStyleBrand;
   if(prior.locked.some(group=>!next.locked.includes(group)||canonical(prior[group])!==canonical(next[group])))throw Error("Brand override conflicts with a locked brand rule");
  }else{
   const prior=findStyleComponent(original,"layout",sources).spec,next=replacement?findStyleComponent(replacement,"layout",sources).spec:defaultStyleLayout;
   if(prior.locked?.some(group=>!next.locked?.includes(group)||canonical(prior[group])!==canonical(next[group])))throw Error("Layout override conflicts with a locked layout rule");
  }
 }
}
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
  const resolve = (shot?: z.infer<typeof styleSlotsSchema>,inherited=false): ResolvedStyleSlots => Object.fromEntries(styleComponentTypes.map(slot => {
    const found = [...(shot ? [{ slots: shot, origin: "shot" as const }] : []), ...(inherited?layers.slice(1):layers)].find(layer => layer.slots[slot] !== undefined);
    const ref = found?.slots[slot] ?? (slot === "layout" ? input.neutral : null);
    if (ref && !sameResourceRevision(ref, input.neutral)) findStyleComponent(ref, slot, input.assets);
    return [slot, { ref, origin: found?.origin ?? "neutral" }];
  })) as ResolvedStyleSlots;
  const result = { task: resolve(), shots: (selection.shots ?? []).map(shot => ({ shot_id: shot.shot_id, slots: resolve(shot.components) })) };
  const neutralHasSource=input.assets.some(source=>sameResourceRevision(source.ref,input.neutral));
  const pins=(slots:ResolvedStyleSlots)=>Object.fromEntries(styleComponentTypes.map(slot=>[slot,slot==="layout"&&!neutralHasSource&&slots[slot].ref&&sameResourceRevision(slots[slot].ref,input.neutral)?null:slots[slot].ref]));
  const inherited=pins(resolve(undefined,true)),task=pins(result.task);
  assertStyleComponentLocks(inherited,task,input.assets);
  for(const shot of result.shots){assertStyleComponentLocks(inherited,pins(shot.slots),input.assets);assertStyleComponentLocks(task,pins(shot.slots),input.assets);}
  const refs = [result.task, ...result.shots.map(shot => shot.slots)].flatMap(slots => Object.values(slots).flatMap(value => value.ref ? [value.ref] : []));
  if (new Set(refs.map(ref => JSON.stringify(ref))).size > 64) throw new Error("Resolved styles exceed 64 unique revisions");
  return result;
}

export interface StyleParameterEffect {
 readonly path:string;readonly unit:string;readonly range:string;readonly state:"applicable"|"not-applicable"|"unsupported";
 readonly consumer:string;readonly mechanism:"local-render"|"local-motion"|"prompt-guidance"|null;
 readonly invalidation:"composition"|"text-planes"|"generation"|"selection";readonly reason:string;readonly evidence:string;readonly conflict:string;
}
/** Static consumers only; source assets cannot register executable mappings. Array paths use *. */
export function styleParameterEffects(layout:StyleLayoutSpecV1):StyleParameterEffect[] {
 const uses=(role:z.infer<typeof styleColorRoleSchema>)=>layout.title_color===role||layout.title_background===role||layout.caption.background===role||layout.caption.text_color===role||layout.decorations.some(value=>(value.color===role||value.border_color===role&&value.border_width_px>0)&&value.opacity>0);
 const local=(path:string,unit:string,range:string,invalidation:StyleParameterEffect["invalidation"]="composition",active=true,reason="Compiled into bounded scene pixels"):StyleParameterEffect=>({path,unit,range,state:active?"applicable":"not-applicable",consumer:"scene-compiler",mechanism:"local-render",invalidation,reason,evidence:invalidation==="text-planes"?"Original render receipt and measured text bounds":"Verified scene manifest, composition receipt and decoded pixels",conflict:"Exact source scope, brand locks, canvas and layer limits remain enforced"});
 const generation=(path:string,unit:string,range:string,supported=true):StyleParameterEffect=>({path,unit,range,state:supported?"applicable":"unsupported",consumer:"style-request-compiler",mechanism:supported?"prompt-guidance":null,invalidation:"generation",reason:supported?"Only authorized new generation; existing footage is not redrawn":"No registered semantic adapter mapping",evidence:"Pinned plan, actual request digest and returned artifact receipt; visual similarity assessed separately",conflict:"Original model, locked references, request capacity, calls and budget"});
 return [
  ...(["accent","muted","ink","surface"] as const).map(role=>local(`brand.colors.${role}`,"sRGB hex","#000000–#FFFFFF","composition",uses(role)||role==="surface",uses(role)||role==="surface"?"Bound to scene pixels":"No layer uses this color role")),
  local("layout.mode","enum","flow/fixed"),local("layout.locked","set","composition/media/typography/caption","selection"),local("layout.composition.density","enum","compact/balanced/spacious","composition",layout.mode==="flow",layout.mode==="flow"?"Controls automatic layout spacing":"Fixed regions define their own spacing"),
  local("layout.composition.text_align","enum","left/center/right","text-planes"),
  ...["fit","position","corner_radius_px"].map(key=>local(`layout.media.${key}`,key.endsWith("px")?"1080-width design px":"enum",key.endsWith("px")?"0–64":"cover/contain; center/top/bottom")),
  ...Object.keys(layout.typography).filter(key=>key!=="panel").map(key=>local(`layout.typography.${key}`,key.endsWith("px")?"1080-width design px":key.endsWith("em")?"em":"ratio/weight","Bounded by the typed typography schema","text-planes")),
  ...Object.keys(layout.typography.panel??{}).filter(key=>key!=="schema_version").map(key=>local(`layout.typography.panel.${key}`,key.endsWith("em")?"em":"enum","Bounded panel geometry","text-planes")),
  ...["safe_area","max_lines","background","text_color"].map(key=>local(`layout.caption.${key}`,key==="safe_area"?"normalized region":key==="max_lines"?"lines":"color role",key==="max_lines"?"1–8":"Bounded caption schema","text-planes")),
  local("layout.caption.outline.color","sRGB hex","#000000–#FFFFFF","text-planes",layout.caption.outline!==undefined),
  local("layout.caption.outline.width_px","design px","1–8","text-planes",layout.caption.outline!==undefined),
  ...["title_color","title_background"].map(key=>local(`layout.${key}`,"color role","surface/ink/muted/accent or clear","text-planes")),
  local("layout.title_font","font ID","Bundled title fonts","text-planes",layout.title_font!==undefined),
  local("layout.title_visible","boolean","visible unless explicitly false","text-planes"),
  local("layout.typography_scale","enum","1080-width or 1080-short-edge design px","text-planes"),
  local("layout.layout_recipes","normalized regions and ordered roles","0–16; fixed uses the explicit first recipe","composition",layout.mode==="fixed","Explicit geometry; flow uses automatic regions"),
  ...["region","color","opacity","border_width_px","border_color","corner_radius_px","placement","kind"].map(key=>local(`layout.decorations.*.${key}`,key==="opacity"?"ratio":key.endsWith("px")?"1080-width design px":key==="region"?"normalized region":"enum",key==="opacity"?"0–1":key==="border_width_px"?"0–16":key==="corner_radius_px"?"0–64":"At most 8 bounded decorations")),
  ...["region","fit","opacity","corner_radius_px"].map(key=>local(`layout.logo.${key}`,key==="region"?"normalized region":key==="opacity"?"ratio":key.endsWith("px")?"1080-width design px":"enum","One bounded Logo; layout null hides it","composition",layout.logo!==null,"Only used when the selected brand has a verified Logo")),
  local("brand.fonts","controlled WOFF/WOFF2","1–4 exact font refs","text-planes"),local("brand.logo","controlled PNG/JPEG/WebP","At most one owned Logo","composition",layout.logo!==null,"Original attachment copied into task and freshly decoded by media kernel"),
  {...local("brand.palette","sRGB hex","0–8 additional palette roles"),state:layout.decorations.some(item=>item.color.startsWith("palette-")||item.border_color.startsWith("palette-"))||[layout.title_color,layout.title_background,layout.caption.background,layout.caption.text_color].some(role=>role?.startsWith("palette-"))?"applicable":"not-applicable",reason:"Used only by explicit palette-0 through palette-7 color roles"},
  generation("brand.generation_palette","boolean","Explicit color-intent opt-in"),local("brand.locked","set","colors/fonts/logo","selection"),
  ...["medium","palette","texture","lighting","details"].map(key=>generation(`art.${key}`,key==="medium"?"enum":"text","Typed UTF-8 field capacity")),generation("art.reference_images","controlled image refs","0–4",false),generation("art.native_preset","semantic preset ID","Registered adapter IDs only",false),
  ...["framing","angle","focal_intent","pacing"].map(key=>generation(`camera.${key}`,key==="focal_intent"?"text":"enum","Typed camera schema")),
  {...generation("camera.motion","enum + strength 0–1","One principal move per shot"),consumer:"style-request-compiler / image-motion-compiler",reason:"Accepted prompt guidance or bounded local image pan/zoom; explicit shot motion takes precedence"},
  {...generation("camera.strength","ratio","0–1"),reason:"Used only with a selected camera move"},
  {...local("camera.transition","enum","cut/crossfade within existing clock"),consumer:"style-timeline-compiler",reason:"Only an admitted boundary with available image handles; explicit transitions and locks take precedence"},
  {...local("camera.applies_to","set","image/video/existing","selection"),consumer:"style-plan-resolver"},
  ...["art.policy","camera.policy"].map(path=>({...generation(path,"importance and accepted mechanisms","required/preferred; finite mechanisms"),invalidation:"selection" as const,consumer:"style-plan-preflight"})),
  ...styleComponentTypes.map(slot=>({...local(`preset.${slot}`,"exact style revision ref",slot==="layout"?"Required layout":"Leaf or explicit null","selection"),consumer:"style-selection-resolver",evidence:"Pinned component refs and resolution origins"})),
 ];
}
