import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { validateTemplateParameters } from "../src/template-bundle/parameters.js";
import { getPackagedStyleFont, StyleFontLoader } from "../src/node/style-font-loader.js";
import { prepareStyleScene } from "../src/node/style-profile-compiler.js";
import { StylePlanePublisher } from "../src/node/style-plane-publisher.js";
import { ImmutableTemplateBundleLoader } from "../src/node/bundle-loader.js";

import { styleProfileBodySchema, defaultStyleLayout, defaultStyleBrand, type StyleSourceBody } from "@onepix/domain";
import { resourceContentDigest } from "../../persistence/src/resource-owner-store.js";
import { context, source, scene, scDigest, systemFontFixture } from "./style-profile-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fonts() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-prepare-"))); roots.push(root);
  return new StyleFontLoader({ packagedRoot: resolve("resources"), files: new FileResourceAttachmentStore({ root, isSystemId: () => false }) });
}

it("prefers a manual title font and keeps the shared dialogue font stack", async () => {
  const original = source();
  const body = { schema_version: 2 as const, style_type: "layout" as const, description: "Manual typography",
    spec: { ...defaultStyleLayout, title_font: "smiley-sans" as const } };
  const profile = { metadata: { ...original.metadata, ref: {
    ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body }),
  } }, body };
  const input = { ...scene(), title_font: "lxgw-marker-gothic", title: "会长大的宝藏", caption: "找到线索了。" };
  const loader = await fonts();
  const prepared = await prepareStyleScene(context, profile, input, loader);
  const caption = prepared.text_planes.find(plane => plane.role === "caption")!;
  const title = prepared.text_planes.find(plane => plane.role === "title")!;
  expect(caption.font_digests).toContain(scDigest);
  expect(title.font_digests).not.toEqual(caption.font_digests);
  expect(title.font_digests[0]).toBe(getPackagedStyleFont("smiley-sans").digest);
  expect(title.font_digests[1]).toBe(scDigest);
  const overlay = { kind: "opening" as const, id: "opening", series_title: input.title, start_frame: 0, duration_frames: 24 };
  const opening = await prepareStyleScene(context, profile, input, loader, undefined, { overlay, content: input.title });
  expect(opening.text_planes.find(plane => plane.role === "opening")?.font_digests).toEqual(title.font_digests);
  const neutralBody = { ...body, spec: defaultStyleLayout };
  const neutral = { metadata: { ...original.metadata, ref: {
    ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body: neutralBody }),
  } }, body: neutralBody };
  const automatic = await prepareStyleScene(context, neutral, input, loader);
  const autoTitle = automatic.text_planes.find(plane => plane.role === "title")!;
  expect(autoTitle.font_digests[0]).toBe(getPackagedStyleFont("lxgw-marker-gothic").digest);
  expect(autoTitle.font_digests[1]).toBe(scDigest);
  const character = { kind: "character" as const, id: "intro", name: "木木", role_id: "mumu", placement: "right" as const, start_frame: 0, duration_frames: 24 };
  const characterScene = await prepareStyleScene(context, profile, input, loader, undefined, { overlay: character, content: character.name });
  expect(characterScene.text_planes.find(plane => plane.role === "character")?.font_digests).toEqual(caption.font_digests);
  await expect(prepareStyleScene(context, neutral, { ...input, title_font: "../fonts/untrusted" }, loader)).rejects.toThrow();
});

