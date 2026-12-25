import "../../support/configure-record-lease.js";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { app, session } from "electron";
import { StandaloneRenderHost } from "../../../packages/node-engine/src/render.js";
import type { UtilityRenderBridgePort } from "../../../apps/desktop/src/utility/media/preview-service.js";
import {
  mediaLimits,
  renderRequestSchema,
  type RenderRequest,
  type RenderTextMeasurement,
} from "@onepix/media";
import { templateBundleRefSchema, taskIdSchema } from "@onepix/domain";
import {
  CompositeTemplateBundleLoader,
  ImmutableTemplateBundleLoader,
  ImmutableTemplateCatalog,
} from "@onepix/resources/node";

import { renderRepresentativeFixture } from "./style-owner-runtime.js";
import { applyDeterministicElectronColorProfile } from "../../../apps/desktop/src/main/electron-color-profile.js";
import { visualFixtureTimeouts } from "../../support/visual-fixture-timeouts.js";

const fixtureArguments = process.argv.slice(-4);
const resultPath = requiredArgument(0);
const documentRuntimeRoot = requiredArgument(1);
const resourcesRoot = requiredArgument(2);
const outputRoot = requiredArgument(3);
interface MutableDiagnostics {
  readonly captures: Array<{ width: number; height: number }>;
  readonly assets: Set<string>;
  readonly console: string[];
  readonly fonts: Set<string>;
  readonly network: string[];
  readonly protocol: string[];
}

interface TemplateVisualResult {
  readonly textMeasurements?: readonly RenderTextMeasurement[];
  readonly diagnostics: {
    readonly assets: readonly string[];
    readonly console: readonly string[];
    readonly fonts: readonly string[];
    readonly network: readonly string[];
    readonly protocol: readonly string[];
  };
  readonly expectedAssets: readonly string[];
  readonly expectedFonts: readonly string[];
  readonly file: string;
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly id: string;
  readonly pngSha256: string;
  readonly width: number;
}

let activeDiagnostics: MutableDiagnostics | undefined;
let host: StandaloneRenderHost | undefined;
type RunPipeline = (options: {
  resourcesRoot: string;
  managedRoot: string;
  outputRoot: string;
  bridge: UtilityRenderBridgePort;
}) => Promise<unknown>;

