import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { build } from "vite";
import type { RenderTextMeasurement } from "@onepix/media";
import { bundleElectronFixture } from "../support/electron-fixture-launch.js";
import { FileResourceAttachmentStore } from "../../packages/persistence/src/resource-attachment-store.js";
import { StyleFontLoader, StylePlanePublisher, prepareStyleScene } from "@onepix/resources/node";
import { context, source, scene } from "../../packages/resources/test/style-profile-fixture.js";
import type { renderRepresentativeFixture } from "./fixtures/style-owner-runtime.js";
import { validateStyleTextMeasurement } from "../../apps/desktop/src/utility/media/style-text-validation.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const electron = createRequire(import.meta.url)("electron") as string;
const launch = promisify(execFile);

test("measures actual Chinese and symbol title layout and reports clipped overflow in Electron", async ({}, info) => {
  test.setTimeout(60_000);
  const main = info.outputPath("main.cjs");
  const host = info.outputPath("host");
  await buildHarness(main, host);
  for (const [index, title] of ["山河 · 一素 2026：风与光", "山河与风，文字不应被静默截断。".repeat(36)].entries()) {
    const output = info.outputPath(`capture-${index}`);
    await mkdir(output, { recursive: true });
    const resultFile = join(output, "result.json");
    let failure: unknown;
    try {
      await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], {
        timeout: 20_000, maxBuffer: 256 * 1024,
        env: { ...process.env, ONEPIX_VISUAL_TEMPLATE_ID: "onepix.1080x1920.image-simple-black", ONEPIX_VISUAL_MEASURE_TITLE: title },
      });
    } catch (error) { failure = error; }
    const result = JSON.parse(await readFile(resultFile, "utf8").catch((error: unknown) => { throw failure ?? error; })) as {
      fatal?: string;
      templates: Array<{ file: string; pngSha256: string; textMeasurements: RenderTextMeasurement[] }>;
    };
    expect(result.fatal, String(failure ?? "")).toBeUndefined();
    expect(failure).toBeUndefined();
    expect(result.templates).toHaveLength(1);
    const rendered = result.templates[0]!;
    const bytes = await readFile(join(output, rendered.file));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(rendered.pngSha256);
    const png = PNG.sync.read(bytes);
    expect([png.width, png.height]).toEqual([1080, 1920]);
    expect(rendered.textMeasurements).toHaveLength(1);
    const measured = rendered.textMeasurements[0]!;
    expect(measured).toMatchObject({ field: "title", content: title, visible: true, overflow: index === 1 });
    expect(measured.font.ready).toBe(true);
    expect(measured.font.family).toContain("onePix Sans SC");
    expect(measured.bounds.length).toBeGreaterThan(0);
    expect(measured.bounds.every((rect) => rect.width > 0 && rect.height > 0)).toBe(true);
  }
});

