import { createHash } from "node:crypto";
import type { FontKey } from "@napi-rs/canvas";
import { mediaLimits, parseRenderTextMeasurements, renderRequestSchema, type RenderRequest } from "@onepix/media";
import { inspectPng } from "@onepix/media/node";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { parse as parseCss } from "postcss";
import { z } from "zod";
import type { ProtocolHandler } from "../internal/main/protocols.js";
import type { RenderCapture } from "../internal/main/render-window/create-render-window.js";
import { paintCatalog } from "./native-catalog.js";
import type { Field, Painter } from "./native-layout.js";
import { paintPlanes } from "./native-text.js";

const descriptorSchema = z.strictObject({
  schemaVersion: z.literal(1), requestId: z.string(), entry: z.literal("index.html"),
  canvas: z.strictObject({width: z.number(), height: z.number()}),
  allowVisualFallback: z.boolean(),
  parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  measureText: z.array(z.string()).optional(),
  fonts: z.array(z.strictObject({
    family: z.string().min(1), path: z.string(), style: z.enum(["normal", "italic"]), weight: z.int().min(1).max(1000),
  })),
  resourceGrants: z.record(z.string(), z.strictObject({protocol: z.enum(["media", "resource"]), digest: z.string().regex(/^[a-f0-9]{64}$/)})),
});

type Descriptor = z.infer<typeof descriptorSchema>;

function verifyDescriptor(request: RenderRequest, json: string): Descriptor {
  const d = descriptorSchema.parse(JSON.parse(json));
  if (d.requestId !== request.request_id || d.canvas.width !== request.expected_canvas.width ||
      d.canvas.height !== request.expected_canvas.height ||
      JSON.stringify(d.measureText ?? []) !== JSON.stringify(request.measure_text ?? []) ||
      Object.entries(request.parameters).some(([key, value]) => d.parameters[key] !== value) ||
      Object.keys(d.resourceGrants).length !== Object.keys(request.resource_grants).length ||
      Object.entries(d.resourceGrants).some(([key, grant]) => request.resource_grants[key]?.digest !== grant.digest)) {
    throw new TypeError("Render descriptor does not match the request");
  }
  return d;
}