async function main(runFullPipelineFixture: RunPipeline): Promise<void> {
  await app.whenReady();
  mkdirSync(outputRoot, { recursive: true });
  // Any attempt to open a browser or issue a web request is a fixture failure.
  app.on("web-contents-created", () => {
    activeDiagnostics?.console.push("Unexpected web contents");
    throw new Error("Native style rendering must not open a web page");
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    activeDiagnostics?.network.push(details.url);
    callback({cancel: true});
  });

  const catalog = new ImmutableTemplateCatalog(resourcesRoot);
  const explicitRef = process.env.ONEPIX_VISUAL_PLANE_REF === undefined ? undefined :
    templateBundleRefSchema.parse(JSON.parse(process.env.ONEPIX_VISUAL_PLANE_REF));
  const managedRoot = process.env.ONEPIX_VISUAL_MANAGED_ROOT;
  if (explicitRef !== undefined && managedRoot === undefined) throw new TypeError("Explicit plane requires its test-owned managed root");
  const loader = managedRoot === undefined ? new ImmutableTemplateBundleLoader(resourcesRoot) :
    new CompositeTemplateBundleLoader(resourcesRoot, managedRoot);
  // Managed planes are independent of the built-in gallery. Avoid reading and
  // hashing the whole gallery for each isolated title or subtitle measurement.
  const catalogEntries = explicitRef === undefined ? await catalog.list() : [];
  const selectedTemplateId = process.env.ONEPIX_VISUAL_TEMPLATE_ID;
  const entries = explicitRef !== undefined
    ? [(await loader.load(explicitRef.id, explicitRef.version, explicitRef.digest)).manifest]
    : selectedTemplateId === undefined
      ? catalogEntries
      : catalogEntries.filter(({ id }) => id === selectedTemplateId);
  if (
    (explicitRef === undefined && catalogEntries.length !== 31) ||
    (selectedTemplateId !== undefined && entries.length !== 1)
  ) {
    throw new TypeError(`Expected 31 production templates, found ${entries.length}`);
  }
  host = new StandaloneRenderHost({
    documentRuntimeRoot,
    templateLoader: {
      async load(id, version, digest) {
        const bundle = await loader.load(id, version, digest);
        return {
          ...bundle,
          files: bundle.files.map(file => ({
            ...file,
            readBytes() {
              const bytes = file.readBytes();
              if (file.mediaType.startsWith("font/") || file.mediaType.startsWith("image/")) {
                activeDiagnostics?.assets.add(file.path);
              }
              for (const font of bundle.manifest.fonts) {
                if (font.path === file.path) activeDiagnostics?.fonts.add(font.family);
              }
              return bytes;
            },
          })),
        };
      },
    },
    content: {
      async read(target) {
        activeDiagnostics?.protocol.push(target);
        throw Error("Visual templates may only use verified bundle assets");
      },
    },
  });
  const renderer = host;
  const bridge: UtilityRenderBridgePort = {
    async render(payload, signal) {
      const result = await renderer.render(payload, signal);
      activeDiagnostics?.captures.push({ width: result.width, height: result.height });
      return result;
    },
  };
  if (process.env.ONEPIX_FULL_PIPELINE_FIXTURE === "1") {
    if (!managedRoot) throw Error("Full pipeline fixture requires managed directory");
    activeDiagnostics = { captures: [], assets: new Set(), console: [], fonts: new Set(), network: [], protocol: [] };
    const fullPipeline = await runFullPipelineFixture({ resourcesRoot, managedRoot, outputRoot, bridge });
    writeResult({ fullPipeline, diagnostics: snapshotDiagnostics(activeDiagnostics) });
    return;
  }
  if (process.env.ONEPIX_VISUAL_STYLE_OWNER === "1") {
    if (!managedRoot) throw new Error("Style owner fixture requires its managed directory");
    activeDiagnostics = { captures: [], assets: new Set(), console: [], fonts: new Set(), network: [], protocol: [] };
    const representative = await renderRepresentativeFixture({
      resourcesRoot, managedRoot, outputRoot, replay: process.env.ONEPIX_VISUAL_STYLE_OWNER_REPLAY === "1", compose: process.env.ONEPIX_VISUAL_STYLE_COMPOSITION === "1",
      bridge,
    });
    writeResult({ electron: process.versions.electron, platform: process.platform, runtimeArch: process.arch, representative: { ...representative, diagnostics: snapshotDiagnostics(activeDiagnostics) } });
    return;
  }
  const templates: TemplateVisualResult[] = [];

  for (const [index, entry] of entries.entries()) {
    const loaded = await loader.load(entry.id, entry.version, entry.digest);
    activeDiagnostics = {
      captures: [],
      assets: new Set(),
      console: [],
      fonts: new Set(),
      network: [],
      protocol: [],
    };
    const taskId = process.env.ONEPIX_VISUAL_TASK_ID === undefined ? opaqueId("task", index) : taskIdSchema.parse(process.env.ONEPIX_VISUAL_TASK_ID);
    const request = renderRequest(entry, taskId, index);
    const rendered = await bridge.render({
      request,
      grant_scope: { bundle: request.bundle, media: [], purpose: "preview", resources: [], task_id: request.task_id },
    }, new AbortController().signal);
    const png = new Uint8Array(rendered.png);
    const file = `${entry.id}.png`;
    writeFileSync(join(outputRoot, file), png);
    templates.push({
      diagnostics: snapshotDiagnostics(activeDiagnostics),
      expectedAssets: loaded.manifest.files
        .filter(({ mediaType }) =>
          mediaType.startsWith("font/") || mediaType.startsWith("image/")
        )
        .map(({ path }) => path)
        .sort(compareUtf8),
      expectedFonts: loaded.manifest.fonts
        .map(({ family }) => family)
        .sort(compareUtf8),
      file,
      hasAlpha: rendered.has_alpha,
      height: rendered.height,
      id: entry.id,
      pngSha256: createHash("sha256").update(png).digest("hex"),
      width: rendered.width,
      ...(rendered.text_measurements === undefined ? {} : { textMeasurements: rendered.text_measurements }),
    });
    activeDiagnostics = undefined;
  }

  writeResult({
    electron: process.versions.electron,
    platform: process.platform,
    runtimeArch: process.arch,
    templates,
  });
}