test("renders newly compiled transparent style planes with the actual title at independent output sizes", async ({}, info) => {
  test.setTimeout(60_000);
  const main = info.outputPath("main.cjs"), host = info.outputPath("host");
  const managed = info.outputPath("managed");
  await mkdir(managed, { recursive: true });
  await buildHarness(main, host);
  const fonts = new StyleFontLoader({ packagedRoot: join(root, "resources"), files: new FileResourceAttachmentStore({ root: managed, isSystemId: () => false }) });
  for (const [index, outputSize] of [{ width: 640, height: 360 }, { width: 360, height: 640 }].entries()) {
    const input = { ...scene(index === 0 ? "video" : "image"), output: outputSize, caption: null };
    const prepared = await prepareStyleScene(context, source(), input, fonts);
    const plane = prepared.text_planes[0]!;
    const ref = await new StylePlanePublisher(managed).publish(plane);
    const output = info.outputPath(`capture-${index}`);
    await mkdir(output, { recursive: true });
    const resultFile = join(output, "result.json");
    await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], {
      timeout: 20_000, maxBuffer: 256 * 1024,
      env: { ...process.env, ONEPIX_VISUAL_PLANE_REF: JSON.stringify(ref), ONEPIX_VISUAL_MANAGED_ROOT: managed, ONEPIX_VISUAL_TASK_ID: input.task_id, ONEPIX_VISUAL_MEASURE_TITLE: input.title },
    });
    const result = JSON.parse(await readFile(resultFile, "utf8")) as {
      fatal?: string;
      templates: Array<{ file: string; pngSha256: string; textMeasurements: RenderTextMeasurement[]; diagnostics: { network: string[]; protocol: string[]; captures: Array<{ width: number; height: number }> } }>;
    };
    expect(result.fatal).toBeUndefined();
    const rendered = result.templates[0]!;
    const bytes = await readFile(join(output, rendered.file));
    const png = PNG.sync.read(bytes);
    expect([png.width, png.height]).toEqual([outputSize.width, outputSize.height]);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(rendered.pngSha256);
    const measured = rendered.textMeasurements[0]!;
    expect(measured).toMatchObject({ field: "title", content: "山河 · 一素", visible: true, overflow: false });
    expect(measured.font.ready).toBe(true);
    expect(measured.font.family).toContain("onePixStyle0");
    expect(rendered.diagnostics).toMatchObject({ network: [], protocol: [] });
    let opaqueInside = 0, opaqueOutside = 0;
    // The real Retina capture is downsampled by the kernel; interpolation adds a one-pixel edge fringe.
    const fringe = rendered.diagnostics.captures.some(capture => capture.width > png.width && capture.height > png.height) ? 1 : 0;
    for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
      if (png.data[(y * png.width + x) * 4 + 3] === 0) continue;
      const rect = plane.region;
      if (x >= rect.x - fringe && x < rect.x + rect.width + fringe && y >= rect.y - fringe && y < rect.y + rect.height + fringe) opaqueInside++;
      else opaqueOutside++;
    }
    expect(opaqueInside).toBeGreaterThan(0);
    expect(opaqueOutside).toBe(0);
  }
});

test("renders literal Chinese captions and counts explicit empty rows", async ({}, info) => {
  test.setTimeout(60_000);
  const main = info.outputPath("main.cjs"), host = info.outputPath("host"), managed = info.outputPath("managed");
  await mkdir(managed, { recursive: true });
  await buildHarness(main, host);
  const fonts = new StyleFontLoader({ packagedRoot: join(root, "resources"), files: new FileResourceAttachmentStore({ root: managed, isSystemId: () => false }) });
  const profile = source();
  for (const [index, example] of [
    { caption: '一素 <&> "光" \\\n山河之间', lines: 2 },
    { caption: "山河\n\n一素", lines: 3 },
  ].entries()) {
  const input = { ...scene(), title: null, caption: example.caption };
  const prepared = await prepareStyleScene(context, profile, input, fonts);
  const plane = prepared.text_planes[0]!;
  const ref = await new StylePlanePublisher(managed).publish(plane);
  const output = info.outputPath(`capture-${index}`);
  await mkdir(output, { recursive: true });
  const resultFile = join(output, "result.json");
  await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], {
    timeout: 20_000, maxBuffer: 256 * 1024,
    env: { ...process.env, ONEPIX_VISUAL_PLANE_REF: JSON.stringify(ref), ONEPIX_VISUAL_MANAGED_ROOT: managed, ONEPIX_VISUAL_TASK_ID: input.task_id, ONEPIX_VISUAL_MEASURE_FIELD: "caption", ONEPIX_VISUAL_MEASURE_TITLE: input.caption },
  });
  const result = JSON.parse(await readFile(resultFile, "utf8")) as {
    fatal?: string; templates: Array<{ file: string; pngSha256: string; textMeasurements: RenderTextMeasurement[] }>;
  };
  expect(result.fatal).toBeUndefined();
  const rendered = result.templates[0]!;
  const bytes = await readFile(join(output, rendered.file));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(rendered.pngSha256);
  const png = PNG.sync.read(bytes);
  expect([png.width, png.height]).toEqual([640, 360]);
  const measured = rendered.textMeasurements[0]!;
  expect(measured.content).toBe(example.caption);
  expect(validateStyleTextMeasurement(plane, measured).line_count).toBe(example.lines);
  expect(() => validateStyleTextMeasurement({ ...plane, max_lines: example.lines - 1 }, measured)).toThrow(/line/i);
  await writeFile(join(output, "style-evidence.json"), JSON.stringify({ profile, input, bundle: ref, manifest: plane.manifest, background: prepared.background, media: prepared.media, layers: prepared.layers, plane: { role: plane.role, content: plane.content, region: plane.region, safe_area: plane.safe_area, max_lines: plane.max_lines, font_digests: plane.font_digests } }, null, 2));
  }
});

