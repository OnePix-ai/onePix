import { createHash } from "node:crypto";
import {
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  mediaLimits,
  type RenderRequest,
} from "@onepix/media";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  RenderGrantRegistry,
  type ActiveRenderGrant,
  type RenderGrantScope,
} from "../src/main/protocols/index.js";
import {
  createVerifiedRenderBootstrapFactory,
} from "../src/main/render-window/bootstrap.js";
import {
  renderHostReadyPrefix,
  renderHostScriptUrl,
  renderPreferences,
  renderWindowUrl,
  renderInIsolatedWindow,
  type RenderBrowserWindowLike,
  type RenderNativeImageLike,
  type RenderSessionLike,
} from "../src/main/render-window/create-render-window.js";
import { createFileRenderHost } from "../src/main/render-window/host-assets.js";
import {
  installRenderWindowSecurity,
  isAllowedRenderWindowUrl,
  renderWindowContentSecurityPolicy,
  type RenderSecuritySessionLike,
} from "../src/main/render-window/security.js";
import {
  RenderWindowPool,
  type RenderWindowExecutor,
} from "../src/main/render-window/pool.js";

const bundleDigest = "a".repeat(64);
const resourceDigest = "b".repeat(64);
const taskId = "task_01j00000000000000000000000";
const malformedOpaquePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAYAAADl5PURAAACI0lEQVR4Ae3BAQGAMAACME4aQ7x/HhtoELad97lfAAY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqB/bpgO7EMgjWQAAAABJRU5ErkJggg==",
  "base64",
);
const malformedTransparentPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAYAAADl5PURAAACIklEQVR4Ae3BAQHAMAACIG+ahXj/PIuwIALfPX8AFjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoBmBUAzCqARjVAIxqAEY1AKMagFENwKgGYFQDMKoBGNUAjGoARjUAoxqAUQ3AqAZgVAMwqgEY1QCMagBGNQCjGoBRDcCoB3vHArylttAcAAAAAElFTkSuQmCC",
  "base64",
);

function png(width: number, height: number, alpha: number): Buffer {
  const chunk = (type: string, payload: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), payload]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(payload.byteLength);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let row = 0; row < height; row += 1) {
    const start = row * (width * 4 + 1) + 1;
    for (let column = 0; column < width; column += 1) {
      rows.set([240, 40, 60, alpha], start + column * 4);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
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

const opaquePng = png(320, 180, 255);
const transparentPng = png(320, 180, 0);

function request(overrides: Partial<RenderRequest> = {}): RenderRequest {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    correlation_id: "correlation_01j00000000000000000000000",
    expected_canvas: { height: 180, width: 320 },
    max_png_bytes: mediaLimits.maxPngBytes,
    parameters: { enabled: true, title: "Hello" },
    purpose: "preview",
    request_id: "render_01j00000000000000000000000",
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timeout_ms: mediaLimits.renderTimeoutMs,
    ...overrides,
  } as RenderRequest;
}

function grantScope(
  overrides: Partial<RenderGrantScope> = {},
): RenderGrantScope {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    media: [],
    purpose: "preview",
    resources: [],
    taskId,
    ...overrides,
  };
}

function activeGrant(
  registry: RenderGrantRegistry,
  scope = grantScope(),
): ActiveRenderGrant {
  const token = registry.issue(scope, mediaLimits.renderTimeoutMs);
  const grant = registry.consume(token, scope);
  if (grant === undefined) {
    throw new Error("Test grant was not consumed");
  }
  return grant;
}

function descriptorManifest() {
  return {
    agentMetadata: {
      compatibleInputs: [],
      summary: "RenderWindow fixture",
      tags: ["fixture"],
      visualTraits: ["deterministic"],
    },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: bundleDigest,
    displayName: "RenderWindow fixture",
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: "d".repeat(64),
        size: 1,
      },
      {
        license: "Apache-2.0",
        mediaType: "font/woff2",
        path: "fonts/fixture.woff2",
        sha256: "e".repeat(64),
        size: 1,
      },
    ],
    fonts: [
      {
        family: "Fixture Sans",
        path: "fonts/fixture.woff2",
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
  };
}

function resourceRequest(
  field = "image",
  overrides: Partial<RenderRequest> = {},
): RenderRequest {
  return request({
    resource_grants: {
      [field]: resourceRefSchema.parse({
        digest: resourceDigest,
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      }),
    },
    ...overrides,
  });
}

function resourceScope(): RenderGrantScope {
  return grantScope({
    resources: [
      {
        digest: resourceDigest,
        mediaType: "image/png",
        size: 17,
        target: "fixture-image",
      },
    ],
  });
}

interface SessionTrace {
  beforeRequest:
    | ((details: { url: string }) => { cancel: boolean })
    | null;
  headersReceived:
    | ((details: {
        responseHeaders: Record<string, string[]>;
      }) => { responseHeaders: Record<string, string[]> })
    | null;
  permissionCheck: ((...args: unknown[]) => boolean) | null;
  permissionRequest:
    | ((
        webContents: unknown,
        permission: string,
        callback: (allowed: boolean) => void,
      ) => void)
    | null;
}

