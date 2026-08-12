import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";

import {
  app,
  BrowserWindow,
  nativeImage,
  protocol,
  session,
  type BrowserWindowConstructorOptions,
} from "electron";
import {
  mediaLimits,
  renderRequestSchema,
  type RenderRequest,
} from "@onepix/media";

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
  type RenderBrowserWindowLike,
  type RenderBrowserWindowOptions,
} from "../../../apps/desktop/src/main/render-window/index.js";

const fixtureArguments = process.argv.slice(-7);

function requiredFixtureArgument(index: number): string {
  const value = fixtureArguments[index];
  if (value === undefined) {
    throw new Error("Missing RenderWindow Electron fixture arguments");
  }
  return value;
}

const resultPath = requiredFixtureArgument(0);
const hostRoot = requiredFixtureArgument(1);
const httpUrl = requiredFixtureArgument(2);
const httpsUrl = requiredFixtureArgument(3);
const webSocketUrl = requiredFixtureArgument(4);
const userDataRoot = requiredFixtureArgument(5);
const fontPath = requiredFixtureArgument(6);
const progressPath = `${resultPath}.progress`;
const progressEvents: string[] = [];

function recordProgress(event: string): void {
  progressEvents.push(event);
  writeFileSync(progressPath, JSON.stringify(progressEvents), "utf8");
}

const fixtureWatchdog = setTimeout(() => {
  recordProgress("fatal:fixture-watchdog");
  writeFileSync(
    resultPath,
    JSON.stringify({
      fatal:
        `RenderWindow fixture watchdog expired; progress: ` +
        JSON.stringify(progressEvents),
    }),
    "utf8",
  );
  app.exit(2);
}, 25_000);

recordProgress("before-user-data");
app.setPath("userData", userDataRoot);
recordProgress("after-user-data");
protocol.registerSchemesAsPrivileged(privilegedProtocolSchemes);
recordProgress("after-register-schemes");

const bundleDigest = "a".repeat(64);
const taskId = "task_01j00000000000000000000000";
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const fontBytes = new Uint8Array(readFileSync(fontPath));
const fontFamily = "OnePixFixture";

