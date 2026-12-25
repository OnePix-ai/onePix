import { createHash } from "node:crypto";
import { z } from "zod";
import {
  artifactRefSchema, resourceIdSchema,
  sameResourceIdentity, styleLayoutRecipeSchema, styleSourceRevisionSchema,
  assertStyleComponentLocks,defaultStyleBrand,styleBrandColor,materializeStyleSource, styleAssetDependencies, sameResourceRevision, findStyleComponent, defaultStyleLayout,
  styleSlotsSchema, styleAssetBodySchema,
  styleRuleOverridesSchema, resolveStyleRules, isShortDramaCaptionStyle, taskFontPinSchema, taskIdSchema, taskTextStyleSchema,
  shotOverlaySchema, titleFontIdSchema, type ShotOverlay, type ResourceAttachmentRef, type ArtifactRef, type ResourceRevisionRef, type StyleLayoutRecipe,
  type StyleProfileBody, type StyleSourceBody, type StyleRules, type StyleLayoutSpecV1, type TaskFontPin,
} from "@onepix/domain";
import {
  requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput,
  type ResourceAccessContext, type ResourceOwnedRevision,
} from "@onepix/application";
import { canonicalJson, computeTemplateBundleDigest } from "../template-bundle/digest.js";
import { parseLogicalPath } from "../resource-policy/path.js";
import { parseTemplateManifest, type TemplateBundleManifestV1, type TemplateFileRecord } from "../template-bundle/schema.js";
import { MAX_TEMPLATE_BLOB_BYTES } from "./blob-store.js";
import { validateStyleSourceBinary } from "./bundle-loader.js";
import { getPackagedStyleFont, type LoadedStyleFont, type StyleFontLoader } from "./style-font-loader.js";

const text = z.string().min(1).max(20_000).nullable();
const dimension = z.number().int().min(16).max(4096).multipleOf(2);
const variablePackagedFonts = new Set([getPackagedStyleFont("noto-sans").digest, getPackagedStyleFont("noto-sans-sc").digest]);
export const styleSceneInputSchema = z.object({
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  shot_id: z.string().min(1).max(128),
  output: z.object({ width: dimension, height: dimension }).strict()
    .refine(value => value.width * value.height <= 1920 * 1920, "Style canvas exceeds renderer capability"),
  media: artifactRefSchema.refine(value => value.kind === "image" || value.kind === "video"),
  title: text,
  caption: text,
  title_font: titleFontIdSchema.optional(),
  title_font_pin: taskFontPinSchema.optional(),
  subtitle_font_pin: taskFontPinSchema.optional(),
  title_typography: taskTextStyleSchema.optional(),
  subtitle_typography: taskTextStyleSchema.optional(),
  layout: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("automatic") }).strict(),
    z.object({ kind: z.literal("short-drama") }).strict(),
    z.object({ kind: z.literal("recipe"), id: resourceIdSchema }).strict(),
    z.object({ kind: z.literal("regions"), recipe: styleLayoutRecipeSchema }).strict(),
  ]),
  overrides: styleRuleOverridesSchema.optional(),
  style_sources: z.array(styleSourceRevisionSchema).max(64).optional(),
  components: styleSlotsSchema.optional(),
}).strict().refine(value => value.media.task_id === value.task_id, "Scene media must belong to the render task");
export type StyleSceneInput = z.infer<typeof styleSceneInputSchema>;
export type LoadTaskStyleFont = (pin: Extract<TaskFontPin, { kind: "system" }>, signal?: AbortSignal) => Promise<Uint8Array>;