class FakeSession implements RenderSessionLike {
  readonly cleanup: string[];
  readonly handlers = new Map<string, (request: {
    headers?: Headers;
    method?: string;
    url: string;
  }) => Promise<Response>>();
  readonly trace: SessionTrace = {
    beforeRequest: null,
    headersReceived: null,
    permissionCheck: null,
    permissionRequest: null,
  };
  readonly downloadListeners = new Set<(event: {
    preventDefault(): void;
  }) => void>();
  closeFailures = 0;

  constructor(cleanup: string[]) {
    this.cleanup = cleanup;
  }

  readonly protocol = {
    handle: (
      scheme: string,
      handler: (request: {
        headers?: Headers;
        method?: string;
        url: string;
      }) => Promise<Response>,
    ): void => {
      this.handlers.set(scheme, handler);
    },
    unhandle: (scheme: string): void => {
      this.cleanup.push(`unhandle:${scheme}`);
      this.handlers.delete(scheme);
    },
  };

  readonly webRequest = {
    onBeforeRequest: (
      listener:
        | ((
            details: { url: string },
            callback: (result: { cancel: boolean }) => void,
          ) => void)
        | null,
    ): void => {
      this.trace.beforeRequest =
        listener === null
          ? null
          : (details) => {
              let result = { cancel: true };
              listener(details, (candidate) => {
                result = candidate;
              });
              return result;
            };
    },
    onHeadersReceived: (
      listener:
        | ((
            details: { responseHeaders?: Record<string, string[]> },
            callback: (result: {
              responseHeaders: Record<string, string[]>;
            }) => void,
          ) => void)
        | null,
    ): void => {
      this.trace.headersReceived =
        listener === null
          ? null
          : ({ responseHeaders }) => {
              let result = { responseHeaders: {} as Record<string, string[]> };
              listener({ responseHeaders }, (candidate) => {
                result = candidate;
              });
              return result;
            };
    },
  };

  setPermissionCheckHandler(
    handler: ((...args: unknown[]) => boolean) | null,
  ): void {
    this.trace.permissionCheck = handler;
  }

  setPermissionRequestHandler(
    handler:
      | ((
          webContents: unknown,
          permission: string,
          callback: (allowed: boolean) => void,
        ) => void)
      | null,
  ): void {
    this.trace.permissionRequest = handler;
  }

  on(
    event: "will-download",
    listener: (event: { preventDefault(): void }) => void,
  ): void {
    expect(event).toBe("will-download");
    this.downloadListeners.add(listener);
  }

  removeListener(
    event: "will-download",
    listener: (event: { preventDefault(): void }) => void,
  ): void {
    expect(event).toBe("will-download");
    this.cleanup.push("remove:will-download");
    this.downloadListeners.delete(listener);
  }

  async closeAllConnections(): Promise<void> {
    this.cleanup.push("close-connections");
    if (this.closeFailures > 0) {
      this.closeFailures -= 1;
      throw new Error("close failed");
    }
  }

}

class FakeImage implements RenderNativeImageLike {
  readonly resizeCalls: Array<{
    height: number;
    quality: "best";
    width: number;
  }> = [];

  constructor(
    readonly png: Buffer,
    readonly bitmap: Buffer,
    readonly width = 320,
    readonly height = 180,
  ) {}

  getSize(scaleFactor?: number): { height: number; width: number } {
    expect(scaleFactor).toBe(1);
    return { height: this.height, width: this.width };
  }

  isEmpty(): boolean {
    return this.png.byteLength === 0;
  }

  resize(options: {
    height: number;
    quality: "best";
    width: number;
  }): FakeImage {
    this.resizeCalls.push(options);
    return new FakeImage(
      this.png,
      bitmapFor(options.width, options.height),
      options.width,
      options.height,
    );
  }

  toBitmap(options?: { scaleFactor?: number }): Buffer {
    expect(options).toEqual({ scaleFactor: 1 });
    return this.bitmap;
  }

  toPNG(options?: { scaleFactor?: number }): Buffer {
    expect(options).toEqual({ scaleFactor: 1 });
    return this.png;
  }
}

type Listener = (...args: unknown[]) => void;

class FakeWindow implements RenderBrowserWindowLike {
  destroyed = false;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly webContentsListeners = new Map<string, Set<Listener>>();
  contentSize: [number, number] = [0, 0];
  readonly mainFrame = {};
  readonly cleanup: string[];
  readonly image: FakeImage;
  readonly captureImages: FakeImage[] = [];
  readonly captureCalls: Array<{
    options: { stayAwake: boolean; stayHidden: boolean };
    rect: { height: number; width: number; x: number; y: number };
  }> = [];
  emulation: unknown;
  openHandler: (() => { action: "deny" }) | undefined;
  readonly setupOrder: string[] = [];
  readiness: Record<string, unknown> | undefined;

  constructor(cleanup: string[], image: FakeImage) {
    this.cleanup = cleanup;
    this.image = image;
  }

