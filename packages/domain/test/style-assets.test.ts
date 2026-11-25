import { describe, expect, it } from "vitest";
import { defaultStyleBrand, defaultStyleLayout, materializeStyleSource, resolveStyleSelection, styleAssetBodySchema, styleSelectionSchema, styleAssetDependencies, styleParameterEffects } from "../src/style-assets.js";

const ref = (id: string, scope: { kind: "global" } | { kind: "project"; project_id: string } = { kind: "global" }) => ({ kind: "style" as const, id, scope, revision: 1, digest: "a".repeat(64) });
const layout = { schema_version: 2 as const, style_type: "layout" as const, description: "Layout", spec: defaultStyleLayout };
const brand = { schema_version: 2 as const, style_type: "brand" as const, description: "Brand", spec: defaultStyleBrand };
const preset = (id = "layout") => ({ schema_version: 2 as const, style_type: "preset" as const, description: "Preset", spec: { schema_version: 1 as const, layout: ref(id), brand: ref("brand"), art: null, camera: null } });

describe("typed style assets", () => {
  it("stores distinct exact title and caption fonts without accepting filesystem paths", () => {
    const title = { kind: "system", name: "宋体-简", resource: { schema_version: 1, task_id: `task_${"a".repeat(26)}`, id: `res_${"b".repeat(26)}`, digest: "c".repeat(64) } };
    const subtitle = { kind: "packaged", name: "Noto Sans SC", id: "noto-sans-sc", digest: "d".repeat(64) };
    const selection = { schema_version: 1, title_font_pin: title, subtitle_font_pin: subtitle };
    expect(styleSelectionSchema.parse(selection)).toEqual(selection);
    expect(styleSelectionSchema.safeParse({ ...selection, title_font_pin: { ...title, path: "/System/font.ttc" } }).success).toBe(false);
  });

  it("validates independent local text appearance properties", () => {
    const selection = { schema_version: 1, title_typography: { color: "#F5E8CE", size_px: 76, weight: 700 }, subtitle_typography: { size_px: 36, italic: true } };
    expect(styleSelectionSchema.parse(selection)).toEqual(selection);
    expect(styleSelectionSchema.safeParse({ ...selection, subtitle_typography: { color: "url(file)", weight: 50 } }).success).toBe(false);
  });
  it("allows deliberate title visibility and bounded typography scaling without changing unspecified layout fields", () => {
    const spec = { ...defaultStyleLayout, title_visible: false, typography_scale: "short-edge" };
    expect(styleAssetBodySchema.parse({ ...layout, spec })).toMatchObject({ spec: { title_visible: false, typography_scale: "short-edge" } });
    expect(styleAssetBodySchema.parse(layout).spec).not.toHaveProperty("title_visible");
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...spec, typography_scale: "arbitrary" } }).success).toBe(false);
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...spec, title_visible: "false" } }).success).toBe(false);
  });

  it.each(["brand-replace","brand-clear","brand-unlock","layout-replace","layout-clear","layout-unlock","shot-brand","shot-layout"])("rejects inherited component lock violations: %s",mode=>{
    const lockedBrand={...brand,spec:{...brand.spec,colors:{...brand.spec.colors,accent:"#123456"},locked:["colors" as const]}};
    const lockedLayout={...layout,spec:{...layout.spec,typography:{...layout.spec.typography,title_size_px:99},locked:["typography" as const]}};
    const otherBrand={...brand,spec:{...brand.spec,colors:mode==="brand-unlock"?lockedBrand.spec.colors:{...brand.spec.colors,accent:"#654321"}}};
    const otherLayout={...layout,spec:{...layout.spec,typography:mode==="layout-unlock"?lockedLayout.spec.typography:{...layout.spec.typography,title_size_px:120}}};
    const root={...preset(),spec:{...preset().spec,brand:ref("locked-brand"),layout:ref("locked-layout")}};
    const assets=[{ref:ref("preset"),body:root},{ref:ref("locked-brand"),body:lockedBrand},{ref:ref("locked-layout"),body:lockedLayout},{ref:ref("other-brand"),body:otherBrand},{ref:ref("other-layout"),body:otherLayout}];
    const slot=mode.includes("brand")?"brand":"layout",value=mode.endsWith("clear")?null:ref(`other-${slot}`);
    const selection=mode.startsWith("shot")?{schema_version:1 as const,components:{brand:ref("locked-brand"),layout:ref("locked-layout")},shots:[{shot_id:"s",components:{[slot]:value}}]}:{schema_version:1 as const,preset:ref("preset"),components:{[slot]:value}};
    expect(()=>resolveStyleSelection({selection,neutral:ref("neutral"),assets})).toThrow(/locked/u);
  });
  it("keeps layout geometry and brand tokens independently reusable", () => {
    expect(styleAssetBodySchema.parse(layout).style_type).toBe("layout");
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...layout.spec, colors: defaultStyleBrand.colors } }).success).toBe(false);
    const profile = materializeStyleSource(preset(), [{ ref: ref("layout"), body: layout }, { ref: ref("brand"), body: brand }], ref("preset"));
    expect(profile.rules.colors.accent).toBe("#FF5A36");
    expect(profile.rules.typography.title_size_px).toBe(72);
    expect(styleAssetDependencies(preset())).toEqual([ref("layout"), ref("brand")]);
  });

  it("rejects nested presets and changed exact component revisions", () => {
    expect(() => materializeStyleSource(preset(), [{ ref: ref("layout"), body: preset() }, { ref: ref("brand"), body: brand }], ref("preset"))).toThrow(/layout/u);
    expect(() => materializeStyleSource(preset(), [{ ref: { ...ref("layout"), digest: "b".repeat(64) }, body: layout }], ref("preset"))).toThrow(/exact/u);
  });

  it("rejects private cross-project and global-to-project component references", () => {
    const foreign = ref("brand", { kind: "project", project_id: "project_00000000000000000000000001" });
    const body = { ...preset(), spec: { ...preset().spec, brand: foreign } };
    expect(() => materializeStyleSource(body, [{ ref: ref("layout"), body: layout }, { ref: foreign, body: brand }], ref("preset"))).toThrow(/scope/u);
  });

  it("bounds decorations, design pixels and generated style references", () => {
    const decoration = { id: "accent-line", kind: "rect", region: { x: 0.05, y: 0.05, width: 0.01, height: 0.2 }, color: "accent", opacity: 1, border_width_px: 0, border_color: "accent", corner_radius_px: 0, placement: "above-media" };
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...layout.spec, decorations: [decoration] } }).success).toBe(true);
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...layout.spec, decorations: Array.from({ length: 9 }, (_, i) => ({ ...decoration, id: `line-${i}` })) } }).success).toBe(false);
    expect(styleAssetBodySchema.safeParse({ ...layout, spec: { ...layout.spec, decorations: [{ ...decoration, border_width_px: 17 }] } }).success).toBe(false);
  });

  it("replaces slots with stable shot overrides and null stops default inheritance", () => {
    const assets = [{ ref: ref("preset"), body: preset() }, { ref: ref("layout"), body: layout }, { ref: ref("brand"), body: brand }];
    const resolved = resolveStyleSelection({ selection: { schema_version: 1, preset: ref("preset"), components: { brand: null }, shots: [{ shot_id: "shot-2", components: { layout: null } }] }, neutral: ref("neutral"), assets });
    expect(resolved.task.brand).toEqual({ ref: null, origin: "task" });
    expect(resolved.task.layout).toEqual({ ref: ref("layout"), origin: "preset" });
    expect(resolved.shots[0]?.slots.layout).toEqual({ ref: ref("neutral"), origin: "shot" });
    expect(resolved.shots[0]?.slots.brand.ref).toBeNull();
  });

  it("rejects duplicate stable shots and more than 64 unique revisions", () => {
    const selection = { schema_version: 1, shots: [{ shot_id: "s", components: {} }, { shot_id: "s", components: {} }] };
    expect(styleSelectionSchema.safeParse(selection).success).toBe(false);
    expect(styleSelectionSchema.safeParse({ schema_version: 1, shots: Array.from({ length: 64 }, (_, i) => ({ shot_id: `s-${i}`, components: { art: ref(`art-${i}`) } })), components: { brand: ref("brand") } }).success).toBe(false);
  });

  it("reports controls with no consumer as inapplicable", () => {
    const effects = styleParameterEffects(defaultStyleLayout);
    expect(effects.find(effect => effect.path === "brand.colors.accent")?.state).toBe("not-applicable");
    expect(effects.find(effect => effect.path === "brand.colors.muted")?.state).toBe("applicable");
    expect(styleParameterEffects({ ...defaultStyleLayout, mode: "fixed" }).find(effect => effect.path === "layout.composition.density")?.state).toBe("not-applicable");
  });
});

