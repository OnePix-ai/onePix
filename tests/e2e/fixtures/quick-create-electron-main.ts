import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  type BrowserWindowConstructorOptions,
} from "electron";

const fixtureArguments = process.argv.slice(-3);
const [origin, userDataRoot, mediaPath] = fixtureArguments;

if (origin === undefined || userDataRoot === undefined || mediaPath === undefined) {
  throw new Error("Missing Quick Create fixture arguments");
}

app.setPath("userData", userDataRoot);
protocol.registerSchemesAsPrivileged([
  {
    privileges: {
      corsEnabled: true,
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
    scheme: "onepix-media",
  },
]);

const eventChannel = "onepix-test:quick-create-task-event";
const invokeChannel = "onepix-test:quick-create-invoke";
const mediaBytes = new Uint8Array(readFileSync(mediaPath));
const mediaDigest = createHash("sha256").update(mediaBytes).digest("hex");
const playback = Object.freeze({
  digest: mediaDigest,
  expires_at: "2099-01-01T00:05:00.000Z",
  id: "playback_01j00000000000000000000000",
  media_type: "video/mp4",
  schema_version: 1,
  task_id: "task_quick_e2e_0001",
  url: `onepix-media://playback_01j00000000000000000000000/${mediaDigest}.mp4`,
});
const template = Object.freeze({
  agentMetadata: {
    compatibleInputs: ["image"],
    summary: "A quiet editorial image layout",
    tags: ["editorial"],
    visualTraits: ["minimal"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {},
  version: "1.0.0",
});

interface Diagnostics {
  prepareCount: number;
  readonly requests: Array<{ readonly request: unknown; readonly taskId: string }>;
  readonly windows: number[];
}

const diagnostics: Diagnostics = { prepareCount: 0, requests: [], windows: [] };
Object.defineProperty(globalThis, "__onePixQuickCreateDiagnostics", {
  configurable: false,
  value: diagnostics,
});

const preloadPath = join(userDataRoot, "quick-create-preload.cjs");
writeFileSync(preloadPath, String.raw`
const { contextBridge, ipcRenderer } = require("electron");
const listeners = new Map();
const eventChannel = "onepix-test:quick-create-task-event";
const invokeChannel = "onepix-test:quick-create-invoke";

ipcRenderer.on(eventChannel, (_event, envelope) => {
  const owned = listeners.get(envelope.task_id);
  if (owned !== undefined) {
    for (const listener of [...owned]) listener(envelope.event);
  }
});

const invoke = (action, ...args) => ipcRenderer.invoke(invokeChannel, action, args);
contextBridge.exposeInMainWorld("onePix", Object.freeze({
  health: Object.freeze({ get: () => invoke("health") }),
  resource: Object.freeze({ select: (taskId, kind) => invoke("resource.select", taskId, kind) }),
  settings: Object.freeze({
    get: () => invoke("settings.get"),
    update: (settings) => invoke("settings.update", settings),
  }),
  task: Object.freeze({
    cancel: (taskId) => invoke("task.cancel", taskId),
    prepare: () => invoke("task.prepare"),
    resume: (taskId) => invoke("task.resume", taskId),
    start: (taskId, request) => invoke("task.start", taskId, request),
    subscribe: (taskId, listener) => {
      const owned = listeners.get(taskId) ?? new Set();
      owned.add(listener);
      listeners.set(taskId, owned);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        owned.delete(listener);
        if (owned.size === 0) listeners.delete(taskId);
      };
    },
  }),
  templates: Object.freeze({
    list: () => invoke("templates.list"),
    preview: (request) => invoke("templates.preview", request),
  }),
}));
`, "utf8");

let quickCreateWindow: BrowserWindow | undefined;
const taskScenarios = new Map<string, "cancel" | "failure" | "success">();

function sendTaskEvent(taskId: string, event: unknown): void {
  if (quickCreateWindow !== undefined && !quickCreateWindow.isDestroyed()) {
    quickCreateWindow.webContents.send(eventChannel, { event, task_id: taskId });
  }
}

function complete(taskId: string, withWarning = false): void {
  sendTaskEvent(taskId, {
    action: "Pipeline completed",
    event_type: "completed",
    output: withWarning
      ? {
          warnings: [
            {
              code: "PERSISTENCE_WARNING",
              message: "Task metadata could not be saved",
              retryable: true,
              target: "metadata",
            },
          ],
        }
      : {},
    playback: { ...playback, task_id: taskId },
    progress: 1,
  });
}

function scheduleSuccess(taskId: string, withWarning: boolean): void {
  setTimeout(() => sendTaskEvent(taskId, {
    action: "Rendering frames",
    event_type: "progress",
    progress: 0.48,
    stage: "produce_assets",
  }), 40);
  setTimeout(() => complete(taskId, withWarning), 110);
}

ipcMain.handle(invokeChannel, async (_event, action: string, args: unknown[]) => {
  switch (action) {
    case "health":
      return {};
    case "resource.select": {
      const taskId = String(args[0]);
      return {
        display_name: "fixture-bgm.wav",
        resource: {
          digest: "d".repeat(64),
          id: "res_01j00000000000000000000000",
          schema_version: 1,
          task_id: taskId,
        },
      };
    }
    case "settings.get":
      return { provider_url: "https://fixture.onepix.invalid" };
    case "settings.update":
      return args[0];
    case "task.prepare": {
      diagnostics.prepareCount += 1;
      return { task_id: `task_quick_e2e_${String(diagnostics.prepareCount).padStart(4, "0")}` };
    }
    case "task.start": {
      const taskId = String(args[0]);
      const request = args[1] as { input?: { text?: unknown } };
      diagnostics.requests.push({ request, taskId });
      const text = String(request.input?.text ?? "");
      const scenario = text.includes("failure")
        ? "failure"
        : text.includes("cancel")
          ? "cancel"
          : "success";
      taskScenarios.set(taskId, scenario);
      if (scenario === "failure") {
        setTimeout(() => sendTaskEvent(taskId, {
          action: "Pipeline failed",
          error: {
            code: "WORKFLOW_FAILED",
            message: "Task execution failed",
            retryable: true,
          },
          event_type: "failed",
          progress: 0.31,
        }), 70);
      } else if (scenario === "cancel") {
        setTimeout(() => sendTaskEvent(taskId, {
          action: "Waiting for cancellation",
          event_type: "progress",
          progress: 0.25,
          stage: "produce_assets",
        }), 45);
      } else {
        scheduleSuccess(taskId, true);
      }
      return { task_id: taskId };
    }
    case "task.cancel": {
      const taskId = String(args[0]);
      setTimeout(() => sendTaskEvent(taskId, {
        action: "Task interrupted",
        error: {
          code: "PIPELINE_INTERRUPTED",
          message: "Task can be resumed",
          retryable: true,
        },
        event_type: "interrupted",
        progress: 0.25,
      }), 25);
      return { task_id: taskId };
    }
    case "task.resume": {
      const taskId = String(args[0]);
      setTimeout(() => sendTaskEvent(taskId, {
        action: "Task resumed",
        event_type: "progress",
        progress: 0.55,
        stage: "produce_assets",
      }), 25);
      setTimeout(() => complete(taskId), 90);
      return { task_id: taskId };
    }
    case "templates.list":
      return [template];
    case "templates.preview":
      return {
        digest: "b".repeat(64),
        expires_at: "2099-01-01T00:05:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_quick_e2e_preview",
      };
    default:
      throw new Error("Unknown Quick Create fixture action");
  }
});

void app.whenReady().then(async () => {
  await protocol.handle("onepix-media", (request) => {
    const range = request.headers.get("range");
    const match = range?.match(/^bytes=(\d+)-(\d*)$/u);
    const start = match === null || match === undefined ? 0 : Number(match[1]);
    const requestedEnd = match?.[2] === undefined || match[2] === ""
      ? mediaBytes.byteLength - 1
      : Number(match[2]);
    const end = Math.min(requestedEnd, mediaBytes.byteLength - 1);
    const partial = start > 0 || end < mediaBytes.byteLength - 1;
    const body = mediaBytes.slice(start, end + 1);
    return new Response(body, {
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Length": String(body.byteLength),
        "Content-Range": `bytes ${String(start)}-${String(end)}/${String(mediaBytes.byteLength)}`,
        "Content-Type": "video/mp4",
      },
      status: partial ? 206 : 200,
    });
  });

  const webPreferences: BrowserWindowConstructorOptions["webPreferences"] = {
    backgroundThrottling: false,
    contextIsolation: true,
    nodeIntegration: false,
    preload: preloadPath,
    sandbox: true,
    webSecurity: true,
  };
  quickCreateWindow = new BrowserWindow({
    frame: false,
    height: 800,
    show: true,
    useContentSize: true,
    webPreferences,
    width: 1280,
  });
  diagnostics.windows.push(quickCreateWindow.id);
  await quickCreateWindow.loadURL(`${origin}/test/fixtures/renderer-layout.html`);
}).catch((error: unknown) => {
  console.error("Quick Create fixture failed", error);
  app.exit(1);
});

app.on("window-all-closed", () => app.quit());
