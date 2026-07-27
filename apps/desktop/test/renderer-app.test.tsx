// @vitest-environment happy-dom

import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { templateSummarySchema } from "@onepix/contracts";
import { previewRefSchema } from "@onepix/domain";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { OnePixApi, TaskEvent } from "../src/preload/api.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const rendererDirectory = join(testDirectory, "../src/renderer/src");
const appCss = readFileSync(join(rendererDirectory, "app.css"), "utf8");
const rendererHtml = readFileSync(join(rendererDirectory, "../index.html"), "utf8");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.isFile() && [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });
}

const rendererSources = sourceFiles(rendererDirectory).map((path) => readFileSync(path, "utf8"));
const taskWorkspaceSource = readFileSync(
  join(rendererDirectory, "features/tasks/TaskWorkspace.tsx"),
  "utf8",
);
let App: typeof import("../src/renderer/src/App.js").default;
const TEMPLATE_SUMMARY = templateSummarySchema.parse({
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
  parameters: {
    accent: { default: "#087d77", type: "string" },
    count: { default: 2, maximum: 8, minimum: 1, type: "integer" },
    enabled: { default: true, type: "boolean" },
    style: { default: "quiet", enum: ["quiet", "bold"], type: "string" },
  },
  version: "1.0.0",
});
const SECOND_TEMPLATE_SUMMARY = templateSummarySchema.parse({
  ...TEMPLATE_SUMMARY,
  digest: "c".repeat(64),
  displayName: "Landscape",
  id: "onepix.1920x1080.image-landscape",
});
const VERSIONED_TEMPLATE_SUMMARY = templateSummarySchema.parse({
  ...TEMPLATE_SUMMARY,
  digest: "e".repeat(64),
  displayName: "Editorial 2",
  version: "2.0.0",
});
const BOUNDED_TEMPLATE_SUMMARY = templateSummarySchema.parse({
  ...TEMPLATE_SUMMARY,
  digest: "f".repeat(64),
  displayName: "Bounded",
  id: "onepix.1080x1920.image-bounded",
  parameters: {
    ceiling: { maximum: -1, type: "number" },
    count: { maximum: -2, type: "integer" },
    enabled: { enum: [true], type: "boolean" },
  },
});
const HIDDEN_TEMPLATE_SUMMARY = templateSummarySchema.parse({
  ...TEMPLATE_SUMMARY,
  digest: "d".repeat(64),
  displayName: "Internal asset",
  hidden: true,
  id: "onepix.1080x1920.image-internal",
});
const PREVIEW_REF = previewRefSchema.parse({
  digest: "b".repeat(64),
  expires_at: "2026-07-18T00:05:00.000Z",
  id: "preview_01j00000000000000000000000",
  schema_version: 1,
  task_id: "task_01j00000000000000000000000",
});

function templateSelectionKey(template: typeof TEMPLATE_SUMMARY): string {
  return JSON.stringify([template.id, template.version, template.digest]);
}

