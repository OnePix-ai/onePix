import "../../support/configure-record-lease.js";
import { runFullPipelineFixture } from "./full-pipeline-runtime.js";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  app,
  BrowserWindow,
  protocol,
  session,
  type BrowserWindowConstructorOptions,
  type CallbackResponse,
  type OnBeforeRequestListenerDetails,
  type WebRequestFilter,
} from "electron";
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

import {
  privilegedProtocolSchemes,
  RenderGrantRegistry,
  type RenderGrantScope,
} from "../../../apps/desktop/src/main/protocols/index.js";
import {
  createFileRenderHost,
  createRenderWindowExecutor,
  createVerifiedRenderBootstrapFactory,
  RenderWindowPool,
  renderHostReadyPrefix,
  type RenderBrowserWindowLike,
  type RenderBrowserWindowOptions,
  type RenderSessionLike,
} from "../../../apps/desktop/src/main/render-window/index.js";
import { renderRepresentativeFixture } from "./style-owner-runtime.js";
import { applyDeterministicElectronColorProfile } from "../../../apps/desktop/src/main/electron-color-profile.js";
import { visualFixtureTimeouts } from "../../support/visual-fixture-timeouts.js";
import { fullPipelineVisualTimeouts } from "../../support/full-pipeline-visual-timeouts.js";

const deterministicElectronColorProfileReady =
  applyDeterministicElectronColorProfile(app, process.argv);

const fixtureArguments = process.argv.slice(-4);
const resultPath = requiredArgument(0);
const renderHostRoot = requiredArgument(1);
const resourcesRoot = requiredArgument(2);
const outputRoot = requiredArgument(3);
const fixtureTimeout = setTimeout(() => {
  writeResult({ fatal: "Visual fixture watchdog expired" });
  app.exit(2);
}, process.env.ONEPIX_FULL_PIPELINE_FIXTURE === "1" && process.env.ONEPIX_FULL_PIPELINE_FIX1 !== "1" && process.env.ONEPIX_PACKAGED_STYLE_PAIR !== "1"
  ? fullPipelineVisualTimeouts.fixtureWatchdogMs : visualFixtureTimeouts.fixtureWatchdogMs);

app.setPath("userData", join(outputRoot, "electron-profile"));
protocol.registerSchemesAsPrivileged(privilegedProtocolSchemes);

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
let keeperWindow: BrowserWindow | undefined;