export interface StylePixelRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface PreparedStyleTextPlane {
  readonly role: "title" | "caption" | ShotOverlay["kind"];
  readonly writing_mode?: "vertical";
  readonly content: string;
  readonly region: StylePixelRect;
  readonly safe_area: StylePixelRect;
  readonly max_lines: number;
  readonly font_digests: readonly string[];
  readonly manifest: TemplateBundleManifestV1;
  readonly files: readonly { readonly record: TemplateFileRecord; readonly bytes: Uint8Array }[];
}
export interface PreparedStyleScene {
  readonly companion_policy?:"brand-layout-companion-1";
  readonly profile: ResourceRevisionRef;
  readonly input: StyleSceneInput;
  readonly background: string;
  readonly media: { readonly source: ArtifactRef; readonly rect: StylePixelRect } & StyleRules["media"];
  readonly layers: readonly ({ readonly kind: "media" } | { readonly kind: "text"; readonly role: "title" | "caption" } | PreparedStyleShape | PreparedStyleLogo)[];
  readonly text_planes: readonly PreparedStyleTextPlane[];
}
export interface PreparedStyleLogo {readonly kind:"logo";readonly id:string;readonly file:ResourceAttachmentRef;readonly rect:StylePixelRect;readonly fit:"contain"|"cover";readonly opacity:number;readonly corner_radius_px:number;}
export interface PreparedStyleShape {
  readonly kind: "shape"; readonly id: string; readonly rect: StylePixelRect;
  readonly color: string; readonly opacity: number; readonly border_color: string;
  readonly border_width_px: number; readonly corner_radius_px: number;
}