it("uses separate pinned faces in compiled title cards and subtitles", async () => {
  const loader = await fonts();
  const title = { ...getPackagedStyleFont("smiley-sans"), name: "Smiley Sans" };
  const titleBytes = await readFile("resources/fonts/smiley-sans.woff2");
  const subtitle = systemFontFixture();
  const input = {
    ...scene(), title_font: "ma-shan-zheng",
    title_font_pin: title,
    subtitle_font_pin: subtitle.pin,
  };
  const load = async () => subtitle.bytes;
  const prepared = await prepareStyleScene(context, source(), input, loader, undefined, undefined, load);
  for (const [role, digest, expected] of [
    ["title", title.digest, titleBytes], ["caption", subtitle.pin.resource.digest, subtitle.bytes],
  ] as const) {
    const plane = prepared.text_planes.find(plane => plane.role === role)!;
    expect(plane.font_digests).toEqual([digest, scDigest]);
    const path = plane.manifest.fonts[0]!.path;
    const file = plane.files.find(file => file.record.path === path)!;
    expect(Buffer.compare(file.bytes, expected)).toBe(0);
  }
  for (const kind of ["opening", "ending"] as const) {
    const overlay = { kind, id: kind, series_title: input.title, start_frame: 0, duration_frames: 24 };
    const prepared = await prepareStyleScene(context, source(), input, loader, undefined, { overlay, content: input.title }, load);
    expect(prepared.text_planes[0]).toMatchObject({ role: kind, font_digests: [title.digest, scDigest] });
  }
  const overlay = { kind: "character" as const, id: "character", name: "木木", role_id: "mumu", placement: "right" as const, start_frame: 0, duration_frames: 24 };
  const character = await prepareStyleScene(context, source(), input, loader, undefined, { overlay, content: overlay.name }, load);
  expect(character.text_planes[0]).toMatchObject({ role: "character", font_digests: [scDigest] });
});

it("rejects selected system font bytes that differ from the task pin", async () => {
  const { pin, bytes } = systemFontFixture();
  const input = { ...scene(), subtitle_font_pin: pin };
  const changed = new Uint8Array(bytes);
  changed[changed.length - 1] = 1;
  await expect(prepareStyleScene(context, source(), input, await fonts(), undefined, undefined, async () => changed))
    .rejects.toThrow(/digest/u);
});

it("rejects malformed WOFF bytes even when they match the font pin", async () => {
  const { pin } = systemFontFixture();
  const bytes = Buffer.from("wOFF");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const input = { ...scene(), subtitle_font_pin: { ...pin, resource: { ...pin.resource, digest } } };
  await expect(prepareStyleScene(context, source(), input, await fonts(), undefined, undefined, async () => bytes))
    .rejects.toThrow(/Invalid WOFF/u);
});

it("applies independent title and subtitle formatting in output pixels", async () => {
  const original = source();
  const body: StyleSourceBody = { schema_version: 2, style_type: "layout", description: "Output typography", spec: defaultStyleLayout };
  const profile = { metadata: { ...original.metadata, ref: {
    ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body }),
  } }, body };
  const output = { width: 540, height: 960 };
  const base = { ...scene(), output, title_font: "smiley-sans" };
  const input = {
    ...base,
    title_typography: { color: "#FEDCBA", size_px: 62, weight: 700, italic: true },
    subtitle_typography: { color: "#123456", size_px: 44, weight: 500, italic: false },
  };
  const loader = await fonts();
  const prepared = await prepareStyleScene(context, profile, input, loader);
  const baseline = await prepareStyleScene(context, profile, base, loader);
  const css = (plane: (typeof prepared.text_planes)[number]) =>
    new TextDecoder().decode(plane.files.find(file => file.record.path === "styles/text.css")!.bytes);
  const title = prepared.text_planes.find(plane => plane.role === "title")!;
  const caption = prepared.text_planes.find(plane => plane.role === "caption")!;
  expect(css(title)).toContain("font-size:62px");
  expect(css(title)).toContain("color:#FEDCBA");
  expect(css(title)).toContain("font-weight:700");
  expect(css(title)).toContain("font-style:italic");
  expect(css(title)).toContain("font-synthesis:weight style");
  expect(title.manifest.fonts[0]).toMatchObject({ style: "normal", weight: 400 });
  expect(css(caption)).toContain("font-size:44px");
  expect(css(caption)).toContain("color:#123456");
  expect(css(caption)).toContain("font-weight:500");
  expect(css(caption)).toContain("font-style:normal");
  expect(caption.manifest.fonts[0]).toMatchObject({ style: "normal", weight: 500 });
  expect(caption.region.height).toBeGreaterThan(baseline.text_planes.find(plane => plane.role === "caption")!.region.height);
  for (const kind of ["opening", "ending"] as const) {
    const overlay = { kind, id: kind, series_title: input.title, start_frame: 0, duration_frames: 24 };
    const presentation = await prepareStyleScene(context, profile, input, loader, undefined, { overlay, content: input.title });
    expect(css(presentation.text_planes[0]!)).toContain("font-size:62px");
    expect(css(presentation.text_planes[0]!)).toContain("color:#FEDCBA");
    expect(css(presentation.text_planes[0]!)).toContain("font-weight:700");
    expect(css(presentation.text_planes[0]!)).toContain("font-style:italic");
  }
  const overlay = { kind: "character" as const, id: "character", name: "木木", role_id: "mumu", placement: "right" as const, start_frame: 0, duration_frames: 24 };
  const character = await prepareStyleScene(context, profile, input, loader, undefined, { overlay, content: overlay.name });
  const originalCharacter = await prepareStyleScene(context, profile, base, loader, undefined, { overlay, content: overlay.name });
  expect(css(character.text_planes[0]!)).toBe(css(originalCharacter.text_planes[0]!));
});