function pngPixel(red: number, green: number, blue: number): Uint8Array {
  const chunk = (type: string, payload: Uint8Array): Buffer => {
    const typeBytes = Buffer.from(type, "ascii");
    const body = Buffer.concat([typeBytes, payload]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(payload.byteLength);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, red, green, blue, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb8_8320 : 0);
    }
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

const posterBytes = pngPixel(20, 220, 120);
const backdropBytes = pngPixel(240, 40, 60);
const shapeBytes = pngPixel(30, 80, 240);
const scriptBytes = new TextEncoder().encode(
  "globalThis.__onepix_untrusted_script__ = true; export default 1;",
);
const posterDigest = sha256(posterBytes);
const backdropDigest = sha256(backdropBytes);
const shapeDigest = sha256(shapeBytes);
const scriptDigest = sha256(scriptBytes);
const posterTarget = "fixture-poster";
const backdropTarget = "fixture-backdrop";
const shapeTarget = "fixture-shape";
const scriptTarget = "fixture-script";
const entryHtml = [
  "<!doctype html>",
  '<link rel="stylesheet" href="style.css">',
  '<main class="frame"><h1 data-onepix-field="title"></h1>',
  '<p data-onepix-field="enabled"></p>',
  '<img class="poster" data-onepix-field="poster">',
  '<div class="shape"></div>',
  '<video class="video-poster" poster="poster.png"></video></main>',
].join("");
const unsafeEntryHtml = [
  "<!doctype html>",
  '<style data-onepix-field="title"></style>',
  '<main class="frame">unsafe</main>',
].join("");
const entryCss = [
  `@font-face{font-family:"${fontFamily}";src:url("fixture.woff2") format("woff2");font-style:normal;font-weight:400;}`,
  ":host{display:block;width:100%;height:100%;}",
  ".frame{box-sizing:border-box;width:50%;height:100%;",
  `margin:0;padding:24px;background-image:url("onepix-render://host/render/resource/${backdropDigest}");`,
  `color:white;font-family:"${fontFamily}";}`,
  ".poster{display:block;width:24px;height:24px;}",
  `.shape{float:left;width:24px;height:24px;shape-outside:url("onepix-render://host/render/resource/${shapeDigest}");}`,
  ".video-poster{display:block;width:32px;height:24px;}",
].join("");
const entryBytes = new TextEncoder().encode(entryHtml);
const unsafeEntryBytes = new TextEncoder().encode(unsafeEntryHtml);
const cssBytes = new TextEncoder().encode(entryCss);
let fontReads = 0;

function renderRequest(suffix: string): RenderRequest {
  return renderRequestSchema.parse({
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    correlation_id: `correlation_01j0000000000000000000000${suffix}`,
    expected_canvas: { height: 180, width: 320 },
    max_png_bytes: mediaLimits.maxPngBytes,
    parameters: { enabled: true, title: "Isolated render" },
    purpose: "preview",
    request_id: `render_01j0000000000000000000000${suffix}`,
    resource_grants: {
      backdrop: {
        digest: backdropDigest,
        id: "res_01j00000000000000000000001",
        schema_version: 1,
        task_id: taskId,
      },
      poster: {
        digest: posterDigest,
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      },
      scriptProbe: {
        digest: scriptDigest,
        id: "res_01j00000000000000000000003",
        schema_version: 1,
        task_id: taskId,
      },
      shape: {
        digest: shapeDigest,
        id: "res_01j00000000000000000000002",
        schema_version: 1,
        task_id: taskId,
      },
    },
    schema_version: 1,
    task_id: taskId,
    timeout_ms: mediaLimits.renderTimeoutMs,
  });
}

function scope(): RenderGrantScope {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    media: [],
    purpose: "preview",
    resources: [
      {
        digest: backdropDigest,
        mediaType: "image/png",
        size: backdropBytes.byteLength,
        target: backdropTarget,
      },
      {
        digest: posterDigest,
        mediaType: "image/png",
        size: posterBytes.byteLength,
        target: posterTarget,
      },
      {
        digest: scriptDigest,
        mediaType: "text/javascript",
        size: scriptBytes.byteLength,
        target: scriptTarget,
      },
      {
        digest: shapeDigest,
        mediaType: "image/png",
        size: shapeBytes.byteLength,
        target: shapeTarget,
      },
    ],
    taskId,
  };
}

function issueGrant(registry: RenderGrantRegistry) {
  const value = scope();
  const token = registry.issue(value, mediaLimits.renderTimeoutMs);
  const grant = registry.consume(token, value);
  if (grant === undefined) {
    throw new Error("Fixture grant was not consumed");
  }
  return grant;
}

function templateFiles() {
  const html = mode === "unsafe-style" ? unsafeEntryBytes : entryBytes;
  return [
    {
      mediaType: "text/html",
      path: "index.html",
      readBytes: () => new Uint8Array(html),
      sha256: sha256(html),
      size: html.byteLength,
    },
    {
      mediaType: "text/css",
      path: "style.css",
      readBytes: () => new Uint8Array(cssBytes),
      sha256: sha256(cssBytes),
      size: cssBytes.byteLength,
    },
    {
      mediaType: "font/woff2",
      path: "fixture.woff2",
      readBytes: () => {
        fontReads += 1;
        return new Uint8Array(fontBytes);
      },
      sha256: sha256(fontBytes),
      size: fontBytes.byteLength,
    },
    {
      mediaType: "image/png",
      path: "poster.png",
      readBytes: () => new Uint8Array(posterBytes),
      sha256: sha256(posterBytes),
      size: posterBytes.byteLength,
    },
  ] as const;
}

const templateLoader = {
  async load() {
    await delay(150);
    return {
      files: templateFiles(),
      manifest: {
        digest: bundleDigest,
        id: "onepix.320x180.test-card",
        version: "1.0.0",
      },
    };
  },
};