async function main(): Promise<void> {
  await app.whenReady();
  mkdirSync(outputRoot, { recursive: true });
  keeperWindow = new BrowserWindow({
    height: 1,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
    width: 1,
  });

  const catalog = new ImmutableTemplateCatalog(resourcesRoot);
  const explicitRef = process.env.ONEPIX_VISUAL_PLANE_REF === undefined ? undefined :
    templateBundleRefSchema.parse(JSON.parse(process.env.ONEPIX_VISUAL_PLANE_REF));
  const managedRoot = process.env.ONEPIX_VISUAL_MANAGED_ROOT;
  if (explicitRef !== undefined && managedRoot === undefined) throw new TypeError("Explicit plane requires its test-owned managed root");
  const loader = managedRoot === undefined ? new ImmutableTemplateBundleLoader(resourcesRoot) :
    new CompositeTemplateBundleLoader(resourcesRoot, managedRoot);
  const catalogEntries = await catalog.list();
  if (catalogEntries.length !== 31) {
    throw new TypeError(
      `Expected 31 production templates, found ${catalogEntries.length}`,
    );
  }
  const selectedTemplateId = process.env.ONEPIX_VISUAL_TEMPLATE_ID;
  const entries = explicitRef !== undefined
    ? [(await loader.load(explicitRef.id, explicitRef.version, explicitRef.digest)).manifest]
    : selectedTemplateId === undefined
      ? catalogEntries
      : catalogEntries.filter(({ id }) => id === selectedTemplateId);
  if (
    (explicitRef === undefined && selectedTemplateId === undefined && entries.length !== 31) ||
    (selectedTemplateId !== undefined && entries.length !== 1)
  ) {
    throw new TypeError(`Expected 31 production templates, found ${entries.length}`);
  }
  const registry = new RenderGrantRegistry();
  const executor = createRenderWindowExecutor({
    createBootstrap: createVerifiedRenderBootstrapFactory({
      loader,
      registry,
    }),
    createBrowserWindow: instrumentWindow,
    registry,
    renderHost: createFileRenderHost(renderHostRoot),
    sessionFromPartition: instrumentSession,
    templateLoader: loader,
  });
  const pool = new RenderWindowPool(executor);
  if (process.env.ONEPIX_FULL_PIPELINE_FIXTURE === "1") {
    if (!managedRoot) throw Error("Full pipeline fixture requires managed directory");
    activeDiagnostics = { captures: [], assets: new Set(), console: [], fonts: new Set(), network: [], protocol: [] };
    const fullPipeline = await runFullPipelineFixture({ resourcesRoot, managedRoot, outputRoot, bridge: { render: async (payload, signal) => {
      const scope = payload.grant_scope;
      const content = (values: typeof scope.media) => values.map(({ media_type, ...value }) => ({ ...value, mediaType: media_type }));
      const grant = issueGrant(registry, { bundle: scope.bundle, media: content(scope.media), resources: content(scope.resources), purpose: scope.purpose, taskId: scope.task_id });
      try { return await pool.render(payload.request, grant, signal); } finally { registry.revoke(grant); }
    } } });
    writeResult({ fullPipeline, diagnostics: snapshotDiagnostics(activeDiagnostics) });
    clearTimeout(fixtureTimeout); keeperWindow.destroy(); app.quit(); return;
  }
  if (process.env.ONEPIX_VISUAL_STYLE_OWNER === "1") {
    if (!managedRoot) throw new Error("Style owner fixture requires its managed directory");
    activeDiagnostics = { captures: [], assets: new Set(), console: [], fonts: new Set(), network: [], protocol: [] };
    const representative = await renderRepresentativeFixture({
      resourcesRoot, managedRoot, outputRoot, replay: process.env.ONEPIX_VISUAL_STYLE_OWNER_REPLAY === "1", compose: process.env.ONEPIX_VISUAL_STYLE_COMPOSITION === "1",
      bridge: { render: async (payload, signal) => {
        const scope = payload.grant_scope;
        const content = (values: typeof scope.media) => values.map(({ media_type, ...value }) => ({ ...value, mediaType: media_type }));
        const grant = issueGrant(registry, { bundle: scope.bundle, media: content(scope.media), resources: content(scope.resources), purpose: scope.purpose, taskId: scope.task_id });
        try { return await pool.render(payload.request, grant, signal); }
        finally { registry.revoke(grant); }
      } },
    });
    writeResult({ electron: process.versions.electron, platform: process.platform, runtimeArch: process.arch, representative: { ...representative, diagnostics: snapshotDiagnostics(activeDiagnostics) } });
    clearTimeout(fixtureTimeout); keeperWindow.destroy(); app.quit(); return;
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
    const grant = issueGrant(registry, {
      bundle: {
        digest: entry.digest,
        id: entry.id,
        version: entry.version,
      },
      media: [],
      purpose: "preview",
      resources: [],
      taskId,
    });
    const rendered = await pool.render(
      request,
      grant,
      new AbortController().signal,
    );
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
  clearTimeout(fixtureTimeout);
  keeperWindow.destroy();
  app.quit();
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

function issueGrant(
  registry: RenderGrantRegistry,
  scope: RenderGrantScope,
) {
  const token = registry.issue(scope, mediaLimits.renderTimeoutMs);
  const grant = registry.consume(token, scope);
  if (grant === undefined) {
    throw new Error("Visual fixture grant was not consumed");
  }
  return grant;
}

function instrumentSession(
  partition: string,
  options: { readonly cache: false },
): RenderSessionLike {
  const raw = session.fromPartition(partition, options);
  const handle = raw.protocol.handle.bind(raw.protocol);
  raw.protocol.handle = (scheme, handler) => {
    handle(scheme, async (request) => {
      try {
        const response = await handler(request);
        if (!response.ok) {
          activeDiagnostics?.protocol.push(
            `${request.url}:${response.status}`,
          );
        }
        return response;
      } catch (error) {
        activeDiagnostics?.protocol.push(
          `${request.url}:${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        throw error;
      }
    });
  };
  const onBeforeRequest = raw.webRequest.onBeforeRequest.bind(raw.webRequest);
  type BeforeRequestListener = (
    details: OnBeforeRequestListenerDetails,
    callback: (response: CallbackResponse) => void,
  ) => void;
  const observe = (
    listener: BeforeRequestListener | null,
  ): BeforeRequestListener | null =>
    listener === null
      ? null
      : (details, callback) => {
          recordRequest(details.url);
          listener(details, callback);
        };
  raw.webRequest.onBeforeRequest = ((
    filterOrListener: WebRequestFilter | BeforeRequestListener | null,
    listener?: BeforeRequestListener | null,
  ): void => {
    if (
      filterOrListener === null ||
      typeof filterOrListener === "function"
    ) {
      onBeforeRequest(observe(filterOrListener));
      return;
    }
    onBeforeRequest(filterOrListener, observe(listener ?? null));
  }) as typeof raw.webRequest.onBeforeRequest;
  return raw as unknown as RenderSessionLike;
}

function instrumentWindow(
  options: RenderBrowserWindowOptions,
): RenderBrowserWindowLike {
  const raw = new BrowserWindow(
    options as unknown as BrowserWindowConstructorOptions,
  );
  const contents = raw.webContents;
  contents.on("console-message", (...args: unknown[]) => {
    const details = args.find(
      (candidate) =>
        candidate !== null &&
        typeof candidate === "object" &&
        "message" in candidate &&
        typeof candidate.message === "string",
    ) as { readonly message: string } | undefined;
    if (
      details !== undefined &&
      !details.message.startsWith(renderHostReadyPrefix)
    ) {
      activeDiagnostics?.console.push(details.message);
    }
  });
  contents.on("did-fail-load", (_event, code, description, url) => {
    activeDiagnostics?.protocol.push(
      `did-fail-load:${code}:${description}:${url}`,
    );
  });
  const contentsProxy = new Proxy(contents, {
    get(owner, property) {
      if (property === "capturePage") {
        return async (...args: Parameters<typeof contents.capturePage>) => {
          const fonts = (await contents.executeJavaScript(
            `Array.from(document.fonts)` +
              `.filter((face) => face.status === "loaded")` +
              `.map((face) => face.family.replaceAll('"', ''))`,
          )) as unknown;
          if (Array.isArray(fonts)) {
            for (const family of fonts) {
              if (typeof family === "string") {
                activeDiagnostics?.fonts.add(family);
              }
            }
          }
          const image = await contents.capturePage(...args);
          if (process.env.ONEPIX_VISUAL_PLANE_REF !== undefined) activeDiagnostics?.captures.push(image.getSize(1));
          return image;
        };
      }
      const value = Reflect.get(owner, property, owner) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(owner)
        : value;
    },
  });
  return new Proxy(raw, {
    get(owner, property) {
      if (property === "webContents") {
        return contentsProxy;
      }
      const value = Reflect.get(owner, property, owner) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(owner)
        : value;
    },
  }) as unknown as RenderBrowserWindowLike;
}

function recordRequest(value: string): void {
  const diagnostics = activeDiagnostics;
  if (diagnostics === undefined) {
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    diagnostics.network.push(value);
    return;
  }
  if (url.protocol !== "onepix-render:") {
    diagnostics.network.push(value);
    return;
  }
  const prefix = "/render/bundle/";
  if (url.pathname.startsWith(prefix)) {
    const logicalPath = url.pathname
      .slice(prefix.length)
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    if (
      /\.(?:avif|gif|jpe?g|png|webp|woff2?)$/iu.test(
        basename(logicalPath),
      )
    ) {
      diagnostics.assets.add(logicalPath);
    }
  }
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

if (deterministicElectronColorProfileReady) {
  void main().catch((error: unknown) => {
    clearTimeout(fixtureTimeout);
    writeResult({
      diagnostics:
        activeDiagnostics === undefined
          ? undefined
          : snapshotDiagnostics(activeDiagnostics),
      fatal: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    });
    keeperWindow?.destroy();
    app.exit(1);
  });
}