  on(event: string, listener: Listener): void {
    const listeners = this.listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  removeListener(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  destroy(): void {
    this.cleanup.push("destroy-window");
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  setContentSize(width: number, height: number): void {
    this.contentSize = [width, height];
  }

  getContentSize(): [number, number] {
    return this.contentSize;
  }

  async loadURL(url: string): Promise<void> {
    this.setupOrder.push("load");
    expect(url).toBe(renderWindowUrl);
    queueMicrotask(() => {
      this.emitWebContents("console-message", {
        frame: this.mainFrame,
        level: "info",
        lineNumber: 1,
        message: `${renderHostReadyPrefix}${JSON.stringify(this.readiness ?? {
          height: 180,
          requestId: request().request_id,
          width: 320,
        })}`,
        sourceId: renderHostScriptUrl,
      });
    });
  }

  emitWebContents(event: string, ...args: unknown[]): void {
    for (const listener of this.webContentsListeners.get(event) ?? []) {
      Reflect.apply(listener, undefined, args);
    }
  }

  readonly webContents = {
    mainFrame: this.mainFrame,
    capturePage: async (
      rect: { height: number; width: number; x: number; y: number },
      options: { stayAwake: boolean; stayHidden: boolean },
    ): Promise<RenderNativeImageLike> => {
      this.captureCalls.push({ options, rect });
      return this.captureImages.shift() ?? this.image;
    },
    disableDeviceEmulation: (): void => {
      this.cleanup.push("disable-emulation");
    },
    enableDeviceEmulation: (parameters: unknown): void => {
      this.setupOrder.push("emulate");
      this.emulation = parameters;
    },
    on: (event: string, listener: Listener): void => {
      const listeners =
        this.webContentsListeners.get(event) ?? new Set<Listener>();
      listeners.add(listener);
      this.webContentsListeners.set(event, listeners);
    },
    removeListener: (event: string, listener: Listener): void => {
      this.webContentsListeners.get(event)?.delete(listener);
    },
    setWindowOpenHandler: (
      handler: () => { action: "deny" },
    ): void => {
      this.openHandler = handler;
    },
  };
}

function bitmapFor(width: number, height: number, alpha = 255): Buffer {
  const value = Buffer.alloc(width * height * 4, 0xff);
  value[3] = alpha;
  return value;
}

function bitmap(alpha = 255): Buffer {
  return bitmapFor(320, 180, alpha);
}

function windowHarness(options: {
  closeFailures?: number;
  image?: FakeImage;
} = {}) {
  const cleanup: string[] = [];
  const session = new FakeSession(cleanup);
  session.closeFailures = options.closeFailures ?? 0;
  const image =
    options.image ??
    new FakeImage(opaquePng, bitmap());
  const window = new FakeWindow(cleanup, image);
  const registry = new RenderGrantRegistry();
  const grant = activeGrant(registry);
  const partitions: Array<{
    options: { cache: false };
    partition: string;
  }> = [];
  const windowOptions: unknown[] = [];

  return {
    cleanup,
    grant,
    partitions,
    registry,
    session,
    window,
    windowOptions,
    dependencies: {
      createBootstrap: async () => ({
        read: async () => ({
          bytes: new TextEncoder().encode(
            JSON.stringify({
              canvas: { height: 180, width: 320 },
              entry: "index.html",
              parameters: { enabled: true, title: "Hello" },
              requestId: request().request_id,
              schemaVersion: 1,
            }),
          ),
          mediaType: "application/json",
        }),
      }),
      createBrowserWindow: (options: unknown) => {
        windowOptions.push(options);
        return window;
      },
      content: undefined,
      registry,
      renderHost: {
        async read(path: "host.css" | "host.js" | "index.html") {
          return {
            bytes: new TextEncoder().encode(path),
            mediaType: path.endsWith(".html")
              ? "text/html"
              : path.endsWith(".css")
                ? "text/css"
                : "text/javascript",
          };
        },
      },
      sessionFromPartition: (
        partition: string,
        candidate: { cache: false },
      ) => {
        partitions.push({ options: candidate, partition });
        return session;
      },
      templateLoader: {
        async load() {
          return {
            files: [],
            manifest: {
              digest: bundleDigest,
              id: "onepix.320x180.test-card",
              version: "1.0.0",
            },
          };
        },
      },
    },
  };
}

describe("verified RenderWindow bootstrap", () => {
  it("projects only explicitly requested declared string fields for measurement", async () => {
    const registry = new RenderGrantRegistry();
    const grant = activeGrant(registry);
    const bootstrap = createVerifiedRenderBootstrapFactory({
      loader: { async load() { return { manifest: descriptorManifest() }; } },
      registry,
    });
    const prepared = await bootstrap(request({ measure_text: ["title"] }), grant);
    const descriptor = JSON.parse(new TextDecoder().decode((await prepared.read()).bytes));
    expect(descriptor.measureText).toEqual(["title"]);
    await expect(bootstrap(request({ measure_text: ["enabled"] }), grant)).rejects.toThrow();
  });
  it("projects each request resource through its exact active protocol scope", async () => {
    const registry = new RenderGrantRegistry();
    const scope = resourceScope();
    const grant = activeGrant(registry, scope);
    const createBootstrap = createVerifiedRenderBootstrapFactory({
      loader: {
        async load() {
          return { manifest: descriptorManifest() };
        },
      },
      registry,
    });

    const bootstrap = await createBootstrap(resourceRequest(), grant);
    const content = await bootstrap.read();
    const descriptor = JSON.parse(
      new TextDecoder().decode(content.bytes),
    ) as Record<string, unknown>;

    expect(content.mediaType).toBe("application/json");
    expect(descriptor).toMatchObject({
      allowVisualFallback: true,
      canvas: { height: 180, width: 320 },
      entry: "index.html",
      fonts: [
        {
          family: "Fixture Sans",
          path: "fonts/fixture.woff2",
          style: "normal",
          weight: 400,
        },
      ],
      parameters: { enabled: true, title: "Hello" },
      requestId: request().request_id,
      resourceGrants: {
        image: { digest: resourceDigest, protocol: "resource" },
      },
      schemaVersion: 1,
    });
  });

  it("rejects task, purpose, bundle-content, and scalar/resource overlap mismatches", async () => {
    const cases: RenderRequest[] = [
      resourceRequest("image", { purpose: "frame" }),
      resourceRequest("image", {
        resource_grants: {
          image: resourceRefSchema.parse({
            digest: resourceDigest,
            id: "res_01j00000000000000000000000",
            schema_version: 1,
            task_id: "task_01j11111111111111111111111",
          }),
        },
        task_id: "task_01j11111111111111111111111",
      }),
      request(),
      resourceRequest("title"),
    ];

    for (const candidate of cases) {
      const registry = new RenderGrantRegistry();
      const grant = activeGrant(registry, resourceScope());
      const createBootstrap = createVerifiedRenderBootstrapFactory({
        loader: {
          async load() {
            return { manifest: descriptorManifest() };
          },
        },
        registry,
      });

      await expect(createBootstrap(candidate, grant)).rejects.toThrow(
        /grant|field/iu,
      );
    }
  });
});

describe("file RenderHost adapter", () => {
  it("returns exact media types and independent asset bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-render-host-"));
    try {
      await writeFile(join(root, "index.html"), "<main>host</main>", "utf8");
      const host = createFileRenderHost(root);

      const first = await host.read("index.html");
      first.bytes[0] = 0;
      const second = await host.read("index.html");

      expect(first.mediaType).toBe("text/html");
      expect(new TextDecoder().decode(second.bytes)).toBe("<main>host</main>");
      expect(second.bytes).not.toBe(first.bytes);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects symbolic-link host assets", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "onepix-render-host-"));
    try {
      await writeFile(join(root, "actual.js"), "export {};", "utf8");
      await symlink(join(root, "actual.js"), join(root, "host.js"));

      await expect(
        createFileRenderHost(root).read("host.js"),
      ).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe("RenderWindow security policy ownership", () => {
  it("retains a failed install rollback and clears it before a later install", () => {
    let installFailures = 1;
    let rollbackFailures = 1;
    let permissionCheckClears = 0;
    const session: RenderSecuritySessionLike = {
      on() {},
      removeListener() {},
      setPermissionCheckHandler(handler) {
        if (handler === null) {
          permissionCheckClears += 1;
          if (rollbackFailures > 0) {
            rollbackFailures -= 1;
            throw new Error("rollback failed");
          }
        }
      },
      setPermissionRequestHandler(handler) {
        if (handler !== null && installFailures > 0) {
          installFailures -= 1;
          throw new Error("install failed");
        }
      },
      webRequest: {
        onBeforeRequest() {},
        onHeadersReceived() {},
      },
    };

    expect(() => installRenderWindowSecurity(session)).toThrow(
      "Render security installation failed",
    );
    expect(permissionCheckClears).toBe(1);

    const registration = installRenderWindowSecurity(session);
    expect(permissionCheckClears).toBe(2);
    registration.dispose();
    expect(permissionCheckClears).toBe(3);
  });
});

describe("isolated RenderWindow adapter", () => {
  it("carries original bound subpixel text measurements through capture and rejects substituted text", async () => {
    const measurement = {
      field: "title", content: "Hello",
      bounds: [{ x: 20.25, y: 30.5, width: 65.5, height: 25.25 }],
      box: { x: 20, y: 25, width: 280, height: 40 },
      font: { family: "Fixture Sans", size_px: 24, weight: "400", ready: true },
      visible: true, overflow: false,
    };
    for (const content of ["Hello", "substituted"]) {
      const state = windowHarness();
      state.window.readiness = {
        height: 180, width: 320, requestId: request().request_id,
        textMeasurements: [{ ...measurement, content }],
      };
      const capture = renderInIsolatedWindow(state.dependencies,
        request({ measure_text: ["title"] }), state.grant, new AbortController().signal);
      if (content === "Hello") {
        expect((await capture).textMeasurements).toEqual([measurement]);
      } else {
        await expect(capture).rejects.toThrow(/measurement|binding/u);
        expect(state.window.captureCalls).toHaveLength(0);
      }
    }
  });
  it("uses exact hidden content geometry, frozen preferences, DPR1 emulation, and capture options", async () => {
    const harness = windowHarness();
    harness.window.captureImages.push(
      new FakeImage(transparentPng, bitmap(0)),
    );

    const captured = await renderInIsolatedWindow(
      harness.dependencies,
      request(),
      harness.grant,
      new AbortController().signal,
    );

    expect(Object.isFrozen(renderPreferences)).toBe(true);
    expect(renderPreferences).toEqual({
      backgroundThrottling: false,
      contextIsolation: true,
      javascript: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      zoomFactor: 1,
    });
    expect(harness.windowOptions).toEqual([
      {
        backgroundColor: "#00000000",
        frame: false,
        height: 180,
        show: false,
        transparent: true,
        useContentSize: true,
        webPreferences: {
          ...renderPreferences,
          session: harness.session,
        },
        width: 320,
      },
    ]);
    expect(
      (harness.windowOptions[0] as {
        webPreferences: Record<string, unknown>;
      }).webPreferences,
    ).not.toHaveProperty("preload");
    expect(harness.window.contentSize).toEqual([320, 180]);
    expect(harness.window.emulation).toEqual({
      deviceScaleFactor: 1,
      scale: 1,
      screenPosition: "mobile",
      screenSize: { height: 180, width: 320 },
      viewPosition: { x: 0, y: 0 },
      viewSize: { height: 180, width: 320 },
    });
    expect(harness.window.setupOrder).toEqual(["load", "emulate"]);
    expect(harness.window.captureCalls).toEqual([
      {
        options: { stayAwake: true, stayHidden: true },
        rect: { height: 180, width: 320, x: 0, y: 0 },
      },
      {
        options: { stayAwake: true, stayHidden: true },
        rect: { height: 180, width: 320, x: 0, y: 0 },
      },
    ]);
    expect(captured).toMatchObject({
      hasAlpha: false,
      height: 180,
      width: 320,
    });
    expect(new Uint8Array(captured.png)).toEqual(
      new Uint8Array(opaquePng),
    );
  });

  it("creates a unique non-persistent cacheless Session and installs scoped handlers only there", async () => {
    const first = windowHarness();
    const second = windowHarness();

    await renderInIsolatedWindow(
      first.dependencies,
      request(),
      first.grant,
      new AbortController().signal,
    );
    await renderInIsolatedWindow(
      second.dependencies,
      request(),
      second.grant,
      new AbortController().signal,
    );

    expect(first.partitions[0]?.options).toEqual({ cache: false });
    expect(second.partitions[0]?.options).toEqual({ cache: false });
    expect(first.partitions[0]?.partition).not.toMatch(/^persist:/u);
    expect(second.partitions[0]?.partition).not.toMatch(/^persist:/u);
    expect(first.partitions[0]?.partition).not.toBe(
      second.partitions[0]?.partition,
    );
    expect(first.session.handlers).toEqual(new Map());
    expect(second.session.handlers).toEqual(new Map());
  });

  it("allows only exact same-origin grant gateway routes and denies permissions, downloads, redirects, popups, and navigation", async () => {
    const harness = windowHarness();
    await renderInIsolatedWindow(
      harness.dependencies,
      request(),
      harness.grant,
      new AbortController().signal,
    );

    for (const url of [
      "onepix-render://host/index.html",
      "onepix-render://host/host.js",
      "onepix-render://host/host.css",
      "onepix-render://host/render/manifest.json",
      "onepix-render://host/render/bundle/index.html",
      `onepix-render://host/render/resource/${"b".repeat(64)}`,
      `onepix-render://host/render/media/${"c".repeat(64)}`,
    ]) {
      expect(isAllowedRenderWindowUrl(url), url).toBe(true);
    }
    for (const url of [
      "https://127.0.0.1:43210/hit",
      "http://127.0.0.1:43210/hit",
      "ws://127.0.0.1:43210/hit",
      "wss://127.0.0.1:43210/hit",
      "file:///tmp/secret",
      "blob:onepix-render://host/id",
      "data:text/html,active",
      "onepix-template://bundle/index.html",
      "onepix-render://host/render/../host.js",
      "onepix-render://host/render/bundle/%2e%2e/host.js",
      "onepix-render://other/render/manifest.json",
    ]) {
      expect(isAllowedRenderWindowUrl(url), url).toBe(false);
    }
    expect(harness.window.openHandler?.()).toEqual({ action: "deny" });
    expect(harness.cleanup).toContain("remove:will-download");
    expect(renderWindowContentSecurityPolicy).toContain(
      "script-src onepix-render://host/host.js",
    );
    expect(renderWindowContentSecurityPolicy).not.toContain(
      "script-src 'self'",
    );
  });

  it("injects the restrictive CSP and derives alpha from final PNG pixels", async () => {
    const harness = windowHarness({
      image: new FakeImage(
        transparentPng,
        bitmap(),
      ),
    });
    type HeaderPolicy = (details: {
      responseHeaders: Record<string, string[]>;
    }) => { responseHeaders: Record<string, string[]> };
    let activeHeaders: HeaderPolicy | null = null;
    harness.window.loadURL = async () => {
      activeHeaders = harness.session.trace.headersReceived;
      queueMicrotask(() => {
        harness.window.emitWebContents("console-message", {
          frame: harness.window.mainFrame,
          level: "info",
          lineNumber: 1,
          message: `${renderHostReadyPrefix}${JSON.stringify({
            height: 180,
            requestId: request().request_id,
            width: 320,
          })}`,
          sourceId: renderHostScriptUrl,
        });
      });
    };

    const captured = await renderInIsolatedWindow(
      harness.dependencies,
      request(),
      harness.grant,
      new AbortController().signal,
    );

    const applyHeaders = activeHeaders as unknown as HeaderPolicy;
    expect(
      applyHeaders({
        responseHeaders: {
          "Content-Security-Policy": ["default-src https:"],
          "X-Fixture": ["kept"],
        },
      }),
    ).toEqual({
      responseHeaders: {
        "Content-Security-Policy": [renderWindowContentSecurityPolicy],
        "X-Fixture": ["kept"],
      },
    });
    expect(captured.hasAlpha).toBe(true);
    expect(harness.session.trace.beforeRequest).toBeNull();
    expect(harness.session.trace.headersReceived).toBeNull();
    expect(harness.session.trace.permissionCheck).toBeNull();
    expect(harness.session.trace.permissionRequest).toBeNull();

    const opaque = windowHarness({
      image: new FakeImage(opaquePng, bitmap(0)),
    });
    await expect(
      renderInIsolatedWindow(
        opaque.dependencies,
        request(),
        opaque.grant,
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ hasAlpha: false });
  });

  it("copies only exact nonempty PNG views and rejects wrong dimensions and budgets", async () => {
    const backing = Buffer.concat([
      Buffer.from([1, 2]),
      opaquePng,
      Buffer.from([7]),
    ]);
    const view = backing.subarray(2, 2 + opaquePng.byteLength);
    const harness = windowHarness({
      image: new FakeImage(view, bitmap()),
    });

    const captured = await renderInIsolatedWindow(
      harness.dependencies,
      request({ max_png_bytes: opaquePng.byteLength }),
      harness.grant,
      new AbortController().signal,
    );
    backing.fill(0);
    expect(new Uint8Array(captured.png)).toEqual(
      new Uint8Array(opaquePng),
    );
    expect(captured.png.byteLength).toBe(opaquePng.byteLength);

    const retinaImage = new FakeImage(
      opaquePng,
      bitmapFor(640, 360),
      640,
      360,
    );
    const retina = windowHarness({ image: retinaImage });
    await expect(
      renderInIsolatedWindow(
        retina.dependencies,
        request(),
        retina.grant,
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ height: 180, width: 320 });
    expect(retinaImage.resizeCalls).toEqual([
      { height: 180, quality: "best", width: 320 },
    ]);

    const wrongSize = windowHarness({
      image: new FakeImage(Buffer.from([1]), bitmap(), 319, 180),
    });
    await expect(
      renderInIsolatedWindow(
        wrongSize.dependencies,
        request(),
        wrongSize.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/dimensions/iu);

    const empty = windowHarness({
      image: new FakeImage(Buffer.alloc(0), bitmap()),
    });
    await expect(
      renderInIsolatedWindow(
        empty.dependencies,
        request(),
        empty.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/empty/iu);

    for (const malformedPng of [
      malformedOpaquePng,
      malformedTransparentPng,
    ]) {
      const malformed = windowHarness({
        image: new FakeImage(malformedPng, bitmap()),
      });
      await expect(
        renderInIsolatedWindow(
          malformed.dependencies,
          request(),
          malformed.grant,
          new AbortController().signal,
        ),
      ).rejects.toThrow(/invalid PNG/iu);
    }

    const oversized = windowHarness({
      image: new FakeImage(opaquePng, bitmap()),
    });
    await expect(
      renderInIsolatedWindow(
        oversized.dependencies,
        request({ max_png_bytes: opaquePng.byteLength - 1 }),
        oversized.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/budget/iu);
  });

  it("revokes first, closes connections, destroys before unhandling, and retries failed cleanup before returning", async () => {
    const harness = windowHarness({ closeFailures: 1 });

    await renderInIsolatedWindow(
      harness.dependencies,
      request(),
      harness.grant,
      new AbortController().signal,
    );

    expect(
      harness.registry.bundleFor(harness.grant),
    ).toBeUndefined();
    expect(harness.cleanup.filter((entry) => entry === "close-connections")).toHaveLength(2);
    expect(harness.cleanup.indexOf("destroy-window")).toBeLessThan(
      harness.cleanup.indexOf("unhandle:onepix-media"),
    );
    expect(harness.cleanup).not.toContain("clear-data");
    expect(harness.session.handlers).toEqual(new Map());
  });

  it("bounds foreground cleanup retries and transfers remaining ownership", async () => {
    const harness = windowHarness({ closeFailures: 4 });

    await expect(
      renderInIsolatedWindow(
        harness.dependencies,
        request(),
        harness.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/cleanup pending/iu);
    expect(
      harness.cleanup.filter((entry) => entry === "close-connections").length,
    ).toBeGreaterThanOrEqual(3);
    await vi.waitFor(() => {
      expect(
        harness.cleanup.filter(
          (entry) => entry === "close-connections",
        ).length,
      ).toBe(5);
    });
    expect(harness.session.handlers).toEqual(new Map());
  });

  it("revalidates the complete grant immediately before capture", async () => {
    const harness = windowHarness();
    const getContentSize = harness.window.getContentSize.bind(harness.window);
    harness.window.getContentSize = () => {
      harness.registry.revoke(harness.grant);
      return getContentSize();
    };

    await expect(
      renderInIsolatedWindow(
        harness.dependencies,
        request(),
        harness.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/grant/iu);
    expect(harness.window.captureCalls).toEqual([]);
  });

  it("revalidates the grant between the warm-up and final captures", async () => {
    const harness = windowHarness();
    const capturePage = harness.window.webContents.capturePage;
    harness.window.webContents.capturePage = async (rect, options) => {
      const image = await capturePage(rect, options);
      harness.registry.revoke(harness.grant);
      return image;
    };

    await expect(
      renderInIsolatedWindow(
        harness.dependencies,
        request(),
        harness.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/grant/iu);
    expect(harness.window.captureCalls).toHaveLength(1);
  });

  it("observes cancellation that wins between the initial check and listener registration", async () => {
    const harness = windowHarness();
    const controller = new AbortController();
    const addEventListener = controller.signal.addEventListener.bind(
      controller.signal,
    );
    Object.defineProperty(controller.signal, "addEventListener", {
      configurable: true,
      value: (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: AddEventListenerOptions | boolean,
      ) => {
        controller.abort(new DOMException("raced", "AbortError"));
        addEventListener(type, listener, options);
      },
    });

    await expect(
      renderInIsolatedWindow(
        harness.dependencies,
        request(),
        harness.grant,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(harness.window.captureCalls).toEqual([]);
    expect(harness.registry.bundleFor(harness.grant)).toBeUndefined();
  });

  it("skips device-emulation cleanup after the renderer process is gone", async () => {
    const harness = windowHarness();
    harness.window.webContents.capturePage = async () => {
      queueMicrotask(() => {
        harness.window.emitWebContents("render-process-gone");
      });
      return new Promise<RenderNativeImageLike>(() => undefined);
    };

    await expect(
      renderInIsolatedWindow(
        harness.dependencies,
        request(),
        harness.grant,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/crashed/iu);

    expect(harness.cleanup).not.toContain("disable-emulation");
    expect(harness.cleanup).toContain("destroy-window");
    expect(harness.session.handlers).toEqual(new Map());
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

function executorResult(input: RenderRequest, value = 1) {
  const png = Uint8Array.of(137, 80, 78, value).buffer;
  return {
    hasAlpha: value < 255,
    height: input.expected_canvas.height,
    png,
    width: input.expected_canvas.width,
  };
}

describe("RenderWindowPool", () => {
  it("re-parses and snapshots requests, caps active renders at the media-resources limit, and returns exact independent ArrayBuffers", async () => {
    const calls: Array<{
      gate: ReturnType<typeof deferred<ReturnType<typeof executorResult>>>;
      input: RenderRequest;
    }> = [];
    let active = 0;
    let maximumActive = 0;
    const executor: RenderWindowExecutor = {
      execute(input) {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        const gate = deferred<ReturnType<typeof executorResult>>();
        calls.push({ gate, input });
        return gate.promise.finally(() => {
          active -= 1;
        });
      },
      revoke() {},
    };
    const pool = new RenderWindowPool(executor);
    const registry = new RenderGrantRegistry();
    const source = request();
    const grants = Array.from(
      { length: mediaLimits.maxRenderConcurrency + 1 },
      () => activeGrant(registry),
    );

    const pending = grants.map((grant) =>
      pool.render(source, grant, new AbortController().signal),
    );
    source.parameters.title = "mutated";
    await vi.waitFor(() => {
      expect(calls).toHaveLength(mediaLimits.maxRenderConcurrency);
    });
    expect(maximumActive).toBe(mediaLimits.maxRenderConcurrency);
    expect(calls[0]?.input.parameters).toEqual({
      enabled: true,
      title: "Hello",
    });

    const firstBytes = executorResult(calls[0]!.input, 10);
    calls[0]!.gate.resolve(firstBytes);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(mediaLimits.maxRenderConcurrency + 1);
    });
    for (let index = 1; index < calls.length; index += 1) {
      calls[index]!.gate.resolve(executorResult(calls[index]!.input, index + 10));
    }
    const results = await Promise.all(pending);

    expect(results[0]).toMatchObject({
      correlation_id: source.correlation_id,
      diagnostics: [],
      has_alpha: true,
      height: 180,
      png_sha256: createHash("sha256")
        .update(new Uint8Array([137, 80, 78, 10]))
        .digest("hex"),
      schema_version: 1,
      task_id: taskId,
      width: 320,
    });
    expect(results[0]!.png).not.toBe(firstBytes.png);
    new Uint8Array(firstBytes.png).fill(0);
    expect(new Uint8Array(results[0]!.png)).toEqual(
      new Uint8Array([137, 80, 78, 10]),
    );
  });

  it("starts the timeout at render() so queued work can expire without acquiring a slot", async () => {
    vi.useFakeTimers();
    try {
      const gates = Array.from(
        { length: mediaLimits.maxRenderConcurrency },
        () => deferred<ReturnType<typeof executorResult>>(),
      );
      let starts = 0;
      const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
      const executor: RenderWindowExecutor = {
        execute(input) {
          const gate = gates[starts];
          starts += 1;
          return gate?.promise ?? Promise.resolve(executorResult(input));
        },
        revoke,
      };
      const pool = new RenderWindowPool(executor);
      const registry = new RenderGrantRegistry();
      const active = gates.map(() =>
        pool.render(request(), activeGrant(registry), new AbortController().signal),
      );
      const queuedGrant = activeGrant(registry);
      const queued = pool.render(
        request({ timeout_ms: 10 }),
        queuedGrant,
        new AbortController().signal,
      );
      const queuedTimeout = expect(queued).rejects.toMatchObject({
        name: "TimeoutError",
      });

      await vi.advanceTimersByTimeAsync(11);
      await queuedTimeout;
      expect(starts).toBe(mediaLimits.maxRenderConcurrency);
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(queuedGrant);

      gates.forEach((gate) => gate.resolve(executorResult(request())));
      await Promise.all(active);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels queued and active work with one terminal winner while the permit covers executor cleanup", async () => {
    const permitsFilled = deferred<void>();
    const cleanups = Array.from(
      { length: mediaLimits.maxRenderConcurrency + 1 },
      () => deferred<void>(),
    );
    const activeSignals: AbortSignal[] = [];
    let starts = 0;
    const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
    const executor: RenderWindowExecutor = {
      async execute(_input, _grant, signal) {
        const index = starts;
        starts += 1;
        activeSignals.push(signal);
        if (starts === mediaLimits.maxRenderConcurrency) {
          permitsFilled.resolve();
        }
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(signal.reason),
            { once: true },
          );
        }).catch(() => undefined);
        await cleanups[index]!.promise;
        throw signal.reason;
      },
      revoke,
    };
    const pool = new RenderWindowPool(executor);
    const registry = new RenderGrantRegistry();
    const activeAborts = Array.from(
      { length: mediaLimits.maxRenderConcurrency },
      () => new AbortController(),
    );
    const active = activeAborts.map((controller) =>
      pool.render(
        request(),
        activeGrant(registry),
        controller.signal,
      ),
    );
    await permitsFilled.promise;
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);

    const queuedAbort = new AbortController();
    const queuedGrant = activeGrant(registry);
    const queued = pool.render(
      request(),
      queuedGrant,
      queuedAbort.signal,
    );
    queuedAbort.abort(new DOMException("queued cancelled", "AbortError"));
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(queuedGrant);

    activeAborts[0]!.abort(
      new DOMException("active cancelled", "AbortError"),
    );
    await expect(active[0]).rejects.toMatchObject({ name: "AbortError" });
    expect(activeSignals[0]?.aborted).toBe(true);

    const nextAbort = new AbortController();
    const next = pool.render(
      request(),
      activeGrant(registry),
      nextAbort.signal,
    );
    await Promise.resolve();
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);

    cleanups[0]!.resolve();
    await vi.waitFor(() =>
      expect(starts).toBe(mediaLimits.maxRenderConcurrency + 1),
    );

    activeAborts[1]!.abort(
      new DOMException("second active cancelled", "AbortError"),
    );
    nextAbort.abort(new DOMException("next cancelled", "AbortError"));
    await expect(active[1]).rejects.toMatchObject({ name: "AbortError" });
    await expect(next).rejects.toMatchObject({ name: "AbortError" });
    cleanups[1]!.resolve();
    cleanups[2]!.resolve();
  });

  it("rejects invalid public input before queueing", async () => {
    const execute = vi.fn<RenderWindowExecutor["execute"]>();
    const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
    const registry = new RenderGrantRegistry();
    const pool = new RenderWindowPool({ execute, revoke });
    const invalidGrant = activeGrant(registry);

    await expect(
      pool.render(
        { ...request(), timeout_ms: mediaLimits.maxRenderTimeoutMs + 1 },
        invalidGrant,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(revoke).toHaveBeenCalledWith(invalidGrant);

    const aborted = new AbortController();
    aborted.abort(new DOMException("already cancelled", "AbortError"));
    const abortedGrant = activeGrant(registry);
    await expect(
      pool.render(request(), abortedGrant, aborted.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(revoke).toHaveBeenCalledWith(abortedGrant);

    const invalidSignalGrant = activeGrant(registry);
    await expect(
      pool.render(
        request(),
        invalidSignalGrant,
        undefined as unknown as AbortSignal,
      ),
    ).rejects.toThrow(/AbortSignal/iu);
    expect(revoke).toHaveBeenCalledWith(invalidSignalGrant);
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(execute).not.toHaveBeenCalled();
  });

  it("requires an executor-owned revoke operation", () => {
    expect(
      () =>
        new RenderWindowPool({
          execute: vi.fn(),
        } as unknown as RenderWindowExecutor),
    ).toThrow("Invalid RenderWindow executor");
  });
});