interface Deferred<Value> {
  promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

interface ApiHarness {
  api: OnePixApi;
  cancel: ReturnType<typeof vi.fn>;
  health: ReturnType<typeof vi.fn>;
  listTemplates: ReturnType<typeof vi.fn>;
  previewTemplate: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  selectFiles: ReturnType<typeof vi.fn>;
  settingsGet: ReturnType<typeof vi.fn>;
  settingsUpdate: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  subscribeEvent: { current: TaskEvent | undefined };
  subscriptions: Array<{ dispose: ReturnType<typeof vi.fn>; listener: (event: TaskEvent) => void; taskId: string }>;
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function taskEvent(
  event_type: TaskEvent["event_type"],
  progress: number,
  action = "Preparing media",
): TaskEvent {
  switch (event_type) {
    case "completed":
      return { action, event_type, output: null, progress: 1 };
    case "failed":
      return {
        action,
        error: {
          code: "WORKFLOW_FAILED",
          message: "Task execution failed",
          retryable: false,
        },
        event_type,
        progress: Math.min(progress, 0.99),
      };
    case "cancelled":
      return {
        action,
        error: {
          code: "TASK_CANCELLED",
          message: "Task cancelled",
          retryable: false,
        },
        event_type,
        progress: Math.min(progress, 0.99),
      };
    case "interrupted":
    case "progress":
    case "running":
      return { action, event_type, progress: Math.min(progress, 0.99) };
  }
}

function createApiHarness(overrides: Partial<ApiHarness> = {}): ApiHarness {
  const subscriptions: ApiHarness["subscriptions"] = [];
  const subscribeEvent = { current: undefined as TaskEvent | undefined };
  const health = vi.fn<OnePixApi["health"]["get"]>().mockResolvedValue({});
  const listTemplates = vi
    .fn<OnePixApi["templates"]["list"]>()
    .mockResolvedValue([
      TEMPLATE_SUMMARY,
      SECOND_TEMPLATE_SUMMARY,
      HIDDEN_TEMPLATE_SUMMARY,
    ]);
  const previewTemplate = vi
    .fn<OnePixApi["templates"]["preview"]>()
    .mockResolvedValue(PREVIEW_REF);
  const start = vi
    .fn<OnePixApi["task"]["start"]>()
    .mockResolvedValueOnce({ task_id: "task_1" })
    .mockResolvedValueOnce({ task_id: "task_2" });
  const cancel = vi.fn<OnePixApi["task"]["cancel"]>().mockImplementation(async (taskId) => ({ task_id: taskId }));
  const resume = vi.fn<OnePixApi["task"]["resume"]>().mockImplementation(async (taskId) => ({ task_id: taskId }));
  const settingsGet = vi.fn<OnePixApi["settings"]["get"]>().mockResolvedValue({
    provider_url: "https://api.onepix.invalid",
  });
  const settingsUpdate = vi.fn<OnePixApi["settings"]["update"]>().mockImplementation(async (settings) => settings);
  const selectFiles = vi
    .fn<OnePixApi["dialog"]["selectFiles"]>()
    .mockResolvedValue(["/canonical/projects/onepix/clip.mov"]);
  const api: OnePixApi = {
    health: { get: health },
    task: {
      start,
      cancel,
      resume,
      subscribe: (taskId, listener) => {
        const dispose = vi.fn();
        subscriptions.push({ dispose, listener, taskId });
        if (subscribeEvent.current !== undefined) {
          listener(subscribeEvent.current);
        }
        return dispose;
      },
    },
    settings: { get: settingsGet, update: settingsUpdate },
    dialog: { selectFiles },
    templates: { list: listTemplates, preview: previewTemplate },
  };

  return {
    api,
    cancel,
    health,
    listTemplates,
    previewTemplate,
    resume,
    selectFiles,
    settingsGet,
    settingsUpdate,
    start,
    subscribeEvent,
    subscriptions,
    ...overrides,
  };
}

function installApi(api: OnePixApi): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(window, "onePix");
  const proxies = new WeakMap<object, object>();
  const exact = <Value,>(value: Value, path: string): Value => {
    if (value === null || typeof value !== "object") {
      return value;
    }
    const existing = proxies.get(value);
    if (existing !== undefined) {
      return existing as Value;
    }
    const proxy = new Proxy(value, {
      get(target, property, receiver) {
        if (typeof property === "string" && !Object.hasOwn(target, property)) {
          throw new Error(`Renderer read unexposed API property: ${path}.${property}`);
        }
        return exact(Reflect.get(target, property, receiver), `${path}.${String(property)}`);
      },
    });
    proxies.set(value, proxy);
    return proxy;
  };
  Object.defineProperty(window, "onePix", { configurable: true, value: exact(api, "onePix") });
  return () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(window, "onePix");
    } else {
      Object.defineProperty(window, "onePix", descriptor);
    }
  };
}

function installRendererGlobalTrap(): () => void {
  const names = ["process", "require", "electron", "fs", "shell"] as const;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const name of names) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(window, name));
    const descriptor = descriptors.get(name);
    Object.defineProperty(window, name, {
      configurable: true,
      get: () => {
        if (new Error().stack?.includes("/apps/desktop/src/renderer/src/")) {
          throw new Error(`Renderer read forbidden global: ${name}`);
        }
        if (descriptor !== undefined && "value" in descriptor) {
          return descriptor.value;
        }
        return descriptor?.get?.call(window);
      },
    });
  }
  return () => {
    for (const name of names) {
      const descriptor = descriptors.get(name);
      if (descriptor === undefined) {
        Reflect.deleteProperty(window, name);
      } else {
        Object.defineProperty(window, name, descriptor);
      }
    }
  };
}

function renderWorkbench(
  harness = createApiHarness(),
  options: { strict?: boolean } = {},
): { harness: ApiHarness; unmount: () => void } {
  const restoreApi = installApi(harness.api);
  const restoreGlobals = installRendererGlobalTrap();
  let rendered: ReturnType<typeof render>;
  try {
    rendered = render(options.strict ? <StrictMode><App /></StrictMode> : <App />);
  } catch (error) {
    restoreGlobals();
    restoreApi();
    throw error;
  }
  return {
    harness,
    unmount: () => {
      rendered.unmount();
      restoreGlobals();
      restoreApi();
    },
  };
}