it("keeps an explicitly authored recipe title when the automatic layout hides titles",async()=>{
 const original=source(),body:StyleSourceBody={schema_version:2,style_type:"layout",description:"Automatic drama layout without a heading",spec:{...defaultStyleLayout,title_visible:false}};
 const profile={metadata:{...original.metadata,ref:{...original.metadata.ref,digest:resourceContentDigest({metadata:original.metadata,body})}},body};
 const input={...scene(),title:"Original source",caption:"Verify the original source date.",layout:{kind:"regions" as const,recipe:{id:"video-caption",description:"Explicit title and caption",regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.07,y:0.67,width:0.86,height:0.11},caption:{x:0.07,y:0.78,width:0.86,height:0.13}},layers:["media","title","caption"] as ("media"|"title"|"caption")[]}}};
 const loader=await fonts(),prepared=await prepareStyleScene(context,profile,input,loader);
 expect(prepared.text_planes.map(plane=>({role:plane.role,content:plane.content}))).toEqual([{role:"title",content:"Original source"},{role:"caption",content:"Verify the original source date."}]);
 const automatic=await prepareStyleScene(context,profile,{...input,layout:{kind:"automatic"}},loader);
 expect(automatic.text_planes.map(plane=>plane.role)).toEqual(["caption"]);
 expect(profile.body).toEqual(body);
});

it("compiles V2 brand roles into visible decorations and scales typography from 1080", async () => {
  const original = source();
  const body: StyleSourceBody = { schema_version: 2, style_type: "layout", description: "Accent rule", spec: { ...defaultStyleLayout, decorations: [{ id: "accent-rule", kind: "line", region: { x: 0.1, y: 0.1, width: 0.3, height: 0.01 }, color: "accent", opacity: 0.8, border_color: "ink", border_width_px: 2, corner_radius_px: 0, placement: "above-media" }] } };
  const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
  const prepared = await prepareStyleScene(context, profile, { ...scene(), output: { width: 540, height: 960 } }, await fonts());
  expect(prepared.layers[1]).toMatchObject({ kind: "shape", color: "#FF5A36", opacity: 0.8, rect: { x: 54, y: 96, width: 162, height: 9 }, border_width_px: 1 });
  const css = new TextDecoder().decode(prepared.text_planes[0]!.files.find(file => file.record.path === "styles/text.css")!.bytes);
  expect(css).toContain("font-size:36px");
  expect(defaultStyleBrand.colors.accent).toBe("#FF5A36");
});
it.each([
  { name: "neutral accent at landscape preview size", output: { width: 640, height: 360 }, region: { x: 0.06, y: 0.065, width: 0.18, height: 0.004 }, rect: { x: 39, y: 24, width: 114, height: 1 } },
  { name: "subpixel positive rectangle on the minimum canvas", output: { width: 16, height: 16 }, region: { x: 0.25, y: 0.35, width: 0.00001, height: 0.00001 }, rect: { x: 4, y: 6, width: 1, height: 1 } },
  { name: "positive rectangle against right and bottom edges", output: { width: 640, height: 360 }, region: { x: 0.9999, y: 0.9999, width: 0.0001, height: 0.0001 }, rect: { x: 639, y: 359, width: 1, height: 1 } },
  { name: "an already visible rectangle", output: { width: 640, height: 360 }, region: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, rect: { x: 64, y: 72, width: 192, height: 36 } },
])("keeps a bounded visible pixel for $name", async ({ output, region, rect }) => {
  const original = source();
  const body: StyleSourceBody = { schema_version: 2, style_type: "layout", description: "Positive normalized decoration", spec: { ...defaultStyleLayout, decorations: [{ id: "accent-rule", kind: "line", region, color: "accent", opacity: 1, border_color: "accent", border_width_px: 0, corner_radius_px: 0, placement: "above-media" }] } };
  const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
  const input = { ...scene(), output, title: null, caption: null };
  const prepared = await prepareStyleScene(context, profile, input, await fonts());

  expect(prepared.layers.find(layer => layer.kind === "shape")).toMatchObject({ rect });
  expect(rect.x + rect.width).toBeLessThanOrEqual(output.width);
  expect(rect.y + rect.height).toBeLessThanOrEqual(output.height);
  expect(profile.body).toEqual(body);
});