function renderRequest(
  entry: Awaited<ReturnType<ImmutableTemplateCatalog["list"]>>[number],
  taskId: string,
  index: number,
): RenderRequest {
  const parameters = Object.fromEntries(
    Object.entries(entry.parameters).map(([name, parameter]) => [
      name,
      parameter.default,
    ]),
  );
  const measuredTitle = process.env.ONEPIX_VISUAL_MEASURE_TITLE;
  const measuredField = process.env.ONEPIX_VISUAL_MEASURE_FIELD ?? "title";
  if (measuredTitle !== undefined) parameters[measuredField] = measuredTitle;
  return renderRequestSchema.parse({
    bundle: {
      digest: entry.digest,
      id: entry.id,
      version: entry.version,
    },
    correlation_id: opaqueId("correlation", index),
    expected_canvas: {
      height: entry.canvas.height,
      width: entry.canvas.width,
    },
    max_png_bytes: mediaLimits.maxPngBytes,
    parameters,
    ...(measuredTitle === undefined ? {} : { measure_text: [measuredField] }),
    purpose: "preview",
    request_id: opaqueId("render", index),
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timeout_ms: mediaLimits.renderTimeoutMs,
  });
}

function snapshotDiagnostics(value: MutableDiagnostics) {
  return {
    ...(value.captures.length === 0 ? {} : { captures: [...value.captures] }),
    assets: [...value.assets].sort(compareUtf8),
    console: [...value.console],
    fonts: [...value.fonts].sort(compareUtf8),
    network: [...value.network],
    protocol: [...value.protocol],
  };
}

function opaqueId(prefix: string, index: number): string {
  return `${prefix}_${index.toString(36).padStart(26, "0")}`;
}

function requiredArgument(index: number): string {
  const value = fixtureArguments[index];
  if (value === undefined) {
    throw new Error("Missing template visual fixture argument");
  }
  return value;
}

function compareUtf8(left: string, right: string): number {
  return Buffer.from(left).compare(Buffer.from(right));
}

function writeResult(value: unknown): void {
  writeFileSync(resultPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function runNativeVisualFixture(
  pipeline: RunPipeline,
  watchdogMs: number = visualFixtureTimeouts.fixtureWatchdogMs,
): void {
  startVisualFixture(pipeline, watchdogMs);
}

function startVisualFixture(pipeline: RunPipeline, watchdogMs: number): void {
  const ready = applyDeterministicElectronColorProfile(app, process.argv);
  if (ready) {
    app.setPath("userData", join(outputRoot, "electron-profile"));
    app.on("window-all-closed", () => undefined);
    const fixtureTimeout = setTimeout(() => {
      writeResult({ fatal: "Visual fixture watchdog expired" });
      app.exit(2);
    }, watchdogMs);
    void main(pipeline).finally(async () => {
      await host?.close();
      clearTimeout(fixtureTimeout);
    }).then(() => app.quit(), (error: unknown) => {
      writeResult({
        diagnostics: activeDiagnostics && snapshotDiagnostics(activeDiagnostics),
        fatal: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
      app.exit(1);
    });
  }
}