test("persists real representative style captures and reuses them in a second Electron process", async ({}, info) => {
  test.setTimeout(90_000);
  const main = info.outputPath("owner-main.cjs"), host = info.outputPath("owner-host"), managed = info.outputPath("owner-managed"), output = info.outputPath("owner-output");
  await mkdir(managed, { recursive: true }); await mkdir(output, { recursive: true });
  await buildHarness(main, host);
  type Representative = Awaited<ReturnType<typeof renderRepresentativeFixture>> & { diagnostics: { network: string[]; protocol: string[] } };
  const results: Representative[] = [];
  for (const pass of [0, 1]) {
    const resultFile = join(output, `result-${pass}.json`);
    await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], {
      timeout: 30_000, maxBuffer: 256 * 1024,
      env: { ...process.env, ONEPIX_VISUAL_STYLE_OWNER: "1", ONEPIX_VISUAL_STYLE_OWNER_REPLAY: String(pass), ONEPIX_VISUAL_MANAGED_ROOT: managed, ONEPIX_VISUAL_TEMPLATE_ID: "onepix.1080x1920.image-simple-black", ONEPIX_VISUAL_MEASURE_TITLE: "山河 · 一素" },
    });
    const result = JSON.parse(await readFile(resultFile, "utf8")) as { fatal?: string; representative: Representative };
    expect(result.fatal).toBeUndefined();
    expect(result.representative?.result.status).toBe("ready");
    expect(result.representative.dispatches).toBe(pass === 0 ? 2 : 0);
    expect(result.representative.diagnostics).toMatchObject({ network: [], protocol: [] });
    results.push(result.representative);
  }
  const first = results[0]!, second = results[1]!;
  expect(second.result).toEqual(first.result);
  expect(second.document_ref).toEqual(first.document_ref);
  expect(first.result.scene.layers.map(value => value.kind)).toEqual(["media", "raster", "raster"]);
  const texts = first.result.scene.layers.filter(value => value.kind === "raster");
  expect(texts.map(value => value.text!.measurement.content)).toEqual(["山河 · 一素", "光影之间，看见故事。"]);
  for (const receipt of first.result.render_receipts) {
    const path = join(output, "tasks", receipt.record.task_id, receipt.record.path);
    const bytes = await readFile(path), png = PNG.sync.read(bytes);
    expect([png.width, png.height]).toEqual([1080, 1920]);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(receipt.record.sha256);
    expect(png.data.some((value, index) => index % 4 === 3 && value === 255)).toBe(true);
  }
});