/** Produces controlled bundle bytes, not a published or validated render receipt. */
export async function prepareStyleScene(
  rawContext: ResourceAccessContext,
  rawProfile: ResourceOwnedRevision<StyleSourceBody>,
  rawScene: unknown,
  fonts: StyleFontLoader,
  signal?: AbortSignal,
  presentation?: { readonly overlay: ShotOverlay; readonly content: string },
  loadTaskFont?: LoadTaskStyleFont,
): Promise<PreparedStyleScene> {
  signal?.throwIfAborted();
  const context = snapshotResourceAccessContext(rawContext);
  const original = snapshotResourceOwnerInput(rawProfile, styleSourceRevisionSchema);
  const scene = snapshotResourceOwnerInput(rawScene, styleSceneInputSchema);
  const dependencies = [...styleAssetDependencies(original.body), ...Object.values(scene.components ?? {}).filter((ref): ref is NonNullable<typeof ref> => Boolean(ref))].filter(ref => !sameResourceRevision(ref, original.metadata.ref)).filter((ref, index, all) => all.findIndex(other => sameResourceRevision(other, ref)) === index);
  const sources = scene.style_sources ?? [];
  if (sources.length !== dependencies.length || sources.some(source => !dependencies.some(ref => sameResourceRevision(ref, source.metadata.ref))) || new Set(sources.map(source => canonicalJson(source.metadata.ref))).size !== sources.length) throw new TypeError("Style scene requires exactly its pinned component sources");
  for (const source of [original, ...sources]) {
    requireOwnerScope(context, source.metadata.ref.scope);
    const { digest, ...ref } = source.metadata.ref;
    if (hash(canonicalJson({ metadata: { ...source.metadata, ref }, body: source.body })) !== digest) throw new TypeError("Style profile digest does not match the exact source content");
  }
  const snapshots = [original, ...sources].map(value => ({ ref: value.metadata.ref, body: value.body }));
  const base = materializeStyleSource(original.body, snapshots, original.metadata.ref);
  let effectiveBody = original.body;
  if (scene.components && Object.keys(scene.components).length) {
    if (original.body.schema_version !== 2) throw new TypeError("Upgrade the preserved V1 source before composing new style components");
    const defaults = original.body.style_type === "preset" ? original.body.spec : { schema_version: 1 as const, layout: original.body.style_type === "layout" ? original.metadata.ref : undefined, brand: original.body.style_type === "brand" ? original.metadata.ref : null, art: original.body.style_type === "art" ? original.metadata.ref : null, camera: original.body.style_type === "camera" ? original.metadata.ref : null };
    const spec = { ...defaults, ...scene.components };
    assertStyleComponentLocks(defaults,spec,snapshots);
    effectiveBody = styleAssetBodySchema.parse({ schema_version: 2, style_type: "preset", description: original.body.description, spec });
  }
  // Original preset scope was checked above; task overrides use this task's separately checked scope.
  const profile = { metadata: original.metadata, body: effectiveBody === original.body ? base : materializeStyleSource(effectiveBody, snapshots) };
  if (profile.metadata.ref.kind !== "style") throw new TypeError("Style compilation requires a style owner");
  requireOwnerScope(context, profile.metadata.ref.scope);
  const { digest: _digest, ...ref } = profile.metadata.ref;
  if (profile.body.guidance.reference_images.some(image => !sameResourceIdentity(image.file.owner, ref))) {
    throw new TypeError("Style reference images must belong to this source owner");
  }
  const selectedRules = resolveStyleRules(profile.body, scene.overrides);
  const selectedLayoutRef = effectiveBody.schema_version === 2 && effectiveBody.style_type === "preset" ? effectiveBody.spec.layout : original.metadata.ref;
  const stockShortDramaLayout = scene.layout.kind === "short-drama" && selectedLayoutRef.scope.kind === "global" && isShortDramaCaptionStyle(selectedLayoutRef.id);
  // The generic companion brand is used when a stock layout has no selected brand.
  const hasBrand = effectiveBody.schema_version === 2 && effectiveBody.style_type === "preset" && effectiveBody.spec.brand !== null;
  const textColor = effectiveBody.schema_version === 2 && !hasBrand ? "#FFFFFF" : selectedRules.caption.text_color;
  const designRules: StyleRules = stockShortDramaLayout ? {
    ...selectedRules,
    composition: { ...selectedRules.composition, text_align: "center" },
    caption: { ...selectedRules.caption, max_lines: 2, background: null, text_color: textColor, outline: { color: "#000000", width_px: 4 } },
  } : selectedRules;
  const v2 = original.body.schema_version === 2;
  let layout: StyleLayoutSpecV1 | undefined;
  if (effectiveBody.schema_version === 2) {
    layout = effectiveBody.style_type === "layout" ? effectiveBody.spec : effectiveBody.style_type === "preset" ? findStyleComponent(effectiveBody.spec.layout, "layout", snapshots).spec : defaultStyleLayout;
  }
  const scale = v2 ? (layout?.typography_scale === "short-edge" ? Math.min(scene.output.width, scene.output.height) : scene.output.width) / 1080 : 1;
  const px = (value: number) => Math.max(1, Math.round(value * scale));
  const rules: StyleRules = v2 ? { ...designRules, typography: { ...designRules.typography, title_size_px: px(designRules.typography.title_size_px), body_size_px: px(designRules.typography.body_size_px) }, media: { ...designRules.media, corner_radius_px: Math.round(designRules.media.corner_radius_px * scale) } } : designRules;
  const brand=effectiveBody.schema_version===2?(effectiveBody.style_type==="brand"?effectiveBody.spec:effectiveBody.style_type==="preset"&&effectiveBody.spec.brand?findStyleComponent(effectiveBody.spec.brand,"brand",snapshots).spec:undefined):undefined;
  const color=(role:NonNullable<typeof layout>["title_color"])=>styleBrandColor({...brand??defaultStyleBrand,colors:rules.colors},role);
  // Visibility is an automatic layout default. An explicit recipe's visible
  // copy must produce the measured plane required by the composition kernel.
  const renderScene = scene.layout.kind === "automatic" && layout?.title_visible === false ? { ...scene, title: null } : scene;
  const regions = layoutRegions(profile.body, renderScene, rules, layout?.mode === "fixed");
  const safeArea = captionSafeArea(scene, rules);
  if (scene.caption !== null && !contains(safeArea, regions.regions.caption!)) {
    throw new TypeError("Caption layout must fit the style's safe area");
  }
  const pinnedOwner = { id: ref.id, kind: ref.kind, scope: ref.scope };
  const loadFont = async (font: StyleRules["fonts"][number]) => {
    const owner = font.kind === "attachment" ? font.file.owner : pinnedOwner;
    if (font.kind === "attachment" && ![original, ...sources].some(source => sameResourceIdentity(source.metadata.ref, owner))) throw new TypeError("Style font is outside its exact sources");
    return fonts.load(context, owner, font, signal);
  };
  const presetFont = effectiveBody.schema_version === 2 && effectiveBody.style_type === "preset"
    ? effectiveBody.spec.title_font : undefined;
  const titleFont = presetFont ?? layout?.title_font ?? (profile.body.locked_rules.includes("fonts") ? undefined : scene.title_font);
  const scFont = getPackagedStyleFont("noto-sans-sc");
  let sharedFonts: Promise<LoadedStyleFont[]> | undefined;
  let fallbackFont: Promise<LoadedStyleFont> | undefined;
  const withFallbackFont = async (font: LoadedStyleFont) => font.digest === scFont.digest
    ? [font] : [font, await (fallbackFont ??= loadFont(scFont))];
  const fontsFor = async (role: PreparedStyleTextPlane["role"]) => {
    const isTitle = role === "title" || role === "opening" || role === "ending";
    const pin = isTitle ? scene.title_font_pin : role === "caption" ? scene.subtitle_font_pin : undefined;
    if (pin?.kind === "system") return withFallbackFont(await loadPinnedSystemFont(pin, loadTaskFont, signal));
    if (pin?.kind === "packaged") return withFallbackFont(await loadFont({ kind: pin.kind, id: pin.id, digest: pin.digest }));
    if (isTitle && titleFont) return withFallbackFont(await loadFont(getPackagedStyleFont(titleFont)));
    return sharedFonts ??= Promise.all(rules.fonts.map(loadFont));
  };
  const planes: PreparedStyleTextPlane[] = [];
  const layers: Array<{ kind: "media" } | { kind: "text"; role: "title" | "caption" } | PreparedStyleShape | PreparedStyleLogo> = [];
  const decorations = (placement: "below-media" | "above-media" | "above-text") => {
    for (const item of layout?.decorations ?? []) if (item.placement === placement) {
      const region = item.region, width = scene.output.width, height = scene.output.height;
      // Keep existing inward rounding; positive subpixel decorations retain one canvas pixel.
      const x = Math.min(Math.ceil(region.x * width), width - 1), y = Math.min(Math.ceil(region.y * height), height - 1);
      const rect = { x, y, width: Math.min(width - x, Math.max(1, Math.floor((region.x + region.width) * width) - x)), height: Math.min(height - y, Math.max(1, Math.floor((region.y + region.height) * height) - y)) };
      layers.push({ kind: "shape", id: `style_${scene.shot_id}_${item.id}`, rect, color: color(item.color), opacity: item.opacity, border_color: color(item.border_color), border_width_px: Math.round(item.border_width_px * scale), corner_radius_px: Math.min(Math.round(item.corner_radius_px * scale), Math.floor(Math.min(rect.width, rect.height) / 2)) });
    }
  };
  decorations("below-media");
  for (const role of regions.layers) {
    if (role === "media") {
      layers.push({ kind: "media" });
      decorations("above-media");
    } else if (renderScene[role] !== null) {
      if (!presentation) {
        const textRules = role === "title" && layout ? { ...rules, colors: { ...rules.colors, ink: color(layout.title_color) } } : rules;
        planes.push(await prepareTextPlane(profile, renderScene, textRules, await fontsFor(role), role, regions.regions[role]!, safeArea, layout ? layout.title_background === null ? "transparent" : color(layout.title_background) : undefined, layout?.typography_scale === "short-edge" ? scale : undefined));
      }
      layers.push({ kind: "text", role });
    }
  }
  decorations("above-text");
  if (presentation) {
    const overlay = shotOverlaySchema.parse(presentation.overlay);
    const content = text.unwrap().parse(presentation.content);
    const region = presentationRegion(scene, overlay);
    planes.push(await prepareTextPlane(profile, renderScene, rules, await fontsFor(overlay.kind), overlay.kind, region, region, undefined, Math.min(scene.output.width, scene.output.height) / 1080, { overlay, content }));
  }

  if(brand?.logo&&layout?.logo!==null){
    const file=brand.logo;
    const owner=effectiveBody.schema_version===2&&effectiveBody.style_type==="preset"?effectiveBody.spec.brand:original.metadata.ref;
    if(!owner||!sameResourceIdentity(file.owner,owner))throw new TypeError("Logo is outside its exact brand component owner");
    const spec=layout?.logo??{region:{x:0.82,y:0.03,width:0.12,height:0.08},fit:"contain" as const,opacity:1,corner_radius_px:0};
    const x=Math.ceil(spec.region.x*scene.output.width),y=Math.ceil(spec.region.y*scene.output.height);
    const rect={x,y,width:Math.floor((spec.region.x+spec.region.width)*scene.output.width)-x,height:Math.floor((spec.region.y+spec.region.height)*scene.output.height)-y};
    if(rect.width<1||rect.height<1)throw new TypeError("Logo has no visible pixels at this output size");
    layers.push({kind:"logo",id:`style_${scene.shot_id}_logo`,file,rect,fit:spec.fit,opacity:spec.opacity,corner_radius_px:Math.min(Math.round(spec.corner_radius_px*scale),Math.floor(Math.min(rect.width,rect.height)/2))});
  }
  signal?.throwIfAborted();
  return {
    profile: profile.metadata.ref, input: scene, background: rules.colors.surface,
    media: { source: scene.media, rect: regions.regions.media!, ...rules.media },
    layers, text_planes: planes,...(original.body.schema_version===2&&original.body.style_type==="brand"?{companion_policy:"brand-layout-companion-1" as const}:{}),
  };
}