it.each([
  { x: 0.1, y: 0.1, width: 0, height: 0.1 },
  { x: 0.1, y: 0.1, width: 0.1, height: 0 },
  { x: -0.01, y: 0.1, width: 0.1, height: 0.1 },
  { x: 0.95, y: 0.1, width: 0.1, height: 0.1 },
])("refuses invalid normalized decorations before pixel quantization: %j", async region => {
  const original = source();
  const body: StyleSourceBody = { schema_version: 2, style_type: "layout", description: "Invalid normalized decoration", spec: { ...defaultStyleLayout, decorations: [{ id: "invalid-rule", kind: "line", region, color: "accent", opacity: 1, border_color: "accent", border_width_px: 0, corner_radius_px: 0, placement: "above-media" }] } };
  const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
  await expect(prepareStyleScene(context, profile, { ...scene(), title: null, caption: null }, await fonts())).rejects.toMatchObject({ failure: { code: "validation_failed" } });
});

it("renders an exact task brand override without changing the pinned preset source", async () => {
  const owned = (id: string, body: StyleSourceBody) => { const metadata = { ...source().metadata, ref: { ...source().metadata.ref, id } }; metadata.ref.digest = resourceContentDigest({ metadata, body }); return { metadata, body }; };
  const layout = owned("layout", { schema_version: 2, style_type: "layout", description: "", spec: { ...defaultStyleLayout, title_font: "zcool-kuaile", decorations: [{ id: "rule", kind: "rect", region: { x: 0.1, y: 0.1, width: 0.2, height: 0.01 }, color: "accent", opacity: 1, border_color: "accent", border_width_px: 0, corner_radius_px: 0, placement: "above-media" }] } });
  const oldBrand = owned("brand", { schema_version: 2, style_type: "brand", description: "", spec: defaultStyleBrand });
  const newBrand = owned("blue-brand", { schema_version: 2, style_type: "brand", description: "", spec: { ...defaultStyleBrand, colors: { ...defaultStyleBrand.colors, accent: "#163CFF" } } });
  const preset = owned("preset", { schema_version: 2, style_type: "preset", description: "", spec: { schema_version: 1, layout: { ...layout.metadata.ref, kind: "style" }, brand: { ...oldBrand.metadata.ref, kind: "style" }, art: null, camera: null, title_font: "zhuque-fangsong" } });
  const before = structuredClone(preset);
  const output = await prepareStyleScene(context, preset, { ...scene(), title_font: "lxgw-marker-gothic", style_sources: [layout, oldBrand, newBrand], components: { brand: newBrand.metadata.ref } }, await fonts());
  expect(output.layers.find(layer => layer.kind === "shape")).toMatchObject({ color: "#163CFF" });
  expect(output.profile).toEqual(preset.metadata.ref);
  expect(output.text_planes.find(plane => plane.role === "title")?.font_digests).toEqual([getPackagedStyleFont("zhuque-fangsong").digest, scDigest]);
  expect(preset).toEqual(before);
});

it.each(["brand","layout"] as const)("refuses a locked %s clear before preparing text planes",async slot=>{
 const owned=(id:string,body:StyleSourceBody)=>{const metadata={...source().metadata,ref:{...source().metadata.ref,id}};metadata.ref.digest=resourceContentDigest({metadata,body});return {metadata,body};};
 const layout=owned("layout",{schema_version:2,style_type:"layout",description:"",spec:{...defaultStyleLayout,locked:["typography"]}}),brand=owned("brand",{schema_version:2,style_type:"brand",description:"",spec:{...defaultStyleBrand,locked:["colors"]}});
 const preset=owned("preset",{schema_version:2,style_type:"preset",description:"",spec:{schema_version:1,layout:{...layout.metadata.ref,kind:"style"},brand:{...brand.metadata.ref,kind:"style"},art:null,camera:null}});
 await expect(prepareStyleScene(context,preset,{...scene(),style_sources:[layout,brand],components:{[slot]:null}},await fonts())).rejects.toThrow(/locked/u);
});