test("composes the real representative scene and restores its video and portrait thumbnail in a new Electron process", async ({}, info) => {
  // This adds supervised encoding, extraction and original owner revalidation to the renderer fixture.
  test.setTimeout(210_000);
  const main = info.outputPath("composition-main.cjs"), host = info.outputPath("composition-host"), managed = info.outputPath("composition-managed"), output = info.outputPath("composition-output");
  await mkdir(managed, { recursive: true }); await mkdir(output, { recursive: true }); await buildHarness(main, host);
  type Representative = Awaited<ReturnType<typeof renderRepresentativeFixture>>;
  const results: Representative[] = [];
  for (const pass of [0, 1]) {
    const resultFile = join(output, `result-${pass}.json`);
    await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], {
      timeout: 90_000, maxBuffer: 256 * 1024,
      env: { ...process.env, ONEPIX_VISUAL_STYLE_OWNER: "1", ONEPIX_VISUAL_STYLE_COMPOSITION: "1", ONEPIX_VISUAL_STYLE_OWNER_REPLAY: String(pass), ONEPIX_VISUAL_MANAGED_ROOT: managed, ONEPIX_VISUAL_TEMPLATE_ID: "onepix.1080x1920.image-simple-black" },
    });
    const result = JSON.parse(await readFile(resultFile, "utf8")) as { fatal?: string; representative: Representative };
    expect(result.fatal).toBeUndefined();
    expect(result.representative?.composition?.status).toBe("ready");
    expect(result.representative.resource?.state.status).toMatchObject({
      validation: { state: "failed" }, projection: { state: "pending" }, effective_ref: result.representative.style,
    });
    expect(result.representative.resource?.content.metadata.ref.revision).toBe(1);
    expect(result.representative.resource?.state.status.projection.manifest_ref).toBeUndefined();
    expect(result.representative.effective_version?.content.metadata.ref).toEqual(result.representative.style);
    expect(result.representative.effective_version?.recorded_state.status.projection.manifest_ref).toEqual(result.representative.projection?.manifest_ref);
    expect(result.representative.default_binding?.target).toEqual(result.representative.style);
    expect(result.representative.default_binding?.revision).toBe(0);
    expect(result.representative.manifest).toMatchObject({
      admission: result.representative.admission,
      execution_receipt: result.representative.composition?.receipt_ref,
      video: { artifact: result.representative.composition?.video.artifact },
      thumbnail: { artifact: result.representative.composition?.thumbnail.artifact, width: 360, height: 640 },
    });
    expect(result.representative.metadata).toMatchObject({ status: "completed", created_at: result.representative.admission.created_at, result: { manifest_ref: result.representative.projection?.manifest_ref } });
    expect(result.representative.dispatches).toBe(pass === 0 ? 2 : 0);
    results.push(result.representative);
  }
  const first = results[0]!.composition!, second = results[1]!.composition!;
  expect(results[1]!.resource).toEqual(results[0]!.resource);
  expect(results[1]!.effective_version).toEqual(results[0]!.effective_version);
  expect(results[1]!.default_binding).toEqual(results[0]!.default_binding);
  expect(results[1]!.projection).toEqual(results[0]!.projection);
  expect(results[1]!.metadata).toEqual(results[0]!.metadata);
  expect(second).toEqual(first);
  expect(first.video.evidence.video).toMatchObject({ width: 1080, height: 1920, frames: 30 });
  expect(first.video.evidence.audio).toBeNull();
  expect(first.thumbnail.image).toMatchObject({ width: 360, height: 640 });
  for (const media of [first.video, first.thumbnail]) {
    const bytes = await readFile(join(output, "tasks", media.record.task_id, media.record.path));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(media.artifact.digest);
    expect(bytes.length).toBe(media.record.size);
  }
  const thumbnail = PNG.sync.read(await readFile(join(output, "tasks", first.thumbnail.record.task_id, first.thumbnail.record.path)));
  expect([thumbnail.width, thumbnail.height]).toEqual([360, 640]);
  expect(new Set(thumbnail.data).size).toBeGreaterThan(100);
});

async function buildHarness(main: string, host: string): Promise<void> {
  await Promise.all([
    bundleElectronFixture({
      entryPath: join(root, "tests/visual/fixtures/template-visual-electron-main.ts"),
      outputPath: main,
    }),
    build({
      configFile: false, logLevel: "silent", base: "./",
      root: join(root, "apps/desktop/src/render-window"),
      build: {
        outDir: host, emptyOutDir: true, assetsDir: ".", cssCodeSplit: false,
        rollupOptions: {
          input: join(root, "apps/desktop/src/render-window/index.html"),
          output: {
            entryFileNames: "host.js", chunkFileNames: "[name].js",
            assetFileNames: (asset) => asset.names.some((name) => name.endsWith(".css")) ? "host.css" : "[name][extname]",
          },
        },
      },
    }),
  ]);
}