function bundle(path: string) {
  const parts = path.replace(/^\.\//, "").split("/");
  if (parts.some(part => !/^[\w.-]+$/.test(part) || part === "." || part === "..")) {
    throw new TypeError("Invalid template asset path");
  }
  return "bundle/" + parts.join("/");
}

const tags = new Set("html head meta link title body main i figure img section h1 h2 h3 p span div footer header strong b".split(" "));

// The immutable bundle remains the source of truth. Read only its declarative
// bindings and styles. Never resolve URLs through a browser, file path or fetch.
function bindings(html: string, d: Descriptor) {
  const stylesheets: string[] = [];
  const fields = new Map<string, Field>();
  let source: string | undefined;
  function visit(node: DefaultTreeAdapterMap["node"], depth: number) {
    if (depth > 48) throw new TypeError("Excessive template nesting");
    if ("tagName" in node) {
      const tag = node.tagName;
      const attrs = Object.fromEntries(node.attrs.map(a => [a.name, a.value]));
      if (!tags.has(tag) || node.attrs.some(a => /^on|^(?:srcset|style|http-equiv)$/i.test(a.name)) ||
          (attrs.href && tag !== "link") || (attrs.src && tag !== "img")) throw new TypeError("Unsafe template element");
      if (tag === "link") {
        if (attrs.rel !== "stylesheet" || !attrs.href) throw new TypeError("Invalid stylesheet");
        stylesheets.push(bundle(attrs.href));
      }
      const field = attrs["data-onepix-field"];
      if (field !== undefined) {
        if (fields.has(field) || !/^[a-zA-Z][\w]{0,63}$/.test(field)) throw new TypeError("Invalid template binding");
        if (tag === "img") {
          if (source || Object.hasOwn(d.parameters, field)) throw new TypeError("Ambiguous visual");
          const fallback = attrs.src ? bundle(attrs.src) : undefined;
          const grant = Object.hasOwn(d.resourceGrants, field) ? d.resourceGrants[field] : undefined;
          if (grant) source = grant.protocol + "/" + grant.digest;
          else if (d.allowVisualFallback && field === "visual" && attrs.src?.startsWith("./")) source = fallback;
          if (!source) throw new TypeError("Missing granted image");
        } else if (!Object.hasOwn(d.parameters, field) || Object.hasOwn(d.resourceGrants, field) ||
            !["h1", "h2", "h3", "p", "span", "div", "strong", "b"].includes(tag)) {
          throw new TypeError("Unknown text field");
        }
        fields.set(field, { tag, attrs, content: String(d.parameters[field] ?? "") });
      } else if (tag === "img") {
        // Static and video templates use a bundled decorative still. Video
        // frames themselves are composed separately in the media pipeline.
        if (!d.allowVisualFallback || source || !attrs.src?.startsWith("./") || Object.hasOwn(d.resourceGrants, "visual")) {
          throw new TypeError("Unbound image");
        }
        source = bundle(attrs.src);
      }
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, depth + 1);
  }
  visit(parse(html), 0);
  if (!stylesheets.length || !fields.size) throw new TypeError("Missing template styles or fields");
  return { fields, source, stylesheets };
}

function styles(sources: string[]) {
  const result = new Map<string, Record<string, string>>();
  for (const source of sources) {
    for (const rule of parseCss(source, { from: undefined }).nodes) {
      // The font descriptors come exclusively from the verified manifest.
      if (rule.type === "comment" || rule.type === "atrule" && rule.name === "font-face") continue;
      if (rule.type !== "rule") throw new TypeError("Unsupported stylesheet rule");
      for (const selector of rule.selectors) {
        const properties: Record<string, string> = result.get(selector) ?? Object.create(null);
        for (const node of rule.nodes) {
          if (node.type === "comment") continue;
          if (node.type !== "decl" || /url\s*\(|expression\s*\(/i.test(node.value)) throw new TypeError("Unsupported style");
          properties[node.prop] = node.value;
        }
        result.set(selector, properties);
      }
    }
  }
  const vars = result.get(".onepix-canvas");
  for (const properties of result.values()) {
    for (const [name, value] of Object.entries(properties)) {
      properties[name] = value.replace(/var\((--[\w-]+)\)/g, (_, key: string) => {
        if (!vars?.[key]) throw new TypeError("Unknown template variable");
        return vars[key];
      });
    }
  }
  return result;
}

// A template visual is a still. Check the GIF container before passing just
// its first image and transparency control to the native decoder. Scanning
// sub-block lengths avoids mistaking compressed bytes for frame separators.
function firstGifFrame(bytes: Buffer): Buffer {
  const invalid = () => new TypeError("Invalid template GIF");
  if (bytes.length < 13 || !/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) throw invalid();
  const width = bytes.readUInt16LE(6), height = bytes.readUInt16LE(8);
  if (!width || !height || width * height > mediaLimits.maxProviderOutputPixels) throw invalid();
  const paletteBytes = (flags: number) => (flags & 0x80) === 0 ? 0 : 3 * (2 << (flags & 7));
  const globalPalette = paletteBytes(bytes[10]!);
  const headerEnd = 13 + globalPalette;
  let offset = headerEnd;
  let control: Buffer | undefined, first: Buffer | undefined;
  const skipBlocks = () => {
    while (offset < bytes.length) {
      const length = bytes[offset++]!;
      if (length === 0) return;
      offset += length;
    }
    throw invalid();
  };
  while (offset < bytes.length) {
    const start = offset;
    const tag = bytes[offset++];
    if (tag === 0x3b && offset === bytes.length && first) return first;
    if (tag === 0x21) {
      const label = bytes[offset++];
      if (label === 0xf9) {
        if (bytes[offset] !== 4 || bytes[offset + 5] !== 0) throw invalid();
        control = bytes.subarray(start, offset + 6);
      }
      skipBlocks();
      continue;
    }
    if (tag !== 0x2c || offset + 9 > bytes.length) throw invalid();
    const left = bytes.readUInt16LE(offset), top = bytes.readUInt16LE(offset + 2);
    const w = bytes.readUInt16LE(offset + 4), h = bytes.readUInt16LE(offset + 6);
    const localPalette = paletteBytes(bytes[offset + 8]!);
    if (!w || !h || left + w > width || top + h > height || !(globalPalette || localPalette)) throw invalid();
    offset += 9 + localPalette;
    const codeSize = bytes[offset++];
    if (!codeSize || codeSize < 2 || codeSize > 8 || !bytes[offset]) throw invalid();
    skipBlocks();
    first ??= Buffer.concat([bytes.subarray(0, headerEnd), control ?? Buffer.alloc(0),
      bytes.subarray(start, offset), Buffer.from([0x3b])]);
  }
  throw invalid();
}

// Reject mislabeled vector data and oversized raster headers before decoding.
function rasterBytes(bytes: Buffer, type: string) {
  if (type === "image/gif") return firstGifFrame(bytes);
  let width = 0, height = 0;
  if (type === "image/png" && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (type === "image/webp" && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    switch (bytes.toString("ascii", 12, 16)) {
      case "VP8X":
        width = bytes.readUIntLE(24, 3) + 1;
        height = bytes.readUIntLE(27, 3) + 1;
        break;
      case "VP8L":
        width = (bytes.readUInt16LE(21) & 0x3fff) + 1;
        height = ((bytes.readUInt32LE(21) >>> 14) & 0x3fff) + 1;
        break;
      case "VP8 ":
        width = bytes.readUInt16LE(26) & 0x3fff;
        height = bytes.readUInt16LE(28) & 0x3fff;
    }
  } else if (type === "image/jpeg" && bytes.readUInt16BE(0) === 0xffd8) {
    for (let offset = 2; offset < bytes.length && bytes[offset] === 0xff;) {
      while (bytes[offset] === 0xff) offset++;
      const tag = bytes[offset++]!;
      if (tag >= 0xc0 && tag <= 0xc3) {
        width = bytes.readUInt16BE(offset + 5);
        height = bytes.readUInt16BE(offset + 3);
        break;
      }
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || tag === 0xda) break;
      offset += length;
    }
  }
  if (!width || !height || width * height > mediaLimits.maxProviderOutputPixels) throw new TypeError("Invalid template raster");
  return bytes;
}

export async function renderNative(raw: RenderRequest, read: ProtocolHandler, signal: AbortSignal,
    canvas: typeof import("@napi-rs/canvas")): Promise<RenderCapture> {
  signal.throwIfAborted();
  const request = renderRequestSchema.parse(raw);
  let remaining = mediaLimits.templateBundleBytes;
  async function asset(path: string, allowed: string[]) {
    signal.throwIfAborted();
    const response = await read({ url: "onepix-render://host/render/" + path, method: "GET" });
    const type = response.headers.get("content-type")?.split(";")[0] ?? "";
    if (response.status !== 200 || !allowed.includes(type)) throw new TypeError("Unavailable render asset: " + path);
    const bytes = Buffer.from(await response.arrayBuffer());
    signal.throwIfAborted();
    remaining -= bytes.length;
    if (!bytes.length || bytes.length > mediaLimits.templateAssetBytes || remaining < 0) throw new TypeError("Render asset size limit");
    return { bytes, type };
  }
  const descriptor = verifyDescriptor(request, (await asset("manifest.json", ["application/json"])).bytes.toString());
  const { fields, source, stylesheets } = bindings((await asset(bundle(descriptor.entry), ["text/html"])).bytes.toString(), descriptor);
  const sources: string[] = [];
  for (const path of stylesheets) sources.push((await asset(path, ["text/css"])).bytes.toString());
  const rules = styles(sources);
  const fonts: { bytes: Buffer; family: string; alias: string }[] = [];
  for (const {path, family} of descriptor.fonts) {
    const { bytes, type } = await asset(bundle(path), ["font/woff", "font/woff2"]);
    if (bytes.toString("ascii", 0, 4) !== (type === "font/woff" ? "wOFF" : "wOF2")) throw new TypeError("Invalid template font");
    fonts.push({bytes, family, alias: "op" + createHash("sha256").update(bytes).digest("hex")});
  }
  let visual;
  if (source) {
    const {bytes, type} = await asset(source, ["image/png", "image/jpeg", "image/webp", "image/gif"]);
    visual = await canvas.loadImage(rasterBytes(bytes, type));
    signal.throwIfAborted();
  }

  const {width, height} = descriptor.canvas;
  const surface = canvas.createCanvas(width, height);
  const faces = new Map<string, string>();
  const painter: Painter = { ctx: surface.getContext("2d"), glyphProbe: canvas.createCanvas(96, 96).getContext("2d"),
    screen: {x: 0, y: 0, width, height},
    fields, faces, styles: rules, measured: new Map() };
  const keys: FontKey[] = [];
  try {
    // Keep all registration and drawing synchronous. Never leave a custom
    // family installed for the next job in a long-lived process.
    for (const {bytes, family, alias} of fonts) {
      if (![...faces.values()].includes(alias)) {
        const key = canvas.GlobalFonts.register(bytes, alias);
        if (!key) throw new TypeError("Font registration failed");
        keys.push(key);
      }
      faces.set(family, alias);
    }
    if (rules.has(".onepix-canvas")) {
      const catalogFaceWeights = new Map(descriptor.fonts.map(face => [face.family, face.weight]));
      paintCatalog({...painter, catalogFaceWeights}, visual);
    }
    else paintPlanes(painter);
  } finally {
    if (keys.length) canvas.GlobalFonts.removeBatch(keys);
  }
  const textMeasurements = parseRenderTextMeasurements(request, request.measure_text?.map(field => painter.measured.get(field)));
  const png = await surface.encode("png");
  signal.throwIfAborted();
  const info = inspectPng(png, {width, height, maxBytes: request.max_png_bytes});
  return {...info, png: Uint8Array.from(png).buffer, ...(textMeasurements ? {textMeasurements} : {})};
}