async function loadPinnedSystemFont(
  pin: Extract<TaskFontPin, { kind: "system" }>, load: LoadTaskStyleFont | undefined, signal?: AbortSignal,
): Promise<LoadedStyleFont> {
  if (!load) throw new TypeError("Pinned system font requires a task font loader");
  const source = await load(pin, signal);
  signal?.throwIfAborted();
  if (!(source instanceof Uint8Array) || source.byteLength === 0 || source.byteLength > MAX_TEMPLATE_BLOB_BYTES) {
    throw new TypeError("Pinned system font exceeds the render byte boundary");
  }
  const bytes = new Uint8Array(source);
  const digest = hash(bytes);
  if (digest !== pin.resource.digest) throw new TypeError("Pinned system font bytes differ from the task digest");
  validateStyleSourceBinary("font/woff", bytes);
  return { family: pin.name, bytes, digest, media_type: "font/woff", license: "unspecified" };
}

function layoutRegions(profile: StyleProfileBody, scene: StyleSceneInput, rules: StyleRules, fixed = false) {
  let recipe: StyleLayoutRecipe | undefined;
  if (scene.layout.kind === "regions") recipe = scene.layout.recipe;
  else if (scene.layout.kind === "recipe") {
    const id = scene.layout.id;
    recipe = profile.layout_recipes.find(candidate => candidate.id === id);
    if (!recipe) throw new TypeError("Requested style recipe is unavailable");
  } else {
    // The new source body explicitly opts in. Existing optional recipes retain
    // their original automatic behavior and cached projection identity.
    recipe = fixed ? profile.layout_recipes[0] : profile.layout_recipes.find(candidate => candidate.id === "onepix.authored-layout-v1");
  }
  const { width, height } = scene.output;
  if (!recipe) {
    const padding = { compact: 0.04, balanced: 0.06, spacious: 0.08 }[rules.composition.density];
    const marginX = Math.ceil(width * padding), marginY = Math.ceil(height * padding);
    const safe = captionSafeArea(scene, rules);
    const size = scene.subtitle_typography?.size_px ?? rules.typography.body_size_px;
    const captionHeight = Math.min(safe.height, Math.ceil(size * rules.typography.body_line_height * rules.caption.max_lines) + 2 * textInset(size));
    const caption = { ...safe, y: safe.y + safe.height - captionHeight, height: captionHeight };
    const titleHeight = Math.max(1, Math.min(Math.floor(height * 0.3), (scene.caption === null ? height - marginY : caption.y) - marginY));
    return {
      regions: {
        media: { x: 0, y: 0, width, height },
        title: { x: marginX, y: marginY, width: width - marginX * 2, height: titleHeight },
        caption,
      },
      layers: ["media", "title", "caption"] as const,
    };
  }
  if (!recipe.regions.media || (scene.title !== null && !recipe.regions.title) || (scene.caption !== null && !recipe.regions.caption)) {
    throw new TypeError("Selected recipe has no region for required scene content");
  }
  const regions: Partial<Record<"media" | "title" | "caption", StylePixelRect>> = {};
  for (const role of recipe.layers) {
    const normalized = recipe.regions[role]!;
    const x = Math.ceil(normalized.x * width), y = Math.ceil(normalized.y * height);
    const rect = {
      x, y,
      width: Math.floor((normalized.x + normalized.width) * width) - x,
      height: Math.floor((normalized.y + normalized.height) * height) - y,
    };
    if (rect.width <= 0 || rect.height <= 0) throw new TypeError("Recipe region has no visible pixels at this output size");
    regions[role] = rect;
  }
  return { regions, layers: recipe.layers };
}

