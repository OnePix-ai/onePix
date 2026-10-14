import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { mediaLimits, parseRenderTextMeasurements, type RenderRequest, type RenderTextMeasurement } from "@onepix/media";
import { inspectPng } from "@onepix/media/node";

import {
  registerScopedProtocolHandlers,
  type ActiveRenderGrant,
  type RenderBootstrapPort,
  type RenderGrantRegistry,
  type RenderHostPort,
  type VerifiedContentPort,
  type VerifiedTemplateBundleLoader,
} from "../protocols/index.js";
import type { ProtocolAdapter } from "../protocols.js";
import {
  assertRenderGrantMatchesRequest,
  type RenderBootstrapFactory,
} from "./bootstrap.js";
import {
  installRenderWindowSecurity,
  type RenderSecuritySessionLike,
} from "./security.js";

export const renderHostReadyPrefix = "ONEPIX_RENDER_READY:";
export const renderHostErrorPrefix = "ONEPIX_RENDER_ERROR:";
export const renderHostScriptUrl = "onepix-render://host/host.js";
export const renderWindowUrl = "onepix-render://host/index.html";

export const renderPreferences = Object.freeze({
  // This hidden worker must keep processing layout frames until its bounded capture finishes.
  backgroundThrottling: false,
  contextIsolation: true,
  javascript: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
  webSecurity: true,
  zoomFactor: 1,
});

type EventListener = (...args: unknown[]) => void;

interface EventSourceLike {
  on(event: string, listener: EventListener): void;
  removeListener(event: string, listener: EventListener): void;
}

export interface RenderNativeImageLike {
  getSize(scaleFactor?: number): { readonly height: number; readonly width: number };
  isEmpty(): boolean;
  resize(options: {
    readonly height: number;
    readonly quality: "best";
    readonly width: number;
  }): RenderNativeImageLike;
  toPNG(options?: { readonly scaleFactor?: number }): Uint8Array;
}

export interface RenderWebContentsLike extends EventSourceLike {
  readonly mainFrame: object;
  capturePage(
    rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number },
    options: { readonly stayAwake: boolean; readonly stayHidden: boolean },
  ): Promise<RenderNativeImageLike>;
  disableDeviceEmulation(): void;
  enableDeviceEmulation(parameters: {
    readonly deviceScaleFactor: number;
    readonly scale: number;
    readonly screenPosition: "mobile";
    readonly screenSize: { readonly height: number; readonly width: number };
    readonly viewPosition: { readonly x: number; readonly y: number };
    readonly viewSize: { readonly height: number; readonly width: number };
  }): void;
  setWindowOpenHandler(handler: () => { readonly action: "deny" }): void;
}

export interface RenderBrowserWindowLike extends EventSourceLike {
  readonly webContents: RenderWebContentsLike;
  destroy(): void;
  getContentSize(): [number, number];
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  setContentSize(width: number, height: number): void;
}

export interface RenderSessionLike extends RenderSecuritySessionLike {
  readonly protocol: ProtocolAdapter;
  closeAllConnections(): Promise<void>;
}

export interface RenderBrowserWindowOptions {
  readonly backgroundColor: "#00000000";
  readonly frame: false;
  readonly height: number;
  readonly show: false;
  readonly transparent: true;
  readonly useContentSize: true;
  readonly webPreferences: typeof renderPreferences & {
    readonly session: RenderSessionLike;
  };
  readonly width: number;
}

export interface RenderWindowDependencies {
  readonly content?: VerifiedContentPort | undefined;
  readonly createBootstrap: RenderBootstrapFactory;
  readonly createBrowserWindow: (
    options: RenderBrowserWindowOptions,
  ) => RenderBrowserWindowLike;
  readonly registry: RenderGrantRegistry;
  readonly renderHost: RenderHostPort;
  readonly sessionFromPartition: (
    partition: string,
    options: { readonly cache: false },
  ) => RenderSessionLike;
  readonly templateLoader?: VerifiedTemplateBundleLoader | undefined;
}

export interface RenderCapture {
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly png: ArrayBuffer;
  readonly width: number;
  readonly textMeasurements?: RenderTextMeasurement[];
}

export interface RenderWindowExecutor {
  execute(
    request: RenderRequest,
    grant: ActiveRenderGrant,
    signal: AbortSignal,
  ): Promise<RenderCapture>;
  revoke(grant: ActiveRenderGrant): void;
}

interface CleanupAction {
  readonly run: () => Promise<void>;
}

class RenderWindowCleanup {
  readonly #actions: CleanupAction[];
  #running: Promise<void> | undefined;

