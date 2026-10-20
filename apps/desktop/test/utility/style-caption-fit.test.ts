import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { defaultStyleLayout, styleProfileBodySchema, type StyleSourceBody } from "@onepix/domain";
import { mediaLimits } from "@onepix/media";
import { FileResourceAttachmentStore, FsArtifactStore, TaskResourceStore, resourceContentDigest } from "@onepix/persistence";
import { ImmutableTemplateBundleLoader, prepareStyleScene, StyleFontLoader, StylePlanePublisher } from "@onepix/resources/node";
import { context, scene, source } from "../../../../packages/resources/test/style-profile-fixture.js";
import { TemplateRenderService } from "../../src/utility/media/template-render-service.js";
import { validateStyleTextMeasurement } from "../../src/utility/media/style-text-validation.js";
import { nativeStyleRenderBridge } from "./native-style-render-bridge.js";

const originalCaption = "一只活泼的小兔子在翠绿的草地上欢快地蹦蹦跳跳，它竖起长长的耳朵，时而低头嗅着青草，时而高高跃起，显得十分快乐。";
let root: string, native: Awaited<ReturnType<typeof nativeStyleRenderBridge>>, fonts: StyleFontLoader, publisher: StylePlanePublisher, render: TemplateRenderService;
let serial = 0;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "onepix-native-caption-fit-")));
  const managedPlaneRoot = join(root, "planes"), tasksRoot = join(root, "tasks");
  await mkdir(managedPlaneRoot);
  native = await nativeStyleRenderBridge({ managedPlaneRoot, resources: new TaskResourceStore(tasksRoot), artifacts: new FsArtifactStore(tasksRoot, { now: () => new Date("2026-10-19T00:00:00Z") }) });
  fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: new FileResourceAttachmentStore({ root: join(root, "files"), isSystemId: () => false }) });
  publisher = new StylePlanePublisher(managedPlaneRoot);
  render = new TemplateRenderService({ bundleLoader: new ImmutableTemplateBundleLoader(managedPlaneRoot), bridge: native.bridge,
    ids: { nextRenderRequestId: () => `render_${String(++serial).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++serial).padStart(26, "0")}` } });
});
afterAll(async () => { await native?.close(); if (root) await rm(root, { recursive: true, force: true }); });

async function capture(content: string, locked = false, reducedV2 = false) {
  const original = source();
  const body = styleProfileBodySchema.parse({ ...original.body, locked_rules: locked ? ["typography"] : [], rules: { ...original.body.rules,
    fonts: [{ kind: "packaged", id: "noto-sans", digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add" }, ...original.body.rules.fonts],
    typography: { ...original.body.rules.typography, body_size_px: 48, body_line_height: 1.5,
      panel: { schema_version: 1, horizontal_padding_em: 0.5, vertical_padding_em: 0.25, height: "content", title_anchor: "bottom", caption_anchor: "top" } },
  } });
  const selectedBody: StyleSourceBody = reducedV2 ? { schema_version: 2, style_type: "layout", description: "Reduced caption fitting", spec: {
    ...defaultStyleLayout, typography: body.rules.typography,
    ...(locked ? { locked: ["typography"] } : {}),
  } } : body;
  const profile = { metadata: { ...original.metadata, ref: { ...original.metadata.ref, digest: resourceContentDigest({ metadata: original.metadata, body: selectedBody }) } }, body: selectedBody };
  const input = { ...scene(), output: reducedV2 ? { width: 540, height: 960 } : { width: 1080, height: 1920 }, title: null, caption: content };
  const prepared = await prepareStyleScene(context, profile, input, fonts);
  const plane = prepared.text_planes[0]!;
  const result = await render.execute({ budget: { max_bytes: mediaLimits.maxPngBytes, max_duration_ms: mediaLimits.renderTimeoutMs, timeout_ms: mediaLimits.renderTimeoutMs },
    bundle: await publisher.publish(plane), expected_canvas: input.output, parameters: { caption: content }, measure_text: ["caption"], purpose: "frame", resource_grants: {}, task_id: input.task_id }, new AbortController().signal);
  expect(result.render_receipt?.renderer_id).toBe("onepix.render-window");
  const measured = result.text_measurements![0]!;
  expect(measured.content).toBe(content);
  expect(measured.font.family).toBe("onePixStyle0, onePixStyle1");
  expect(measured.font.weight).toBe("400");
  expect(measured.font.ready).toBe(true);
  expect(plane.region).toEqual(reducedV2 ? { x: 33, y: 765, width: 474, height: 118 } : { x: 65, y: 1530, width: 950, height: 236 });
  expect(plane.max_lines).toBe(3);
  return { plane, measured };
}

it("fits the original overflowing 48px caption using actual Chromium layout without changing its complete content or region", async () => {
  // Removing the compiler opt-in or host fitting restores the original four clipped rows.
  const { plane, measured } = await capture(originalCaption);
  expect(measured.overflow).toBe(false);
  expect(measured.font.size_px).toBeLessThan(48);
  expect(measured.font.size_px).toBeGreaterThan(24);
  expect(validateStyleTextMeasurement(plane, measured).line_count).toBeLessThanOrEqual(3);
}, 60_000);

it("keeps a short caption at its original font size", async () => {
  const { plane, measured } = await capture("小兔子在草地上快乐地蹦跳。");
  expect(measured.font.size_px).toBe(48);
  expect(validateStyleTextMeasurement(plane, measured).line_count).toBe(1);
}, 60_000);

it("preserves locked typography and refuses the original overflowing caption", async () => {
  const { plane, measured } = await capture(originalCaption, true);
  expect(measured.font.size_px).toBe(48);
  expect(measured.overflow).toBe(true);
  expect(() => validateStyleTextMeasurement(plane, measured)).toThrow(/clipped/u);
}, 60_000);

it("refuses text that still overflows at the readable font bound", async () => {
  const { plane, measured } = await capture(originalCaption.repeat(8));
  expect(measured.font.size_px).toBe(24);
  expect(measured.overflow).toBe(true);
  expect(() => validateStyleTextMeasurement(plane, measured)).toThrow(/clipped/u);
}, 60_000);

it("still enforces the original line limit when smaller glyphs fit inside the region", async () => {
  const { plane, measured } = await capture("第一行\n第二行\n第三行\n第四行");
  expect(measured.font.size_px).toBe(24);
  expect(measured.overflow).toBe(false);
  expect(() => validateStyleTextMeasurement(plane, measured)).toThrow(/line count/u);
}, 60_000);

it("scales V2 caption fitting and its readable bound with the 540px canvas", async () => {
  const { plane, measured } = await capture(originalCaption, false, true);
  expect(measured.font.size_px).toBeLessThan(24);
  expect(measured.font.size_px).toBeGreaterThan(12);
  expect(validateStyleTextMeasurement(plane, measured).line_count).toBeLessThanOrEqual(3);
  const unfit = await capture(originalCaption.repeat(8), false, true);
  expect(unfit.measured.font.size_px).toBe(12);
  expect(() => validateStyleTextMeasurement(unfit.plane, unfit.measured)).toThrow(/clipped/u);
}, 60_000);