describe("semantic style scene preparation", () => {
  it("uses an authored default local recipe while allowing an explicit scene layout override", async () => {
    const original = source();
    const body = styleProfileBodySchema.parse({ ...original.body, layout_recipes: [{
      id: "onepix.authored-layout-v1", description: "Media on the left, paired text on the right",
      regions: {
        media: { x: 0, y: 0, width: 0.5, height: 1 },
        title: { x: 0.55, y: 0.05, width: 0.38, height: 0.45 },
        caption: { x: 0.55, y: 0.6, width: 0.38, height: 0.25 },
      }, layers: ["media", "title", "caption"],
    }] });
    const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref,
      digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
    const loader = await fonts();
    const prepared = await prepareStyleScene(context, profile, scene(), loader);
    expect(prepared.media.rect).toEqual({ x: 0, y: 0, width: 320, height: 360 });
    expect(prepared.text_planes.find(plane => plane.role === "title")!.region.x).toBe(352);
    const explicit = await prepareStyleScene(context, profile, { ...scene(), title: null, caption: null,
      layout: { kind: "regions", recipe: { id: "full", description: "Full media", regions: {
        media: { x: 0, y: 0, width: 1, height: 1 },
      }, layers: ["media"] } },
    }, loader);
    expect(explicit.media.rect).toEqual({ x: 0, y: 0, width: 640, height: 360 });
  });

  it("preserves automatic rendering for an existing custom recipe named default", async () => {
    const original = source();
    const body = styleProfileBodySchema.parse({ ...original.body, layout_recipes: [{
      id: "default", description: "An existing optional recipe",
      regions: {
        media: { x: 0, y: 0, width: 0.5, height: 1 },
        title: { x: 0.55, y: 0.05, width: 0.38, height: 0.45 },
        caption: { x: 0.55, y: 0.6, width: 0.38, height: 0.25 },
      }, layers: ["media", "title", "caption"],
    }] });
    const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref,
      digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
    const loader = await fonts();
    const automatic = await prepareStyleScene(context, profile, scene(), loader);
    expect(automatic.media.rect).toEqual({ x: 0, y: 0, width: 640, height: 360 });
    const explicit = await prepareStyleScene(context, profile, { ...scene(), layout: { kind: "recipe", id: "default" } }, loader);
    expect(explicit.media.rect).toEqual({ x: 0, y: 0, width: 320, height: 360 });
  });

  it("prepares independent media and pinned text planes from the same profile for image and video outputs", async () => {
    const loader = await fonts();
    const profile = source();
    const video = await prepareStyleScene(context, profile, scene(), loader);
    const image = await prepareStyleScene(context, profile, { ...scene("image"), output: { width: 360, height: 640 } }, loader);
    expect(video.media.source).toMatchObject({ kind: "video", digest: "c".repeat(64) });
    expect(image.media.source.kind).toBe("image");
    expect(video.media.rect).toEqual({ x: 0, y: 0, width: 640, height: 360 });
    expect(image.media.rect).toEqual({ x: 0, y: 0, width: 360, height: 640 });
    expect(video.layers.map(layer => layer.kind)).toEqual(["media", "text", "text"]);
    const title = video.text_planes.find(plane => plane.role === "title")!;
    expect(title.manifest.canvas).toEqual({ dpr: 1, width: 640, height: 360 });
    expect(title.font_digests).toEqual([scDigest]);
    expect(validateTemplateParameters(title.manifest.parameters, { title: "山河 · 一素" })).toEqual({ title: "山河 · 一素" });
    expect(() => validateTemplateParameters(title.manifest.parameters, { title: "a hidden replacement" })).toThrow();
    expect(title.manifest.capabilities.inputs).toEqual([]);
    expect(title.manifest.category).toBe("static");
    expect(profile).toEqual(source());
    const changed = await prepareStyleScene(context, profile, { ...scene(), title: "另一镜头" }, loader);
    expect(changed.text_planes[0]!.manifest.digest).not.toBe(title.manifest.digest);
  });

  it("requires exact source content, owned task media and an explicit usable local recipe", async () => {
    const loader = await fonts();
    const profile = source();
    await expect(prepareStyleScene(context, { ...profile, body: { ...profile.body, description: "changed" } }, scene(), loader)).rejects.toThrow(/digest/u);
    await expect(prepareStyleScene(context, profile, { ...scene(), media: { ...scene().media, task_id: `task_${"d".repeat(26)}` } }, loader)).rejects.toMatchObject({ failure: { code: "validation_failed" } });
    await expect(prepareStyleScene(context, profile, { ...scene(), layout: { kind: "recipe", id: "missing" } }, loader)).rejects.toThrow(/recipe/u);
    await expect(prepareStyleScene(context, profile, { ...scene(), overrides: { colors: { ...profile.body.rules.colors, ink: "#FFFFFF" } } }, loader)).rejects.toThrow(/Locked/u);
    await expect(prepareStyleScene(context, profile, scene(), loader, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });
});

it("uses content-height paired panels only when the pinned typography explicitly requests them", async () => {
  const loader = await fonts();
  const original = source();
  const body = styleProfileBodySchema.parse({ ...original.body, rules: {
    ...original.body.rules,
    typography: { ...original.body.rules.typography, panel: {
      schema_version: 1, horizontal_padding_em: 0.5, vertical_padding_em: 0.25,
      height: "content", title_anchor: "bottom", caption_anchor: "top",
    } },
  } });
  const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref,
    digest: resourceContentDigest({ metadata: original.metadata, body }) } }, body };
  const prepared = await prepareStyleScene(context, profile, scene(), loader);
  for (const plane of prepared.text_planes) {
    const css = new TextDecoder().decode(plane.files.find(file => file.record.path === "styles/text.css")!.bytes);
    const size = plane.role === "title" ? body.rules.typography.title_size_px : body.rules.typography.body_size_px;
    expect(css).toContain(`font-size:${size}px`);
    expect(css).toContain(`padding:${Math.ceil(size * 0.25)}px ${Math.ceil(size * 0.5)}px`);
    expect(css).toContain(`height:auto;max-height:${plane.region.height}px`);
    expect(css).toContain(plane.role === "title" ? `top:auto;bottom:${360 - plane.region.y - plane.region.height}px` : `top:${plane.region.y}px`);
  }
  const custom = await prepareStyleScene(context, original, scene(), loader);
  const caption = custom.text_planes.find(plane => plane.role === "caption")!;
  const css = new TextDecoder().decode(caption.files.find(file => file.record.path === "styles/text.css")!.bytes);
  expect(css).toContain("font-size:28px");
  expect(css).toContain("padding:6px 0");
  expect(css).not.toContain("height:auto");
  expect(original).toEqual(source());
  const locked = { ...profile, body: { ...body, locked_rules: ["typography" as const] } };
  locked.metadata.ref.digest = resourceContentDigest({ metadata: locked.metadata, body: locked.body });
  await expect(prepareStyleScene(context, locked, { ...scene(), overrides: {
    typography: { ...body.rules.typography, body_size_px: 48 },
  } }, loader)).rejects.toThrow(/Locked/u);
});