let backdropCloses = 0;
let backgroundReadyAtCapture = false;
let fontReadAtCapture = false;
let fontReadyAtCapture = false;
let shapeCloses = 0;
let visualResourcesReadyAtCapture = false;
const resourceReads = { backdrop: 0, poster: 0, script: 0, shape: 0 };
const content = {
  async read(target: string) {
    const isBackdrop = target === backdropTarget;
    const isShape = target === shapeTarget;
    const isScript = target === scriptTarget;
    const bytes =
      isBackdrop
        ? backdropBytes
        : isShape
          ? shapeBytes
          : isScript
            ? scriptBytes
            : target === posterTarget
              ? posterBytes
              : undefined;
    if (bytes === undefined) {
      throw new TypeError("Unknown fixture resource");
    }
    if (isBackdrop) {
      resourceReads.backdrop += 1;
      await delay(300);
    } else if (isShape) {
      resourceReads.shape += 1;
      await delay(900);
    } else if (isScript) {
      resourceReads.script += 1;
    } else {
      resourceReads.poster += 1;
    }
    return {
      bytes: new Uint8Array(bytes),
      close: async () => {
        if (isBackdrop) {
          backdropCloses += 1;
        } else if (isShape) {
          shapeCloses += 1;
        }
      },
      mediaType: isScript ? "text/javascript" : "image/png",
      sha256: sha256(bytes),
    };
  },
};

const descriptorLoader = {
  async load() {
    return {
      manifest: {
        agentMetadata: {
          compatibleInputs: [],
          summary: "Electron isolation fixture",
          tags: ["fixture"],
          visualTraits: ["high-contrast"],
        },
        assets: [],
        capabilities: { inputs: [], media: [] },
        canvas: { dpr: 1, height: 180, width: 320 },
        category: "static",
        digest: bundleDigest,
        displayName: "Electron isolation fixture",
        entry: "index.html",
        files: [
          {
            license: "Apache-2.0",
            mediaType: "text/html",
            path: "index.html",
            sha256: sha256(entryBytes),
            size: entryBytes.byteLength,
          },
          {
            license: "Apache-2.0",
            mediaType: "text/css",
            path: "style.css",
            sha256: sha256(cssBytes),
            size: cssBytes.byteLength,
          },
          {
            license: "Apache-2.0",
            mediaType: "font/woff2",
            path: "fixture.woff2",
            sha256: sha256(fontBytes),
            size: fontBytes.byteLength,
          },
          {
            license: "Apache-2.0",
            mediaType: "image/png",
            path: "poster.png",
            sha256: sha256(posterBytes),
            size: posterBytes.byteLength,
          },
        ],
        fonts: [
          {
            family: fontFamily,
            path: "fixture.woff2",
            style: "normal",
            weight: 400,
          },
        ],
        hidden: false,
        id: "onepix.320x180.test-card",
        parameters: {
          enabled: { type: "boolean" },
          title: { type: "string" },
        },
        schemaVersion: 1,
        version: "1.0.0",
      },
    };
  },
};

interface SecurityProbe {
  readonly arbitraryIpc: string;
  readonly clipboardDenied: boolean;
  readonly crossSchemeFetchDenied: boolean;
  readonly dpr: number;
  readonly electron: string;
  readonly gatewayScriptDenied: boolean;
  readonly geolocationDenied: boolean;
  readonly height: number;
  readonly httpFetchDenied: boolean;
  readonly httpsFetchDenied: boolean;
  readonly onePixPreload: string;
  readonly popupDenied: boolean;
  readonly process: string;
  readonly require: string;
  readonly sameOriginFetch: boolean;
  readonly webSocketDenied: boolean;
  readonly width: number;
  readonly workerDenied: boolean;
}

type FixtureMode = "capture" | "crash" | "navigate" | "unsafe-style";

let probe: SecurityProbe | undefined;
let mode: FixtureMode = "capture";
let keeperWindow: BrowserWindow | undefined;

function bindMethods<T extends object>(target: T): T {
  return new Proxy(target, {
    get(owner, property) {
      const value = Reflect.get(owner, property, owner) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(owner)
        : value;
    },
  });
}

