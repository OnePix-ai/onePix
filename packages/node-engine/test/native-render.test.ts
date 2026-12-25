import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import * as canvas from "@napi-rs/canvas";
import { mediaLimits, renderRequestSchema } from "@onepix/media";
import { parseTemplateManifest, type TemplateBundleManifestV1 } from "@onepix/resources";
import { prepareStyleScene, StyleFontLoader } from "@onepix/resources/node";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { context, scene, source, task } from "../../resources/test/style-profile-fixture.js";
import { createScopedProtocolHandlers, RenderGrantRegistry } from "../src/internal/main/protocols/index.js";
import { createVerifiedRenderBootstrapFactory } from "../src/internal/main/render-window/bootstrap.js";
import { validateStyleTextMeasurement } from "../src/internal/utility/media/style-text-validation.js";
import { renderNative } from "../src/render-host/native.js";

const templates = resolve("resources/templates");
const fonts = new StyleFontLoader({
  packagedRoot: resolve("resources"),
  files: new FileResourceAttachmentStore({ root: templates, isSystemId: () => false }),
});
function builtin(id: string) {
  const root = join(templates, "builtin", id, "1.0.0");
  return parseTemplateManifest(JSON.parse(readFileSync(join(root, readdirSync(root)[0]!, "manifest.json"), "utf8")));
}
async function preview(manifest: TemplateBundleManifestV1, parameters: Record<string, string>,
    source?: ReadonlyMap<string, Uint8Array>, visual?: Uint8Array, mediaType = "image/png") {
  const { width, height } = manifest.canvas;
  const { id, version, digest } = manifest;
  const media = mediaType === "image/gif";
  const ref = visual && { ...(media ? {kind: "image", id: "art_" + "c".repeat(26)} : {id: "res_" + "c".repeat(26)}),
    task_id: task, schema_version: 1,
    digest: createHash("sha256").update(visual).digest("hex") };
  const request = renderRequestSchema.parse({
    schema_version: 1, bundle: { id, version, digest }, task_id: task,
    request_id: "render_" + "a".repeat(26), correlation_id: "correlation_" + "b".repeat(26),
    expected_canvas: { width, height }, max_png_bytes: mediaLimits.maxPngBytes, parameters, resource_grants: ref ? {visual: ref} : {},
    purpose: ref ? "frame" : "preview", timeout_ms: 15_000, measure_text: Object.keys(parameters),
  });
  const registry = new RenderGrantRegistry();
  const inputs = ref && visual ? [{ digest: ref.digest, target: ref.id, mediaType, size: visual.length }] : [];
  const scope = { bundle: request.bundle, taskId: task, media: media ? inputs : [], resources: media ? [] : inputs,
    purpose: request.purpose };
  const grant = registry.consume(registry.issue(scope, request.timeout_ms), scope)!;
  const loader = { async load() {
    return { manifest, files: manifest.files.map(file => ({
      ...file, readBytes: () => Uint8Array.from(source?.get(file.path) ??
        readFileSync(join(templates, "blobs/sha256", file.sha256.slice(0, 2), file.sha256))),
    })) };
  } };
  const renderBootstrap = await createVerifiedRenderBootstrapFactory({ loader, registry })(request, grant);
  const read = createScopedProtocolHandlers({registry, grant, renderBootstrap, templateLoader: loader, content: {
    async read(target) {
      if (!visual || !ref || target !== ref.id) throw Error("No such resource");
      return { bytes: Uint8Array.from(visual), mediaType, sha256: ref.digest, async close() {} };
    },
  }})["onepix-render"];
  return { request, read };
}
describe("native bundle rendering", () => {
  const digests = new Set<string>();
  const entries = readdirSync(join(templates, "builtin")).filter(name => name.startsWith("onepix."));
  it("keeps the editorial heading's declared regular face and natural line breaks", async () => {
    const manifest = builtin("onepix.1080x1920.image-default");
    const title = String(manifest.parameters.title!.default);
    const { request, read } = await preview(manifest, {title});
    const capture = await renderNative(request, read, new AbortController().signal, canvas);
    const heading = capture.textMeasurements![0]!;
    expect(heading.font.weight).toBe(String(manifest.fonts[0]!.weight));
    expect(heading.bounds.map(line => line.width / heading.font.size_px)).toEqual([10, 2]);
  }, 20_000);

  it("places the quotation mark on its typographic baseline above the title", async () => {
    const manifest = builtin("onepix.1080x1920.static-default");
    const {request, read} = await preview(manifest, {title: String(manifest.parameters.title!.default)});
    const capture = await renderNative(request, read, new AbortController().signal, canvas);
    const top = capture.textMeasurements![0]!.box.y;
    const {width, data} = PNG.sync.read(Buffer.from(capture.png));
    let accent = 0;
    for (let y = Math.floor(top - 100); y < top - 45; y++) {
      for (let x = width / 2 - 80; x < width / 2 + 80; x++) {
        const i = (y * width + x) * 4;
        if (data[i]! > 210 && data[i+1]! < 135 && data[i+2]! < 125) accent++;
      }
    }
    expect(accent).toBeGreaterThan(100);
  }, 20_000);

  it("insets the copy inside the card border as well as its padding", async () => {
    const manifest = builtin("onepix.1080x1920.image-neon");
    const {request, read} = await preview(manifest, {title: "标题"});
    const capture = await renderNative(request, read, new AbortController().signal, canvas);
    const edge = 72 + 3 + 54; // grid track, border and padding
    expect(capture.textMeasurements![0]!.box).toMatchObject({x: edge, width: manifest.canvas.width - 2 * edge});
  }, 20_000);
  it.each(entries)("renders %s with measured text and a distinct layout", async id => {
      const { request, read } = await preview(builtin(id), { title: "木木与小小王国", text: "我看看！我一定可以。" });
      const capture = await renderNative(request, read, new AbortController().signal, canvas);
      expect(capture, id).toMatchObject({ ...request.expected_canvas, hasAlpha: false });
      expect(capture.textMeasurements, id).toMatchObject([
        { field: "title", visible: true, overflow: false, font: {ready: true} },
        { field: "text", visible: true, overflow: false, font: {ready: true} },
      ]);
      const digest = createHash("sha256").update(new Uint8Array(capture.png)).digest("hex");
      expect(digests.has(digest), id).toBe(false);
      digests.add(digest);
  }, 30_000);

  it("renders real transparent title, dialogue and vertical character planes inside their safe areas", async () => {
    const overlay = { kind: "character" as const, id: "intro", name: "木木", role_id: "mumu", placement: "right" as const, start_frame: 0, duration_frames: 24 };
    const base = await prepareStyleScene(context, source(), {
      ...scene(), title_font: "smiley-sans", title: "小小王国", caption: "我看看！",
    }, fonts);
    const introduction = await prepareStyleScene(context, source(), scene(), fonts, undefined, { overlay, content: overlay.name });
    const planes = [...base.text_planes, ...introduction.text_planes];
    expect(planes.map(p => p.role).sort()).toEqual(["caption", "character", "title"]);
    for (const plane of planes) {
      const { request, read } = await preview(plane.manifest, { [plane.role]: plane.content },
        new Map(plane.files.map(file => [String(file.record.path), file.bytes])));
      const capture = await renderNative(request, read, new AbortController().signal, canvas);
      expect(capture.hasAlpha).toBe(true);
      const layout = validateStyleTextMeasurement(plane, capture.textMeasurements?.[0]);
      expect(layout.line_count).toBe(1);
      if (plane.role === "character") expect(layout.bounds[0]!.height).toBeGreaterThan(layout.bounds[0]!.width);
      const pixels = PNG.sync.read(Buffer.from(capture.png)).data;
      expect(pixels.some((byte, i) => i % 4 === 3 && byte !== 0)).toBe(true);
    }
  }, 30_000);

  it("binds task-scoped PNG bytes in a frame without fallback or measurement and rejects mislabeled vector data", async () => {
    const manifest = builtin("onepix.1080x1920.asset-default");
    const solid = canvas.createCanvas(12, 12);
    const ctx = solid.getContext("2d");
    ctx.fillStyle = "#00ff00";
    ctx.fillRect(0, 0, 12, 12);
    const frame = await preview(manifest, {}, undefined, await solid.encode("png"));
    const urlLog: string[] = [];
    const signal = new AbortController().signal;
    const capture = await renderNative({...frame.request, measure_text: undefined}, message => {
      urlLog.push(message.url);
      return frame.read(message);
    }, signal, canvas);
    expect(capture.textMeasurements).toBeUndefined();
    expect(urlLog.some(url => url.includes("/resource/"))).toBe(true);
    expect(urlLog.some(url => url.endsWith(".webp"))).toBe(false);
    expect([...PNG.sync.read(Buffer.from(capture.png)).data.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
    const invalid = await preview(manifest, {}, undefined, Buffer.from("<svg/>"));
    await expect(renderNative(invalid.request, invalid.read, signal, canvas)).rejects.toThrow();
  }, 20_000);

  it("decodes only the first frame of a granted GIF and rejects invalid dimensions and blocks before decoding", async () => {
    const manifest = builtin("onepix.1080x1920.asset-default");
    const header = "47494638396101000100800000ff000000ff00"; // 1x1, red and green palette
    const frame = "21f90400010000002c0000000001000100000202";
    const red = frame + "440100", green = frame + "4c0100";
    const loadImage = vi.fn(canvas.loadImage);
    const draw = async (hex: string) => {
      const granted = await preview(manifest, {}, undefined, Buffer.from(hex, "hex"), "image/gif");
      return renderNative(granted.request, granted.read, new AbortController().signal, {...canvas, loadImage});
    };
    const capture = await draw(header + red + green + "3b");
    expect([...PNG.sync.read(Buffer.from(capture.png)).data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(loadImage).toHaveBeenCalledWith(Buffer.from(header + red + "3b", "hex"));
    for (const invalid of [
      Buffer.from("<svg/>").toString("hex"),
      header.replace("01000100", "ffffffff") + red + "3b",
      header + red.replace("01000100", "02000100") + "3b",
      header + "21fe20ff003b", header + red.slice(0, -4) + "3b", header + red,
    ]) await expect(draw(invalid)).rejects.toThrow(/GIF/);
    expect(loadImage).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("rejects scoped read failures, cancellation, active content and mismatched requests", async () => {
    const {request, read} = await preview(builtin("onepix.1080x1920.image-default"), { title: "测试" });
    const signal = new AbortController().signal;
    await expect(renderNative(request, read, AbortSignal.abort(), canvas)).rejects.toThrow();
    await expect(renderNative({ ...request, request_id: "render_" + "c".repeat(26) }, read, signal, canvas)).rejects.toThrow();
    await expect(renderNative(request, async () => new Response("denied", { status: 403 }), signal, canvas)).rejects.toThrow();
    for (const html of ['<script>run()</script>', '<img src="https://invalid.test/img.png">', '<link rel="stylesheet" href="../outside.css">']) {
      const reads: string[] = [];
      await expect(renderNative(request, async message => {
        reads.push(message.url);
        return message.url.endsWith(".html") ? new Response(html, {headers: {"content-type":"text/html"}}) : read(message);
      }, signal, canvas)).rejects.toThrow();
      expect(reads.every(url => url.startsWith("onepix-render://host/render/"))).toBe(true);
    }
  });
});