it("publishes deterministic controlled planes whose parameters bind the complete requested text", async () => {
  const loader = await fonts();
  const prepared = await prepareStyleScene(context, source(), scene(), loader);
  const repeated = await prepareStyleScene(context, source(), scene(), loader);
  const managedRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-bundles-"))); roots.push(managedRoot);
  const publisher = new StylePlanePublisher(managedRoot), bundles = new ImmutableTemplateBundleLoader(managedRoot);
  for (const [index, plane] of prepared.text_planes.entries()) {
    expect(repeated.text_planes[index]!.manifest).toEqual(plane.manifest);
    const bundle = await publisher.publish(plane);
    expect(await publisher.publish(repeated.text_planes[index]!)).toEqual(bundle);
    const loaded = await bundles.load(bundle.id, bundle.version, bundle.digest);
    expect(loaded.manifest).toEqual(plane.manifest);
    if (plane.role !== "title" && plane.role !== "caption") throw Error("Unexpected presentation plane");
    expect(validateTemplateParameters(loaded.manifest.parameters, { [plane.role]: plane.content })).toEqual({ [plane.role]: scene()[plane.role] });
    expect(() => validateTemplateParameters(loaded.manifest.parameters, { [plane.role]: "truncated" })).toThrow();
    expect(loaded.manifest.fonts.map(font => font.path)).toEqual([`fonts/${scDigest}.woff2`]);
  }
});