it("describes every editable parameter family with units, consumer and local invalidation",()=>{
 const effects=styleParameterEffects(defaultStyleLayout);
 for(const path of ["layout.composition.text_align","layout.media.fit","layout.typography.title_size_px","layout.typography.panel.height","layout.decorations.*.opacity","layout.logo.region","brand.fonts","brand.logo","art.lighting","art.reference_images","camera.motion","camera.transition"]){
  expect(effects.find(effect=>effect.path===path),path).toMatchObject({consumer:expect.any(String),unit:expect.any(String),invalidation:expect.any(String),evidence:expect.any(String)});
 }
});

it("resolves a bounded additional brand palette role without changing a preserved caption color",()=>{
 const extended={...brand,spec:{...defaultStyleBrand,palette:["#AB1212"]}};
 const selected={...layout,spec:{...defaultStyleLayout,caption:{...defaultStyleLayout.caption,text_color:"palette-0"}}};
 const profile=materializeStyleSource(preset(),[{ref:ref("layout"),body:selected as typeof layout},{ref:ref("brand"),body:extended}],ref("preset"));
 expect(profile.rules.caption.text_color).toBe("#AB1212");
 expect(()=>materializeStyleSource(preset(),[{ref:ref("layout"),body:selected as typeof layout},{ref:ref("brand"),body:brand}],ref("preset"))).toThrow();
});