beforeAll(async () => {
  const restoreGlobals = installRendererGlobalTrap();
  try {
    App = (await import("../src/renderer/src/App.js")).default;
  } finally {
    restoreGlobals();
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("onePix renderer workbench", () => {
  it("renders a compact template preview with generated controls and an opaque media URL", async () => {
    const workbench = renderWorkbench();
    await screen.findByText("Utility ready");
    const templateSelect = await screen.findByRole("combobox", {
      name: "Template",
    });

    expect(screen.getByRole("heading", { name: "Template preview" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Editorial" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Landscape" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Internal asset" })).toBeNull();
    expect(screen.getByLabelText("accent")).toBeDefined();
    expect(screen.getByLabelText("count")).toHaveProperty("type", "number");
    expect(screen.getByLabelText("enabled")).toHaveProperty("type", "checkbox");
    expect(screen.getByRole("combobox", { name: "style" })).toBeDefined();

    await waitFor(() =>
      expect(workbench.harness.previewTemplate).toHaveBeenCalledWith({
        bundle: {
          digest: TEMPLATE_SUMMARY.digest,
          id: TEMPLATE_SUMMARY.id,
          version: TEMPLATE_SUMMARY.version,
        },
        parameters: {
          accent: "#087d77",
          count: 2,
          enabled: true,
          style: "quiet",
        },
        resources: {},
      }),
    );
    const preview = await screen.findByRole("img", { name: "Editorial" });
    expect(preview.getAttribute("src")).toBe(
      `onepix-media://${PREVIEW_REF.id}/${PREVIEW_REF.digest}.png`,
    );
    expect(screen.getByText("Rendering preview")).toBeDefined();
    fireEvent.load(preview);
    await waitFor(() =>
      expect(screen.queryByText("Rendering preview")).toBeNull(),
    );
    expect(templateSelect).toHaveProperty(
      "value",
      templateSelectionKey(TEMPLATE_SUMMARY),
    );
    expect(document.body.textContent).not.toContain(TEMPLATE_SUMMARY.digest);
    workbench.unmount();
  });

  it("invalidates stale preview results when template selection changes", async () => {
    const first = deferred<typeof PREVIEW_REF>();
    const second = deferred<typeof PREVIEW_REF>();
    const harness = createApiHarness();
    harness.previewTemplate.mockReset();
    harness.previewTemplate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const workbench = renderWorkbench(harness);
    const select = await screen.findByRole("combobox", { name: "Template" });
    await waitFor(() => expect(harness.previewTemplate).toHaveBeenCalledTimes(1));

    await userEvent.selectOptions(
      select,
      templateSelectionKey(SECOND_TEMPLATE_SUMMARY),
    );
    await waitFor(() => expect(harness.previewTemplate).toHaveBeenCalledTimes(2));
    const secondPreview = previewRefSchema.parse({
      ...PREVIEW_REF,
      digest: "e".repeat(64),
      id: "preview_02j00000000000000000000000",
    });
    second.resolve(secondPreview);
    expect(
      await screen.findByRole("img", { name: SECOND_TEMPLATE_SUMMARY.displayName }),
    ).toHaveProperty(
      "src",
      `onepix-media://${secondPreview.id}/${secondPreview.digest}.png`,
    );

    first.resolve(PREVIEW_REF);
    await first.promise;
    expect(screen.queryByRole("img", { name: TEMPLATE_SUMMARY.displayName })).toBeNull();
    workbench.unmount();
  });

  it("selects templates by complete bundle identity across versions", async () => {
    const harness = createApiHarness();
    harness.listTemplates.mockResolvedValue([
      TEMPLATE_SUMMARY,
      VERSIONED_TEMPLATE_SUMMARY,
    ]);
    const workbench = renderWorkbench(harness);
    const select = await screen.findByRole("combobox", { name: "Template" });
    await waitFor(() => expect(harness.previewTemplate).toHaveBeenCalledTimes(1));

    const versionedKey = JSON.stringify([
      VERSIONED_TEMPLATE_SUMMARY.id,
      VERSIONED_TEMPLATE_SUMMARY.version,
      VERSIONED_TEMPLATE_SUMMARY.digest,
    ]);
    await userEvent.selectOptions(select, versionedKey);
    await waitFor(() =>
      expect(harness.previewTemplate).toHaveBeenLastCalledWith({
        bundle: {
          digest: VERSIONED_TEMPLATE_SUMMARY.digest,
          id: VERSIONED_TEMPLATE_SUMMARY.id,
          version: VERSIONED_TEMPLATE_SUMMARY.version,
        },
        parameters: {
          accent: "#087d77",
          count: 2,
          enabled: true,
          style: "quiet",
        },
        resources: {},
      }),
    );
    expect(select).toHaveProperty("value", versionedKey);
    workbench.unmount();
  });

  it("generates valid maximum-only and boolean-enum parameter values", async () => {
    const harness = createApiHarness();
    harness.listTemplates.mockResolvedValue([BOUNDED_TEMPLATE_SUMMARY]);
    const workbench = renderWorkbench(harness);

    expect(
      await screen.findByRole("combobox", { name: "enabled" }),
    ).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "enabled" })).toBeNull();
    await waitFor(() =>
      expect(harness.previewTemplate).toHaveBeenCalledWith({
        bundle: {
          digest: BOUNDED_TEMPLATE_SUMMARY.digest,
          id: BOUNDED_TEMPLATE_SUMMARY.id,
          version: BOUNDED_TEMPLATE_SUMMARY.version,
        },
        parameters: {
          ceiling: -1,
          count: -2,
          enabled: true,
        },
        resources: {},
      }),
    );
    workbench.unmount();
  });

  it("shows empty and retryable sanitized preview states", async () => {
    const emptyHarness = createApiHarness();
    emptyHarness.listTemplates.mockResolvedValue([]);
    const empty = renderWorkbench(emptyHarness);
    expect(await screen.findByText("No templates available")).toBeDefined();
    empty.unmount();

    const failedHarness = createApiHarness();
    failedHarness.previewTemplate
      .mockRejectedValueOnce(new Error("/private/provider-secret"))
      .mockResolvedValueOnce(PREVIEW_REF);
    const failed = renderWorkbench(failedHarness);
    const retry = await screen.findByRole("button", { name: "Retry preview" });
    expect(document.body.textContent).not.toMatch(/provider-secret|\/private/);
    await userEvent.click(retry);
    await waitFor(() => expect(failedHarness.previewTemplate).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("img", { name: "Editorial" })).toBeDefined();
    failed.unmount();
  });

  it("uses only the narrow preload API during import, effects, and interaction", async () => {
    const forbiddenRendererAccess =
      /\b(?:import|export)\s+(?:[^"']*?\s+from\s+)?["'](?:node:)?fs(?:\/promises)?["']|\bimport\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)|\brequire\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)|\b(?:window|globalThis)\.(?:process|require|electron|fs|shell)\b|\b(?:process|require|electron)\b/i;
    for (const prohibited of [
      'import fs from "fs"',
      'export { readFile } from "fs/promises"',
      'import("node:fs/promises")',
      'require("fs")',
      "window.fs.readFile",
      "window.shell.openExternal",
    ]) {
      expect(prohibited).toMatch(forbiddenRendererAccess);
    }
    expect(rendererSources.join("\n")).not.toMatch(
      forbiddenRendererAccess,
    );
    const workbench = renderWorkbench();
    expect(Object.getOwnPropertyDescriptor(window, "process")?.get).toBeTypeOf("function");
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(workbench.harness.subscriptions).toHaveLength(1));
    workbench.unmount();
  });

  it("brands the operational first screen while health is loading", () => {
    const health = deferred<{}>();
    const harness = createApiHarness();
    harness.health.mockReturnValue(health.promise);
    const workbench = renderWorkbench(harness);

    expect(screen.getByRole("heading", { name: /onepix/i }).textContent).toContain("onePix / 一素");
    expect(screen.getByText("Checking Utility")).toBeDefined();
    expect((screen.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);

    workbench.unmount();
  });

  it("shows a ready Utility state and enables start only after canonical files are selected", async () => {
    const user = userEvent.setup();
    const workbench = renderWorkbench();

    await screen.findByText("Utility ready");
    expect((screen.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);

    const selectFiles = screen.getByRole("button", { name: "Select files" });
    selectFiles.focus();
    expect(document.activeElement).toBe(selectFiles);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("/canonical/projects/onepix/clip.mov")).toBeDefined();
    expect((screen.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(false);

    workbench.unmount();
  });

  it("shows a sanitized failed Utility state and retries health checks", async () => {
    const user = userEvent.setup();
    const harness = createApiHarness();
    harness.health.mockRejectedValueOnce(new Error("/private/provider-secret"));
    const workbench = renderWorkbench(harness);

    expect(await screen.findByText("Utility unavailable")).toBeDefined();
    expect(screen.queryByText(/provider-secret|\/private/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Retry Utility health" }));
    await screen.findByText("Utility ready");
    expect(workbench.harness.health).toHaveBeenCalledTimes(2);

    workbench.unmount();
  });

  it("renders task progress, supports cancellation, and disposes the active subscription on unmount", async () => {
    const user = userEvent.setup();
    const workbench = renderWorkbench();
    await screen.findByText("Utility ready");
    await user.click(screen.getByRole("button", { name: "Select files" }));
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() => expect(workbench.harness.subscriptions).toHaveLength(1));
    workbench.harness.subscriptions[0]?.listener(taskEvent("progress", 0.42, "Rendering frames"));
    expect(await screen.findByText("Rendering frames")).toBeDefined();
    expect((screen.getByRole("progressbar") as HTMLProgressElement).value).toBe(42);

    await user.click(screen.getByRole("button", { name: "Cancel task" }));
    expect(workbench.harness.cancel).toHaveBeenCalledWith("task_1");
    workbench.unmount();
    expect(workbench.harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  it("removes a subscription synchronously before a completed task is replaced", async () => {
    const user = userEvent.setup();
    const workbench = renderWorkbench();
    await screen.findByText("Utility ready");
    await user.click(screen.getByRole("button", { name: "Select files" }));
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(workbench.harness.subscriptions).toHaveLength(1));

    workbench.harness.subscriptions[0]?.listener(taskEvent("completed", 1, "Video ready"));
    await screen.findByText("Video ready");
    await user.click(screen.getByRole("button", { name: "Start task" }));

    expect(workbench.harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(workbench.harness.subscriptions[1]).toMatchObject({ taskId: "task_2" });
    workbench.unmount();
  });

  it("disposes completed task activity before a replacement start settles", async () => {
    const user = userEvent.setup();
    const replacement = deferred<{ task_id: "task_2" }>();
    const harness = createApiHarness();
    harness.start.mockReset();
    harness.start.mockResolvedValueOnce({ task_id: "task_1" });
    harness.start.mockReturnValueOnce(replacement.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await user.click(screen.getByRole("button", { name: "Select files" }));
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));

    harness.subscriptions[0]?.listener(taskEvent("completed", 1, "Video ready"));
    await screen.findByText("Video ready");
    await user.click(screen.getByRole("button", { name: "Start task" }));
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);

    replacement.resolve({ task_id: "task_2" });
    await waitFor(() => expect(harness.subscriptions).toHaveLength(2));
    workbench.unmount();
  });

  it("resumes interrupted work and labels the supported retry action", async () => {
    const user = userEvent.setup();
    const workbench = renderWorkbench();
    await screen.findByText("Utility ready");
    await user.click(screen.getByRole("button", { name: "Select files" }));
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(workbench.harness.subscriptions).toHaveLength(1));

    workbench.harness.subscriptions[0]?.listener(taskEvent("interrupted", 0.42, "Utility interrupted"));
    await screen.findByRole("button", { name: "Resume task" });
    await user.click(screen.getByRole("button", { name: "Resume task" }));
    expect(workbench.harness.resume).toHaveBeenCalledWith("task_1");

    workbench.harness.subscriptions[0]?.listener(taskEvent("failed", 0.42, "Task failed"));
    expect(await screen.findByRole("button", { name: "Retry task" })).toBeDefined();

    workbench.unmount();
  });

  it("admits only one task start before React commits the pending state", async () => {
    const start = deferred<{ task_id: "task_1" }>();
    const harness = createApiHarness();
    harness.start.mockReset();
    harness.start.mockReturnValue(start.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    const startButton = screen.getByRole("button", { name: "Start task" });

    act(() => {
      startButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      startButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(harness.start).toHaveBeenCalledTimes(1);

    start.resolve({ task_id: "task_1" });
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    workbench.unmount();
  });

  it("cancels a task returned after its start operation was abandoned", async () => {
    const start = deferred<{ task_id: "task_late" }>();
    const harness = createApiHarness();
    harness.start.mockReset();
    harness.start.mockReturnValue(start.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));

    workbench.unmount();
    start.resolve({ task_id: "task_late" });
    await waitFor(() => expect(harness.cancel).toHaveBeenCalledWith("task_late"));
    expect(harness.subscriptions).toHaveLength(0);
  });

  it("keeps the newest file dialog result when selections settle out of order", async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const harness = createApiHarness();
    harness.selectFiles.mockReset();
    harness.selectFiles.mockReturnValueOnce(first.promise);
    harness.selectFiles.mockReturnValueOnce(second.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    const selectButton = screen.getByRole("button", { name: "Select files" });

    act(() => {
      selectButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      selectButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    second.resolve(["/canonical/newer.mov"]);
    await screen.findByText("/canonical/newer.mov");
    await act(async () => {
      first.resolve(["/canonical/stale.mov"]);
      await first.promise;
    });
    expect(screen.queryByText("/canonical/stale.mov")).toBeNull();
    expect(screen.getByText("/canonical/newer.mov")).toBeDefined();

    workbench.unmount();
  });

  it("does not let a pending file dialog mutate the files captured by a task start", async () => {
    const pendingSelection = deferred<string[]>();
    const harness = createApiHarness();
    harness.selectFiles.mockReset();
    harness.selectFiles.mockResolvedValueOnce(["/canonical/captured.mov"]);
    harness.selectFiles.mockReturnValueOnce(pendingSelection.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await screen.findByText("/canonical/captured.mov");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    expect(harness.start).toHaveBeenCalledWith({
      input: { files: ["/canonical/captured.mov"] },
      pipeline_id: "asset-based",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });

    await act(async () => {
      pendingSelection.resolve(["/canonical/late.mov"]);
      await pendingSelection.promise;
    });
    expect(screen.queryByText("/canonical/late.mov")).toBeNull();
    expect(screen.getByText("/canonical/captured.mov")).toBeDefined();

    workbench.unmount();
  });

  it("latches terminal events and disposes their subscription exactly once", async () => {
    const harness = createApiHarness();
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    const activity = harness.subscriptions[0];

    activity?.listener(taskEvent("completed", 1, "Video ready"));
    await screen.findByText("Video ready");
    expect(activity?.dispose).toHaveBeenCalledTimes(1);
    activity?.listener(taskEvent("progress", 0.2, "Late progress"));
    await Promise.resolve();
    expect(screen.queryByText("Late progress")).toBeNull();
    expect(screen.getByText("Video ready")).toBeDefined();

    workbench.unmount();
    expect(activity?.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps failed task ownership retryable until an explicit resume", async () => {
    const harness = createApiHarness();
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    const activity = harness.subscriptions[0];

    activity?.listener(taskEvent("failed", 0.4, "Provider failed"));
    await screen.findByRole("button", { name: "Retry task" });
    expect((screen.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);
    activity?.listener(taskEvent("progress", 0.5, "Stale progress"));
    await Promise.resolve();
    expect(screen.queryByText("Stale progress")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry task" }));
    expect(harness.resume).toHaveBeenCalledWith("task_1");
    expect(activity?.dispose).toHaveBeenCalledTimes(0);

    workbench.unmount();
    expect(activity?.dispose).toHaveBeenCalledTimes(1);
  });

  it("ignores a late cancel failure after a terminal event", async () => {
    const cancel = deferred<{ task_id: "task_1" }>();
    const harness = createApiHarness();
    harness.cancel.mockReset();
    harness.cancel.mockReturnValue(cancel.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    const cancelButton = screen.getByRole("button", { name: "Cancel task" });

    act(() => {
      cancelButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      cancelButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(harness.cancel).toHaveBeenCalledTimes(1);
    harness.subscriptions[0]?.listener(taskEvent("cancelled", 1, "Cancelled by user"));
    await screen.findByText("Cancelled by user");
    await act(async () => {
      cancel.reject(new Error("late cancel failure"));
      await cancel.promise.catch(() => undefined);
    });
    expect(screen.getByText("Cancelled by user")).toBeDefined();
    expect(screen.queryByText("Task control failed")).toBeNull();
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);

    workbench.unmount();
  });

  it("ignores a late resume failure after completion", async () => {
    const resume = deferred<{ task_id: "task_1" }>();
    const harness = createApiHarness();
    harness.resume.mockReset();
    harness.resume.mockReturnValue(resume.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    harness.subscriptions[0]?.listener(taskEvent("interrupted", 0.4, "Interrupted"));
    await screen.findByRole("button", { name: "Resume task" });
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));

    harness.subscriptions[0]?.listener(taskEvent("completed", 1, "Video ready"));
    await screen.findByText("Video ready");
    await act(async () => {
      resume.reject(new Error("late resume failure"));
      await resume.promise.catch(() => undefined);
    });
    expect(screen.getByText("Video ready")).toBeDefined();
    expect(screen.queryByText("Task control failed")).toBeNull();

    workbench.unmount();
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps cancel unavailable until a deferred resume settles", async () => {
    const resume = deferred<{ task_id: "task_1" }>();
    const harness = createApiHarness();
    harness.resume.mockReset();
    harness.resume.mockReturnValue(resume.promise);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    harness.subscriptions[0]?.listener(taskEvent("interrupted", 0.4, "Interrupted"));
    const resumeButton = await screen.findByRole("button", { name: "Resume task" });

    await userEvent.click(resumeButton);
    expect(harness.resume).toHaveBeenCalledTimes(1);
    expect(screen.getByText("resuming", { selector: ".task-status" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();

    resume.resolve({ task_id: "task_1" });
    const cancelButton = await screen.findByRole("button", { name: "Cancel task" });
    expect((cancelButton as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(cancelButton);
    expect(harness.cancel).toHaveBeenCalledWith("task_1");

    workbench.unmount();
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes a synchronously terminal subscription exactly once", async () => {
    const harness = createApiHarness();
    harness.subscribeEvent.current = taskEvent("completed", 1, "Instantly complete");
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));

    await screen.findByText("Instantly complete");
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
    workbench.unmount();
    expect(harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  it("loads and saves settings without echoing a credential or exposing save details", async () => {
    const user = userEvent.setup();
    const workbench = renderWorkbench();
    expect(await screen.findByDisplayValue("https://api.onepix.invalid")).toBeDefined();

    await user.type(screen.getByLabelText("API key"), "secret-value");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(workbench.harness.settingsUpdate).toHaveBeenCalled());
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("");
    expect(workbench.harness.settingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ api_key: "secret-value" }),
    );

    workbench.harness.settingsUpdate.mockRejectedValueOnce(new Error("/private/provider-secret"));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Settings could not be saved.")).toBeDefined();
    expect(screen.queryByText(/provider-secret|\/private/)).toBeNull();

    workbench.unmount();
  });

  it("recursively removes normalized secret keys from loaded settings before roundtrip", async () => {
    const user = userEvent.setup();
    const harness = createApiHarness();
    harness.settingsGet.mockResolvedValue({
      Authorization: "Bearer top-secret",
      provider_url: "https://safe.onepix.invalid",
      providers: [
        {
          API_Key: "nested-api-key",
          bearer: "nested-bearer",
          cookie: "session-cookie",
          region: "cn-east",
        },
        {
          nested: {
            access_key: "access-secret",
            clientSecret: "client-secret",
            credential_value: "credential-secret",
            enabled: true,
            password: "password-secret",
            privateKey: "private-secret",
            refresh_token: "refresh-secret",
            "set-cookie": "set-cookie-secret",
          },
        },
      ],
    });
    const workbench = renderWorkbench(harness);
    await screen.findByDisplayValue("https://safe.onepix.invalid");

    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(harness.settingsUpdate).toHaveBeenCalledTimes(1));
    const submitted = harness.settingsUpdate.mock.calls[0]?.[0];
    expect(submitted).toEqual({
      provider_url: "https://safe.onepix.invalid",
      providers: [{ region: "cn-east" }, { nested: { enabled: true } }],
    });
    expect(JSON.stringify(submitted)).not.toMatch(
      /top-secret|nested-api-key|nested-bearer|session-cookie|access-secret|client-secret|credential-secret|password-secret|private-secret|refresh-secret|set-cookie-secret/,
    );
    expect(document.body.textContent).not.toMatch(/top-secret|nested-api-key|private-secret/);

    workbench.unmount();
  });

  it("blocks overlapping saves and preserves edits made after the accepted save began", async () => {
    const user = userEvent.setup();
    const firstSave = deferred<Awaited<ReturnType<OnePixApi["settings"]["update"]>>>();
    const harness = createApiHarness();
    harness.settingsUpdate.mockReset();
    harness.settingsUpdate.mockReturnValueOnce(firstSave.promise);
    harness.settingsUpdate.mockImplementationOnce(async (settings) => settings);
    const workbench = renderWorkbench(harness);
    const urlInput = await screen.findByLabelText("Provider URL") as HTMLInputElement;
    const keyInput = screen.getByLabelText("API key") as HTMLInputElement;
    const saveButton = screen.getByRole("button", { name: "Save settings" });
    const form = saveButton.closest("form");
    expect(form).not.toBeNull();

    await user.type(keyInput, "captured-secret");
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);
    expect(harness.settingsUpdate).toHaveBeenCalledTimes(1);

    await user.clear(urlInput);
    await user.type(urlInput, "https://new.onepix.invalid");
    await user.clear(keyInput);
    await user.type(keyInput, "newer-secret");
    firstSave.resolve({
      provider_url: "https://stale.onepix.invalid",
      provider: {
        accessToken: "response-token",
        endpoint: "stable-endpoint",
        headers: [{ authorization: "response-authorization", mode: "safe" }],
      },
    });

    await screen.findByText("Settings saved");
    expect(urlInput.value).toBe("https://new.onepix.invalid");
    expect(keyInput.value).toBe("newer-secret");
    await user.click(saveButton);
    await waitFor(() => expect(harness.settingsUpdate).toHaveBeenCalledTimes(2));
    const followUp = harness.settingsUpdate.mock.calls[1]?.[0];
    expect(followUp).toEqual({
      api_key: "newer-secret",
      provider: {
        endpoint: "stable-endpoint",
        headers: [{ mode: "safe" }],
      },
      provider_url: "https://new.onepix.invalid",
    });
    expect(JSON.stringify(followUp)).not.toMatch(
      /captured-secret|response-token|response-authorization|stale\.onepix/,
    );

    workbench.unmount();
  });

  it("ignores the superseded settings load created by StrictMode", async () => {
    const firstLoad = deferred<Awaited<ReturnType<OnePixApi["settings"]["get"]>>>();
    const secondLoad = deferred<Awaited<ReturnType<OnePixApi["settings"]["get"]>>>();
    const harness = createApiHarness();
    harness.settingsGet.mockReset();
    harness.settingsGet.mockReturnValueOnce(firstLoad.promise);
    harness.settingsGet.mockReturnValueOnce(secondLoad.promise);
    const workbench = renderWorkbench(harness, { strict: true });
    expect(harness.settingsGet).toHaveBeenCalledTimes(2);

    secondLoad.resolve({ provider_url: "https://current.onepix.invalid" });
    await screen.findByDisplayValue("https://current.onepix.invalid");
    await act(async () => {
      firstLoad.resolve({ provider_url: "https://stale.onepix.invalid" });
      await firstLoad.promise;
    });
    expect((screen.getByLabelText("Provider URL") as HTMLInputElement).value).toBe(
      "https://current.onepix.invalid",
    );

    workbench.unmount();
  });

  it("ignores late health and settings settlements after unmount", async () => {
    const health = deferred<{}>();
    const settings = deferred<Record<string, never>>();
    const harness = createApiHarness();
    harness.health.mockReturnValue(health.promise);
    harness.settingsGet.mockReturnValue(settings.promise);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workbench = renderWorkbench(harness);

    workbench.unmount();
    health.resolve({});
    settings.resolve({});
    await Promise.resolve();
    await Promise.resolve();

    expect(consoleError).not.toHaveBeenCalled();
  });

  it("keeps the current StrictMode health request authoritative", async () => {
    const firstHealth = deferred<{}>();
    const secondHealth = deferred<{}>();
    const harness = createApiHarness();
    harness.health.mockReset();
    harness.health.mockReturnValueOnce(firstHealth.promise);
    harness.health.mockReturnValueOnce(secondHealth.promise);
    const workbench = renderWorkbench(harness, { strict: true });
    expect(harness.health).toHaveBeenCalledTimes(2);

    secondHealth.resolve({});
    await screen.findByText("Utility ready");
    await act(async () => {
      firstHealth.reject(new Error("stale health failure"));
      await firstHealth.promise.catch(() => undefined);
    });
    expect(screen.getByText("Utility ready")).toBeDefined();
    expect(screen.queryByText("Utility unavailable")).toBeNull();

    workbench.unmount();
  });

  it("ignores a retry health settlement after unmount", async () => {
    const retryHealth = deferred<{}>();
    const harness = createApiHarness();
    harness.health.mockReset();
    harness.health.mockRejectedValueOnce(new Error("initial failure"));
    harness.health.mockReturnValueOnce(retryHealth.promise);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Retry Utility health" }));

    workbench.unmount();
    retryHealth.resolve({});
    await retryHealth.promise;
    await Promise.resolve();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("uses CSP-compatible progress and deliberate task announcements", async () => {
    const longAction = `Rendering ${"long-status-".repeat(30)}frames`;
    const harness = createApiHarness();
    const workbench = renderWorkbench(harness);
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await userEvent.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    harness.subscriptions[0]?.listener(taskEvent("progress", 0.42, longAction));
    await screen.findByText(longAction);

    const progress = screen.getByRole("progressbar") as HTMLProgressElement;
    expect(progress.tagName).toBe("PROGRESS");
    expect(progress.value).toBe(42);
    expect(progress.hasAttribute("style")).toBe(false);
    expect(progress.hasAttribute("aria-live")).toBe(false);
    const announcement = document.querySelector('[aria-live="polite"][aria-atomic="true"]');
    expect(announcement?.textContent).toBe(`running: ${longAction}`);
    expect(taskWorkspaceSource).not.toMatch(/\bstyle\s*=/);
    expect(rendererHtml).not.toContain("'unsafe-inline'");

    workbench.unmount();
  });

  it("labels the selected file group with text instead of an invalid form label", async () => {
    const workbench = renderWorkbench();
    await screen.findByText("Utility ready");
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    const title = screen.getByText("Selected files");
    const list = screen.getByRole("list", { name: "Selected files" });

    expect(title.tagName).not.toBe("LABEL");
    expect(title.id).not.toBe("");
    expect(list.getAttribute("aria-labelledby")).toBe(title.id);
    expect(document.querySelector('label[for="selected-files"]')).toBeNull();

    workbench.unmount();
  });

  it("keeps Vite declarations out of the root TypeScript boundary", () => {
    const config = JSON.parse(
      readFileSync(join(testDirectory, "../../../tsconfig.json"), "utf8"),
    ) as { compilerOptions?: { jsx?: string; types?: string[] } };
    expect(config.compilerOptions?.jsx).toBe("react-jsx");
    expect(config.compilerOptions?.types).toEqual(["node", "vitest/globals"]);
  });

  it.each([
    [320, "compact"],
    [390, "compact"],
    [1280, "wide"],
    [3840, "wide"],
  ])("keeps long content structurally contained in the %ipx %s layout", async (width, layout) => {
    const longPath = `/canonical/${"unbroken-path-segment-".repeat(24)}clip.mov`;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const harness = createApiHarness();
    harness.selectFiles.mockResolvedValue([longPath]);
    harness.settingsGet.mockResolvedValue({
      provider_url: `https://${"long-host-segment".repeat(20)}.onepix.invalid`,
    });
    const workbench = renderWorkbench(harness);
    fireEvent(window, new Event("resize"));

    const surface = await screen.findByRole("main", { name: "onePix workbench" });
    await userEvent.click(screen.getByRole("button", { name: "Select files" }));
    await screen.findByText(longPath);
    expect(surface.getAttribute("data-layout")).toBe(layout);
    expect(surface.querySelector(".app-header > .header-content")).not.toBeNull();
    for (const band of surface.querySelectorAll(".workbench-band")) {
      expect(band.firstElementChild?.classList.contains("band-content")).toBe(true);
    }
    for (const control of screen.getAllByRole("button")) {
      expect(surface.contains(control)).toBe(true);
    }
    expect(appCss).not.toMatch(/overflow-x\s*:\s*clip/);
    expect(appCss).toMatch(
      /\.header-content,\s*\.band-content\s*\{[^}]*width:\s*min\(calc\(100% - var\(--workspace-gutter-total\)\), var\(--workspace-max\)\)/s,
    );
    expect(appCss).not.toMatch(/\.band-content\s*\{[^}]*padding:[^;}]*calc\(/s);
    expect(appCss).toMatch(/\.file-list li\s*\{[^}]*overflow-wrap:\s*anywhere/s);
    expect(appCss).toMatch(/h3\s*\{[^}]*overflow-wrap:\s*anywhere/s);

    workbench.unmount();
  });
});
