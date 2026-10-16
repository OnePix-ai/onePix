import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { validateTemplateParameters } from "../src/template-bundle/parameters.js";
import { StyleFontLoader } from "../src/node/style-font-loader.js";
import { prepareStyleScene } from "../src/node/style-profile-compiler.js";

import { styleProfileBodySchema, defaultStyleLayout, defaultStyleBrand, type StyleSourceBody } from "@onepix/domain";
import { resourceContentDigest } from "../../persistence/src/resource-owner-store.js";
import { context, source, scene, scDigest } from "./style-profile-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fonts() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-prepare-"))); roots.push(root);
  return new StyleFontLoader({ packagedRoot: resolve("resources"), files: new FileResourceAttachmentStore({ root, isSystemId: () => false }) });
}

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
it("renders an exact task brand override without changing the pinned preset source", async () => {
  const owned = (id: string, body: StyleSourceBody) => { const metadata = { ...source().metadata, ref: { ...source().metadata.ref, id } }; metadata.ref.digest = resourceContentDigest({ metadata, body }); return { metadata, body }; };
  const layout = owned("layout", { schema_version: 2, style_type: "layout", description: "", spec: { ...defaultStyleLayout, decorations: [{ id: "rule", kind: "rect", region: { x: 0.1, y: 0.1, width: 0.2, height: 0.01 }, color: "accent", opacity: 1, border_color: "accent", border_width_px: 0, corner_radius_px: 0, placement: "above-media" }] } });
  const oldBrand = owned("brand", { schema_version: 2, style_type: "brand", description: "", spec: defaultStyleBrand });
  const newBrand = owned("blue-brand", { schema_version: 2, style_type: "brand", description: "", spec: { ...defaultStyleBrand, colors: { ...defaultStyleBrand.colors, accent: "#163CFF" } } });
  const preset = owned("preset", { schema_version: 2, style_type: "preset", description: "", spec: { schema_version: 1, layout: { ...layout.metadata.ref, kind: "style" }, brand: { ...oldBrand.metadata.ref, kind: "style" }, art: null, camera: null } });
  const before = structuredClone(preset);
  const output = await prepareStyleScene(context, preset, { ...scene(), style_sources: [layout, oldBrand, newBrand], components: { brand: newBrand.metadata.ref } }, await fonts());
  expect(output.layers.find(layer => layer.kind === "shape")).toMatchObject({ color: "#163CFF" });
  expect(output.profile).toEqual(preset.metadata.ref);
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

it("preserves the exact original manifests and files for an already pinned custom profile", async () => {
  const prepared = await prepareStyleScene(context, source(), scene(), await fonts());
  expect(prepared.text_planes.map(plane => ({ role: plane.role, digest: plane.manifest.digest, files: plane.files.map(file => file.record) }))).toEqual([
  {
    "role": "title",
    "digest": "ebc1c4830b7fda07612527ca1f3df71fa208d6c9c05ac630c33e7fdf5977f6f4",
    "files": [
      {
        "path": "index.html",
        "mediaType": "text/html",
        "license": "Apache-2.0",
        "sha256": "9e0d2deec84534edc6265452205043da70313c9525bb10f57e0d8c9f74f17487",
        "size": 187
      },
      {
        "path": "styles/text.css",
        "mediaType": "text/css",
        "license": "Apache-2.0",
        "sha256": "4257ecf44de3479e1093e32ecec8a1b630197c8602ed0428561f554443842a10",
        "size": 606
      },
      {
        "path": "fonts/a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547.woff2",
        "mediaType": "font/woff2",
        "license": "OFL-1.1",
        "sha256": "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547",
        "size": 7779480
      }
    ]
  },
  {
    "role": "caption",
    "digest": "63eb808676cba9707cae692c1c76b1ca243b116067179fbd9caf576e0543b232",
    "files": [
      {
        "path": "index.html",
        "mediaType": "text/html",
        "license": "Apache-2.0",
        "sha256": "dc233c29a212ddff1e67311d351b7f82301ae4a87e27e302564d93935088750f",
        "size": 189
      },
      {
        "path": "styles/text.css",
        "mediaType": "text/css",
        "license": "Apache-2.0",
        "sha256": "ae07530c1dd87bd43c9a96322c4a09d4b801f546e211e4a0fce6eeca1ff3cf31",
        "size": 606
      },
      {
        "path": "fonts/a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547.woff2",
        "mediaType": "font/woff2",
        "license": "OFL-1.1",
        "sha256": "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547",
        "size": 7779480
      }
    ]
  }
]);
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

it("exercises accent and muted in the declared standalone brand preview companion",async()=>{
 const body:StyleSourceBody={schema_version:2,style_type:"brand",description:"",spec:{...defaultStyleBrand,colors:{...defaultStyleBrand.colors,accent:"#1234FA",muted:"#336699"}}};
 const original=source(),profile={metadata:{...original.metadata,ref:{...original.metadata.ref,digest:resourceContentDigest({metadata:original.metadata,body})}},body};
 const result=await prepareStyleScene(context,profile,scene(),await fonts());
 expect(result.layers).toContainEqual(expect.objectContaining({kind:"shape",color:"#1234FA"}));
 expect(result.companion_policy).toBe("brand-layout-companion-1");
});