  constructor(actions: CleanupAction[]) {
    this.#actions = actions;
  }

  get complete(): boolean {
    return this.#actions.length === 0;
  }

  run(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    this.#running = this.#run().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #run(): Promise<void> {
    while (this.#actions.length > 0) {
      const action = this.#actions[0]!;
      try {
        await action.run();
        this.#actions.shift();
      } catch {
        throw new Error("Render window cleanup failed");
      }
    }
  }
}

const pendingCleanup = new Set<RenderWindowCleanup>();
const drainingCleanup = new WeakSet<RenderWindowCleanup>();
const foregroundCleanupAttempts = 3;

export function createRenderWindowExecutor(
  dependencies: RenderWindowDependencies,
): RenderWindowExecutor {
  return Object.freeze({
    execute: (
      request: RenderRequest,
      grant: ActiveRenderGrant,
      signal: AbortSignal,
    ) =>
      renderInIsolatedWindow(dependencies, request, grant, signal),
    revoke: (grant: ActiveRenderGrant) => dependencies.registry.revoke(grant),
  });
}

export async function renderInIsolatedWindow(
  dependencies: RenderWindowDependencies,
  request: RenderRequest,
  grant: ActiveRenderGrant,
  signal: AbortSignal,
): Promise<RenderCapture> {
  if (signal.aborted) {
    dependencies.registry.revoke(grant);
    throw abortReason(signal);
  }

  let bootstrap: RenderBootstrapPort | undefined;
  let session: RenderSessionLike | undefined;
  let security:
    | ReturnType<typeof installRenderWindowSecurity>
    | undefined;
  let registration:
    | ReturnType<typeof registerScopedProtocolHandlers>
    | undefined;
  let window: RenderBrowserWindowLike | undefined;
  let emulationEnabled = false;
  let rendererUnavailable = false;
  let cleaning = false;
  const listeners: Array<{
    readonly event: string;
    readonly listener: EventListener;
    readonly source: EventSourceLike;
  }> = [];

  const fatal = deferred<never>();
  const ready = deferred<RenderTextMeasurement[] | undefined>();
  let fatalWon = false;
  const fail = (error: unknown): void => {
    if (cleaning || fatalWon) {
      return;
    }
    fatalWon = true;
    fatal.reject(asError(error));
  };
  const onAbort = (): void => fail(abortReason(signal));
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) {
    signal.removeEventListener("abort", onAbort);
    dependencies.registry.revoke(grant);
    throw abortReason(signal);
  }

  try {
    bootstrap = await raceFatal(
      dependencies.createBootstrap(request, grant),
      fatal.promise,
    );
    session = dependencies.sessionFromPartition(
      `onepix-render-${randomUUID()}`,
      { cache: false },
    );
    security = installRenderWindowSecurity(session);
    registration = registerScopedProtocolHandlers(session.protocol, {
      grant,
      registry: dependencies.registry,
      renderBootstrap: bootstrap,
      renderHost: dependencies.renderHost,
      ...(dependencies.content === undefined
        ? {}
        : { content: dependencies.content }),
      ...(dependencies.templateLoader === undefined
        ? {}
        : { templateLoader: dependencies.templateLoader }),
    });
    window = dependencies.createBrowserWindow({
      backgroundColor: "#00000000",
      frame: false,
      height: request.expected_canvas.height,
      show: false,
      transparent: true,
      useContentSize: true,
      webPreferences: {
        ...renderPreferences,
        session,
      },
      width: request.expected_canvas.width,
    });

    const listen = (
      source: EventSourceLike,
      event: string,
      listener: EventListener,
    ): void => {
      source.on(event, listener);
      listeners.push({ event, listener, source });
    };
    listen(window, "closed", () => {
      rendererUnavailable = true;
      fail(new Error("Render window closed before capture"));
    });
    listen(window.webContents, "unresponsive", () => {
      rendererUnavailable = true;
      fail(new Error("Render window became unresponsive"));
    });
    listen(window.webContents, "render-process-gone", () => {
      rendererUnavailable = true;
      fail(new Error("Render process crashed"));
    });
    const denyNavigation: EventListener = (candidate) => {
      preventDefault(candidate);
      fail(new Error("Render navigation was blocked"));
    };
    listen(window.webContents, "will-navigate", denyNavigation);
    listen(window.webContents, "will-redirect", denyNavigation);
    listen(window.webContents, "did-navigate-in-page", () =>
      fail(new Error("In-page render navigation was blocked")),
    );
    listen(window.webContents, "will-attach-webview", (candidate) => {
      preventDefault(candidate);
      fail(new Error("Render webview attachment was blocked"));
    });
    listen(window.webContents, "console-message", (details) => {
      handleConsoleMessage(
        details,
        window!.webContents.mainFrame,
        request,
        ready.resolve,
        fail,
      );
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.setContentSize(
      request.expected_canvas.width,
      request.expected_canvas.height,
    );
    await raceFatal(window.loadURL(renderWindowUrl), fatal.promise);
    window.webContents.enableDeviceEmulation({
      deviceScaleFactor: 1,
      scale: 1,
      screenPosition: "mobile",
      screenSize: {
        height: request.expected_canvas.height,
        width: request.expected_canvas.width,
      },
      viewPosition: { x: 0, y: 0 },
      viewSize: {
        height: request.expected_canvas.height,
        width: request.expected_canvas.width,
      },
    });
    emulationEnabled = true;

    const textMeasurements = await raceFatal(ready.promise, fatal.promise);
    if (
      window.isDestroyed() ||
      !sameContentSize(
        window.getContentSize(),
        request.expected_canvas.width,
        request.expected_canvas.height,
      )
    ) {
      throw new Error("Render window content dimensions changed");
    }
    assertRenderGrantMatchesRequest(
      dependencies.registry,
      grant,
      request,
    );
    const captureRect = {
      height: request.expected_canvas.height,
      width: request.expected_canvas.width,
      x: 0,
      y: 0,
    } as const;
    const captureOptions = {
      stayAwake: true,
      stayHidden: true,
    } as const;
    // The first hidden capture establishes Chromium's presentation state.
    await raceFatal(
      window.webContents.capturePage(captureRect, captureOptions),
      fatal.promise,
    );
    assertRenderGrantMatchesRequest(
      dependencies.registry,
      grant,
      request,
    );
    const image = await raceFatal(
      window.webContents.capturePage(captureRect, captureOptions),
      fatal.promise,
    );
    return {
      ...captureSnapshot(image, request),
      ...(textMeasurements === undefined ? {} : { textMeasurements }),
    };
  } finally {
    cleaning = true;
    signal.removeEventListener("abort", onAbort);
    const ownedWindow = window;
    const ownedSession = session;
    const ownedRegistration = registration;
    const ownedSecurity = security;
    const cleanup = new RenderWindowCleanup([
      {
        run: async () => {
          if (ownedRegistration === undefined) {
            dependencies.registry.revoke(grant);
          } else {
            ownedRegistration.disable();
          }
        },
      },
      {
        run: async () => {
          await ownedSession?.closeAllConnections();
        },
      },
      {
        run: async () => {
          if (
            emulationEnabled &&
            !rendererUnavailable &&
            ownedWindow !== undefined
          ) {
            ownedWindow.webContents.disableDeviceEmulation();
          }
        },
      },
      {
        run: async () => {
          if (
            ownedWindow !== undefined &&
            !ownedWindow.isDestroyed()
          ) {
            ownedWindow.destroy();
          }
        },
      },
      {
        run: async () => ownedRegistration?.dispose(),
      },
      {
        run: async () => ownedSecurity?.dispose(),
      },
      {
        run: async () => {
          for (const { event, listener, source } of listeners) {
            source.removeListener(event, listener);
          }
          listeners.length = 0;
        },
      },
    ]);
    await completeCleanup(cleanup);
  }
}

async function completeCleanup(cleanup: RenderWindowCleanup): Promise<void> {
  pendingCleanup.add(cleanup);
  for (
    let attempt = 0;
    attempt < foregroundCleanupAttempts;
    attempt += 1
  ) {
    try {
      await cleanup.run();
    } catch {
      // Retry below while foreground ownership is still bounded.
    }
    if (cleanup.complete) {
      pendingCleanup.delete(cleanup);
      return;
    }
    if (attempt + 1 < foregroundCleanupAttempts) {
      await delay(10);
    }
  }
  continueCleanupInBackground(cleanup);
  throw new Error("Render window cleanup pending");
}

function continueCleanupInBackground(cleanup: RenderWindowCleanup): void {
  if (drainingCleanup.has(cleanup)) {
    return;
  }
  drainingCleanup.add(cleanup);
  void drainCleanup(cleanup);
}

async function drainCleanup(cleanup: RenderWindowCleanup): Promise<void> {
  while (!cleanup.complete) {
    try {
      await cleanup.run();
    } catch {
      // Keep strong ownership until every action succeeds.
    }
    if (!cleanup.complete) {
      await delay(100, undefined, { ref: false });
    }
  }
  pendingCleanup.delete(cleanup);
  drainingCleanup.delete(cleanup);
}

function captureSnapshot(
  image: RenderNativeImageLike,
  request: RenderRequest,
): RenderCapture {
  if (image.isEmpty()) {
    throw new TypeError("Captured PNG is empty");
  }
  const normalized = normalizeCaptureImage(image, request);
  const size = normalized.getSize(1);
  if (
    size.width !== request.expected_canvas.width ||
    size.height !== request.expected_canvas.height
  ) {
    throw new TypeError("Captured PNG dimensions are invalid");
  }
  const png = exactCopy(normalized.toPNG({ scaleFactor: 1 }));
  if (png.byteLength === 0) {
    throw new TypeError("Captured PNG is empty");
  }
  const inspection = inspectPng(png, {
    height: request.expected_canvas.height,
    maxBytes: Math.min(request.max_png_bytes, mediaLimits.maxPngBytes),
    width: request.expected_canvas.width,
  });
  return {
    hasAlpha: inspection.hasAlpha,
    height: size.height,
    png: png.buffer,
    width: size.width,
  };
}

function normalizeCaptureImage(
  image: RenderNativeImageLike,
  request: RenderRequest,
): RenderNativeImageLike {
  const size = image.getSize(1);
  const expected = request.expected_canvas;
  if (size.width === expected.width && size.height === expected.height) {
    return image;
  }
  const widthScale = size.width / expected.width;
  const heightScale = size.height / expected.height;
  if (
    !Number.isSafeInteger(widthScale) ||
    widthScale <= 1 ||
    widthScale !== heightScale
  ) {
    throw new TypeError("Captured PNG dimensions are invalid");
  }
  const resized = image.resize({
    height: expected.height,
    quality: "best",
    width: expected.width,
  });
  if (resized.isEmpty()) {
    throw new TypeError("Captured PNG is empty");
  }
  return resized;
}

function exactCopy(value: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    !(value instanceof Uint8Array) ||
    value.buffer instanceof SharedArrayBuffer
  ) {
    throw new TypeError("Captured PNG bytes are invalid");
  }
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

function handleConsoleMessage(
  value: unknown,
  mainFrame: object,
  request: RenderRequest,
  resolveReady: (measurements: RenderTextMeasurement[] | undefined) => void,
  fail: (error: unknown) => void,
): void {
  if (value === null || typeof value !== "object") {
    return;
  }
  const details = value as {
    readonly frame?: unknown;
    readonly level?: unknown;
    readonly message?: unknown;
    readonly sourceId?: unknown;
  };
  if (
    details.frame !== mainFrame ||
    details.sourceId !== renderHostScriptUrl ||
    typeof details.message !== "string"
  ) {
    return;
  }
  if (details.message.startsWith(renderHostErrorPrefix)) {
    fail(new Error("Render host rejected the template"));
    return;
  }
  if (
    details.level !== "info" ||
    !details.message.startsWith(renderHostReadyPrefix)
  ) {
    return;
  }
  try {
    const payload: unknown = JSON.parse(
      details.message.slice(renderHostReadyPrefix.length),
    );
    resolveReady(parseReadyPayload(payload, request));
  } catch (error) {
    fail(error);
  }
}

export function parseReadyPayload(value: unknown, request: RenderRequest): RenderTextMeasurement[] | undefined {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError("Invalid render readiness payload");
  }
  const payload = value as Record<string, unknown>;
  const keys = ["height", "requestId", "width"];
  if (Object.hasOwn(payload, "textMeasurements")) keys.push("textMeasurements");
  if (JSON.stringify(Object.keys(payload).sort()) !== JSON.stringify(keys.sort()) ||
      payload.requestId !== request.request_id ||
      payload.width !== request.expected_canvas.width ||
      payload.height !== request.expected_canvas.height) {
    throw new TypeError("Invalid render readiness payload");
  }
  return parseRenderTextMeasurements(request, payload.textMeasurements);
}

function preventDefault(value: unknown): void {
  if (
    value !== null &&
    typeof value === "object" &&
    "preventDefault" in value &&
    typeof value.preventDefault === "function"
  ) {
    value.preventDefault();
  }
}

function sameContentSize(
  value: readonly number[],
  width: number,
  height: number,
): boolean {
  return value.length === 2 && value[0] === width && value[1] === height;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Render was cancelled", "AbortError");
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function raceFatal<T>(
  operation: Promise<T>,
  fatal: Promise<never>,
): Promise<T> {
  return Promise.race([operation, fatal]);
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly reject: (error: unknown) => void;
  readonly resolve: (value: T) => void;
} {
  let reject!: (error: unknown) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}