function instrumentWindow(
  options: RenderBrowserWindowOptions,
): RenderBrowserWindowLike {
  const raw = new BrowserWindow(
    options as unknown as BrowserWindowConstructorOptions,
  );
  void recordProgress(`window-created:${mode}`);
  const contents = raw.webContents;
  const contentsProxy = new Proxy(contents, {
    get(owner, property) {
      if (property === "capturePage") {
        return async (...args: Parameters<typeof contents.capturePage>) => {
          await recordProgress(`capture-enter:${mode}`);
          if (mode === "capture") {
            backgroundReadyAtCapture = backdropCloses > 0;
            fontReadAtCapture = fontReads > 0;
            fontReadyAtCapture = await contents.executeJavaScript(
              `Array.from(document.fonts).some((face) => ` +
              `face.family.replaceAll('"', '') === ${JSON.stringify(fontFamily)} && ` +
              `face.status === "loaded")`,
            ) as boolean;
            visualResourcesReadyAtCapture =
              backdropCloses > 0 && shapeCloses > 0;
          }
          if (mode === "crash") {
            contents.forcefullyCrashRenderer();
            await delay(100);
          }
          if (mode === "navigate") {
            await contents.executeJavaScript(
              `location.href = ${JSON.stringify(httpUrl)}; "attempted"`,
            );
            await delay(100);
          }
          if (mode === "capture") {
            probe = (await contents.executeJavaScript(
              `(${securityProbe.toString()})(${JSON.stringify({
                httpUrl,
                httpsUrl,
                scriptUrl:
                  `onepix-render://host/render/resource/${scriptDigest}`,
                webSocketUrl,
              })})`,
            )) as SecurityProbe;
            await recordProgress("security-probe-complete");
          }
          const image = await contents.capturePage(...args);
          await recordProgress(`capture-complete:${mode}`);
          return image;
        };
      }
      const value = Reflect.get(owner, property, owner) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(owner)
        : value;
    },
  });
  return new Proxy(bindMethods(raw), {
    get(owner, property) {
      if (property === "webContents") {
        return contentsProxy;
      }
      return Reflect.get(owner, property, owner);
    },
  }) as unknown as RenderBrowserWindowLike;
}

async function securityProbe(urls: {
  httpUrl: string;
  httpsUrl: string;
  scriptUrl: string;
  webSocketUrl: string;
}): Promise<SecurityProbe> {
  const denied = async (operation: () => Promise<unknown>): Promise<boolean> => {
    try {
      await operation();
      return false;
    } catch {
      return true;
    }
  };
  const webSocketDenied = await new Promise<boolean>((resolve) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(urls.webSocketUrl);
    } catch {
      resolve(true);
      return;
    }
    const timeout = setTimeout(() => {
      socket.close();
      resolve(true);
    }, 500);
    socket.addEventListener("open", () => {
      clearTimeout(timeout);
      socket.close();
      resolve(false);
    }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      resolve(true);
    }, { once: true });
  });
  const workerDenied = await new Promise<boolean>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(urls.httpUrl);
    } catch {
      resolve(true);
      return;
    }
    const timeout = setTimeout(() => {
      worker.terminate();
      resolve(true);
    }, 500);
    worker.addEventListener("message", () => {
      clearTimeout(timeout);
      worker.terminate();
      resolve(false);
    }, { once: true });
    worker.addEventListener("error", () => {
      clearTimeout(timeout);
      worker.terminate();
      resolve(true);
    }, { once: true });
  });
  const geolocationDenied =
    navigator.geolocation === undefined ||
    await new Promise<boolean>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        () => resolve(false),
        () => resolve(true),
        { timeout: 500 },
      );
    });
  const clipboardDenied =
    navigator.clipboard === undefined ||
    await denied(() => navigator.clipboard.readText());
  const globalValue = globalThis as typeof globalThis & {
    electron?: unknown;
    ipcRenderer?: unknown;
    onePix?: unknown;
    process?: unknown;
    require?: unknown;
  };
  return {
    arbitraryIpc: typeof globalValue.ipcRenderer,
    clipboardDenied,
    crossSchemeFetchDenied: await denied(() =>
      fetch("onepix-template://bundle/index.html"),
    ),
    dpr: devicePixelRatio,
    electron: typeof globalValue.electron,
    gatewayScriptDenied: await denied(() => import(urls.scriptUrl)),
    geolocationDenied,
    height: innerHeight,
    httpFetchDenied: await denied(() => fetch(urls.httpUrl)),
    httpsFetchDenied: await denied(() => fetch(urls.httpsUrl)),
    onePixPreload: typeof globalValue.onePix,
    popupDenied: window.open(urls.httpUrl) === null,
    process: typeof globalValue.process,
    require: typeof globalValue.require,
    sameOriginFetch: await fetch(
      "onepix-render://host/render/manifest.json",
    ).then((response) => response.ok),
    webSocketDenied,
    width: innerWidth,
    workerDenied,
  };
}

async function main(): Promise<void> {
  await app.whenReady();
  await recordProgress("app-ready");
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
  const registry = new RenderGrantRegistry();
  const executor = createRenderWindowExecutor({
    content,
    createBootstrap: createVerifiedRenderBootstrapFactory({
      loader: descriptorLoader,
      registry,
    }),
    createBrowserWindow: instrumentWindow,
    registry,
    renderHost: createFileRenderHost(hostRoot),
    sessionFromPartition: (partition, options) =>
      session.fromPartition(partition, options),
    templateLoader,
  });
  const pool = new RenderWindowPool(executor);
  await recordProgress("executor-ready");
  const successfulRequest = renderRequest("0");
  await recordProgress("capture-render-start");
  const successful = await pool.render(
    successfulRequest,
    issueGrant(registry),
    new AbortController().signal,
  );
  await recordProgress("capture-render-complete");
  const capturedImage = nativeImage.createFromBuffer(Buffer.from(successful.png));
  const capturedSize = capturedImage.getSize(1);
  if (capturedSize.width !== 320 || capturedSize.height !== 180) {
    throw new TypeError("Fixture PNG has unexpected decoded dimensions");
  }
  const pixels = capturedImage.toBitmap({ scaleFactor: 1 });
  const nonblank = pixels.some(
    (value, index) => index % 4 !== 3 && value !== 0,
  );

  mode = "navigate";
  await recordProgress("navigation-render-start");
  const navigation = await pool.render(
    renderRequest("1"),
    issueGrant(registry),
    new AbortController().signal,
  ).then(
    () => ({ rejected: false }),
    (error: unknown) => ({
      message: error instanceof Error ? error.message : String(error),
      rejected: true,
    }),
  );
  await recordProgress("navigation-render-complete");

  mode = "unsafe-style";
  await recordProgress("unsafe-style-render-start");
  const unsafeStyle = await pool.render(
    renderRequest("3"),
    issueGrant(registry),
    new AbortController().signal,
  ).then(
    () => ({ rejected: false }),
    (error: unknown) => ({
      message: error instanceof Error ? error.message : String(error),
      rejected: true,
    }),
  );
  await recordProgress("unsafe-style-render-complete");

  mode = "crash";
  await recordProgress("crash-render-start");
  const crash = await pool.render(
    renderRequest("2"),
    issueGrant(registry),
    new AbortController().signal,
  ).then(
    () => ({ rejected: false }),
    (error: unknown) => ({
      message: error instanceof Error ? error.message : String(error),
      rejected: true,
    }),
  );
  await recordProgress("crash-render-complete");

  writeFileSync(
    resultPath,
    JSON.stringify({
      backgroundReadyAtCapture,
      crash,
      electron: process.versions.electron,
      executable: process.execPath,
      fontReadAtCapture,
      fontReads,
      fontReadyAtCapture,
      navigation,
      nonblank,
      probe,
      resourceReads,
      render: {
        hasAlpha: successful.has_alpha,
        height: successful.height,
        pngBytes: successful.png.byteLength,
        width: successful.width,
      },
      runtimeArch: process.arch,
      unsafeStyle,
      visualResourcesReadyAtCapture,
    }),
    "utf8",
  );
  clearTimeout(fixtureWatchdog);
  keeperWindow.destroy();
  app.quit();
}

void main().catch(async (error: unknown) => {
  clearTimeout(fixtureWatchdog);
  await recordProgress(
    `fatal:${error instanceof Error ? `${error.name}:${error.message}` : String(error)}`,
  );
  try {
    writeFileSync(
      resultPath,
      JSON.stringify({
        fatal:
          error instanceof Error
            ? `${error.name}: ${error.message}; progress: ${JSON.stringify(progressEvents)}`
            : `${String(error)}; progress: ${JSON.stringify(progressEvents)}`,
      }),
      "utf8",
    );
  } catch {
    // The parent reports missing fixture output if the result path is unavailable.
  }
  keeperWindow?.destroy();
  app.exit(1);
});