function captionSafeArea(scene: StyleSceneInput, rules: StyleRules): StylePixelRect {
  const { width, height } = scene.output;
  const area = rules.caption.safe_area;
  const x = Math.ceil(width * area.left), y = Math.ceil(height * area.top);
  const rect = {
    x, y, width: Math.floor(width * (1 - area.right)) - x,
    height: Math.floor(height * (1 - area.bottom)) - y,
  };
  if (rect.width <= 0 || rect.height <= 0) throw new TypeError("Caption safe area has no visible pixels");
  return rect;
}

function presentationRegion(scene: StyleSceneInput, overlay: ShotOverlay): StylePixelRect {
  const vertical = overlay.kind === "character";
  const rect = vertical
    ? { x: overlay.placement === "left" ? 0.055 : 0.755, y: 0.14, width: 0.19, height: 0.52 }
    : { x: 0.255, y: overlay.kind === "opening" ? 0.25 : 0.33, width: 0.49, height: 0.29 };
  const { width, height } = scene.output;
  return { x: Math.ceil(rect.x * width), y: Math.ceil(rect.y * height), width: Math.floor(rect.width * width), height: Math.floor(rect.height * height) };
}

function presentationFontSize(content: string, region: StylePixelRect, vertical: boolean, scale: number): number {
  const defaultSize = Math.max(1, Math.round((vertical ? 37 : 68) * scale));
  const minSize = Math.max(1, Math.round((vertical ? 24 : 32) * scale));
  const lineExtent = vertical ? region.height : region.width;
  const blockExtent = vertical ? region.width : region.height;
  const lengths = content.split("\n").map(line => [...line].length);
  // Allow one full em per character for CJK copy. The native host still
  // checks the actual glyph bounds, wrapping and font readiness.
  for (let size = defaultSize; size > minSize; size--) {
    const columns = Math.max(1, Math.floor((lineExtent - size / 2) / (size * 1.08)));
    const lines = lengths.reduce((count, length) => count + Math.max(1, Math.ceil(length / columns)), 0);
    if (lines <= 6 && lines * size * 1.42 + size / 2 <= blockExtent) return size;
  }
  return minSize;
}