it("binds an exact brand logo attachment to layout geometry without treating it as a generation reference",async()=>{
 const owned=(id:string,body:StyleSourceBody)=>{const metadata={...source().metadata,ref:{...source().metadata.ref,id}};metadata.ref.digest=resourceContentDigest({metadata,body});return {metadata,body};};
 const file={schema_version:1 as const,owner:{kind:"style" as const,id:"brand",scope:{kind:"global" as const}},id:`resource_file_${"a".repeat(64)}`,manifest_digest:"a".repeat(64),digest:"a".repeat(64),byte_length:100,media_type:"image/png"};
 const brand=owned("brand",{schema_version:2,style_type:"brand",description:"",spec:{...defaultStyleBrand,logo:file}});
 const layout=owned("layout",{schema_version:2,style_type:"layout",description:"",spec:{...defaultStyleLayout}});
 const preset=owned("preset",{schema_version:2,style_type:"preset",description:"",spec:{schema_version:1,layout:{...layout.metadata.ref,kind:"style"},brand:{...brand.metadata.ref,kind:"style"},art:null,camera:null}});
 const result=await prepareStyleScene(context,preset,{...scene(),style_sources:[layout,brand]},await fonts());
 expect(result.layers.find(layer=>layer.kind==="logo")).toMatchObject({file,fit:"contain",opacity:1});
});

it("renders a standalone brand without injecting a synthetic accent rule",async()=>{
 const body:StyleSourceBody={schema_version:2,style_type:"brand",description:"",spec:{...defaultStyleBrand,colors:{...defaultStyleBrand.colors,accent:"#1234FA",muted:"#336699"}}};
 const original=source(),profile={metadata:{...original.metadata,ref:{...original.metadata.ref,digest:resourceContentDigest({metadata:original.metadata,body})}},body};
 const result=await prepareStyleScene(context,profile,scene(),await fonts());
 expect(result.layers.some(layer=>layer.kind==="shape")).toBe(false);
 const caption=result.text_planes.find(plane=>plane.role==="caption")!;
 expect(new TextDecoder().decode(caption.files.find(file=>file.record.path==="styles/text.css")!.bytes)).toContain("color:#336699");
 expect(result.companion_policy).toBe("brand-layout-companion-1");
});

it.each([{width:1080,height:1920},{width:1920,height:1080},{width:720,height:1280},{width:1280,height:720}])("renders clean short-drama captions on $width × $height without a title", async output => {
 const original=source();
 const body:StyleSourceBody= {schema_version:2,style_type:"layout",description:"Short drama",spec:{...defaultStyleLayout,title_visible:false,typography_scale:"short-edge",composition:{density:"balanced",text_align:"center"},typography:{...defaultStyleLayout.typography,body_size_px:48},caption:{...defaultStyleLayout.caption,max_lines:2}}};
 const profile={metadata:{...original.metadata,ref:{...original.metadata.ref,digest:resourceContentDigest({metadata:original.metadata,body})}},body};
 const prepared=await prepareStyleScene(context,profile,{...scene(),output},await fonts());
 expect(prepared.media.rect).toEqual({x:0,y:0,...output});
 expect(prepared.layers).toEqual([{kind:"media"},{kind:"text",role:"caption"}]);
 expect(prepared.text_planes.map(plane=>plane.role)).toEqual(["caption"]);
 const caption=prepared.text_planes[0]!;
 const css=new TextDecoder().decode(caption.files.find(file=>file.record.path==="styles/text.css")!.bytes);
 expect(css).toContain(`font-size:${Math.round(48*Math.min(output.width,output.height)/1080)}px`);
 expect(css).toContain("text-align:center");
 expect(css).toContain("height:auto");
 expect(caption.max_lines).toBe(2);
 expect(caption.region.y+caption.region.height).toBeLessThanOrEqual(caption.safe_area.y+caption.safe_area.height);
});