async function prepareTextPlane(
  profile: ResourceOwnedRevision<StyleProfileBody>, scene: StyleSceneInput, rules: StyleRules,
  fonts: readonly LoadedStyleFont[], role: PreparedStyleTextPlane["role"], region: StylePixelRect, safeArea: StylePixelRect,
  titleBackground?: string,
  textScale = scene.output.width / 1080,
  presentation?: { readonly overlay: ShotOverlay; readonly content: string },
): Promise<PreparedStyleTextPlane> {
  const content = presentation?.content ?? (role === "title" || role === "caption" ? scene[role] : null);
  if (content === null) throw new TypeError("Text plane has no authored content");
  const { width, height } = scene.output;
  const vertical = presentation?.overlay.kind === "character";
  const custom = role === "caption" ? scene.subtitle_typography : role === "character" ? undefined : scene.title_typography;
  const weight = custom?.weight ?? (role === "title" || presentation ? rules.typography.title_weight : 400);
  const size = custom?.size_px ?? (presentation ? presentationFontSize(content, region, vertical, textScale)
    : role === "title" ? rules.typography.title_size_px : rules.typography.body_size_px);
  const captionFit = role === "caption" && !profile.body.locked_rules.includes("typography") ? {
    policy: "caption-font-1",
    basis: textScale === scene.output.width / 1080 ? "width" : "short-edge",
    min_size_px: Math.min(size, Math.max(Math.ceil(size / 2), Math.ceil(24 * textScale))),
    max_lines: rules.caption.max_lines,
  } : undefined;
  const outline = presentation ? { width_px: vertical ? 3 : 5, color: "#000000" }
    : role === "caption" ? rules.caption.outline : undefined;
  const stroke = outline ? Math.max(1, Math.round(outline.width_px * textScale)) : 0;
  const strokeInset = Math.ceil(stroke / 2);
  const outlineCss = outline ? `-webkit-text-stroke:${stroke}px ${outline.color};paint-order:stroke fill;` : "";
  const inset = Math.max(textInset(size), strokeInset);
  const panel = presentation ? undefined : rules.typography.panel;
  const bottomCaption = role === "caption" && scene.layout.kind === "short-drama" && outline !== undefined;
  const bottomCss = `top:auto;bottom:${height - region.y - region.height}px;`;
  const panelCss = panel === undefined ? "" :
    `padding:${Math.max(Math.ceil(size * panel.vertical_padding_em), strokeInset)}px ${Math.max(Math.ceil(size * panel.horizontal_padding_em), strokeInset)}px;height:auto;max-height:${region.height}px;` +
    (role === "title" || bottomCaption ? bottomCss : "");
  const anchorCss = bottomCaption && panel === undefined ? `height:auto;max-height:${region.height}px;${bottomCss}` : "";
  const lineHeight = presentation ? 1.42 : role === "title" ? rules.typography.title_line_height : rules.typography.body_line_height;
  const background = presentation ? "transparent" : role === "title" ? titleBackground ?? rules.colors.surface : rules.caption.background ?? "transparent";
  const color = custom?.color ?? (presentation ? "#FFFFFF" : role === "title" ? rules.colors.ink : rules.caption.text_color);
  const presentationCss = !presentation ? "" : vertical
    ? "writing-mode:vertical-rl;text-orientation:mixed;text-align:start;letter-spacing:0.06em;"
    : "text-align:center;letter-spacing:0.04em;";
  const synthesis = [custom?.weight === undefined ? "" : "weight", custom?.italic ? "style" : ""].filter(Boolean).join(" ");
  const customFontCss = (custom?.italic === undefined ? "" : `font-style:${custom.italic ? "italic" : "normal"};`)
    + (synthesis ? `font-synthesis:${synthesis};` : "");
  const fontDescriptors = fonts.map((font, index) => ({
    family: `onePixStyle${index}`, path: parseLogicalPath(`fonts/${font.digest}.${font.media_type === "font/woff2" ? "woff2" : "woff"}`), style: "normal" as const,
    // A static face needs its regular descriptor for the native renderer to synthesize explicit bold.
    weight: custom?.weight === undefined || variablePackagedFonts.has(font.digest) ? weight : 400,
  }));
  const css = [
    ...fontDescriptors.map(font => `@font-face{font-family:"${font.family}";src:url("../${font.path}");font-style:normal;font-weight:${font.weight};font-display:block;}`),
    `html,body{margin:0;width:${width}px;height:${height}px;background:transparent;overflow:hidden;font-synthesis:none;}`,
    `.text{box-sizing:border-box;position:absolute;left:${region.x}px;top:${region.y}px;width:${region.width}px;height:${region.height}px;margin:0;padding:${inset}px ${strokeInset}px;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;font-family:${fontDescriptors.map(font => `"${font.family}"`).join(",")};font-size:${size}px;font-weight:${weight};${customFontCss}line-height:${lineHeight};letter-spacing:${rules.typography.letter_spacing_em}em;text-align:${rules.composition.text_align};color:${color};background:${background};${outlineCss}${panelCss}${anchorCss}${presentationCss}}`,
  ].join("\n");
  const files: Array<{ record: TemplateFileRecord; bytes: Uint8Array }> = [];
  const add = (path: string, bytes: Uint8Array, mediaType: TemplateFileRecord["mediaType"], license = "Apache-2.0") => {
    files.push({ bytes: new Uint8Array(bytes), record: { path: parseLogicalPath(path), mediaType, license, sha256: hash(bytes), size: bytes.byteLength } });
  };
  const fitAttributes = captionFit === undefined ? "" : ` data-onepix-fit="${captionFit.policy}" data-onepix-fit-basis="${captionFit.basis}" data-onepix-fit-min-size="${captionFit.min_size_px}" data-onepix-fit-max-lines="${captionFit.max_lines}"`;
  add("index.html", new TextEncoder().encode(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./styles/text.css"></head><body><div class="text" data-onepix-field="${role}"${fitAttributes}></div></body></html>`), "text/html");
  add("styles/text.css", new TextEncoder().encode(css), "text/css");
  for (const [index, font] of fonts.entries()) {
    const path = fontDescriptors[index]!.path;
    if (!files.some(file => file.record.path === path)) add(path, font.bytes, font.media_type, font.license);
  }
  const identity = hash(canonicalJson({ profile: profile.metadata.ref, scene, rules, role, region, fonts: fonts.map(font => font.digest), ...(captionFit === undefined ? {} : { caption_fit: captionFit }), ...(presentation === undefined ? {} : { overlay: presentation.overlay, content }) }));
  const descriptor = {
    schemaVersion: 1, id: `onepix.${width}x${height}.style-${identity}`, version: "1.0.0",
    digest: "0".repeat(64), displayName: `${profile.metadata.name}: ${role}`, hidden: true,
    canvas: { dpr: 1, width, height }, category: "static", entry: "index.html",
    capabilities: { inputs: [], media: [] },
    agentMetadata: { compatibleInputs: [], summary: "Controlled independent text plane", tags: ["style", role], visualTraits: ["transparent-plane"] },
    assets: [], fonts: fontDescriptors,
    parameters: { [role]: { type: "string", enum: [content] } }, files: files.map(file => file.record),
  };
  const manifest = parseTemplateManifest({ ...descriptor, digest: await computeTemplateBundleDigest(descriptor) });
  return {
    role, content, region,
    safe_area: presentation || role === "caption" ? safeArea : { x: 0, y: 0, width, height },
    max_lines: role === "caption" ? rules.caption.max_lines : presentation ? 6 : 256,
    ...(vertical ? { writing_mode: "vertical" as const } : {}),
    font_digests: fonts.map(font => font.digest), manifest, files,
  };
}

function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

// Reserve vertical leading without changing a locked font size or line height.
// Unusual custom fonts still require the actual measured-layout validation.
function textInset(size: number): number { return Math.ceil(size * 0.2); }

function contains(outer: StylePixelRect, inner: StylePixelRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}
