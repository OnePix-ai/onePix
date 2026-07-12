// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "../src/renderer/src/App.js";
import type { OnePixApi, TaskEvent } from "../src/preload/api.js";

const rendererSources = Object.values(
  import.meta.glob("../src/renderer/src/**/*.{ts,tsx}", {
    eager: true,
    import: "default",
    query: "?raw",
  }) as Record<string, string>,
);

interface Deferred<Value> {
  promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

interface ApiHarness {
  api: OnePixApi;
  cancel: ReturnType<typeof vi.fn>;
  health: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  selectFiles: ReturnType<typeof vi.fn>;
  settingsGet: ReturnType<typeof vi.fn>;
  settingsUpdate: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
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
  event_type: string,
  progress: number,
  action = "Preparing media",
): TaskEvent {
  return { action, event_type, progress };
}

function createApiHarness(overrides: Partial<ApiHarness> = {}): ApiHarness {
  const subscriptions: ApiHarness["subscriptions"] = [];
  const health = vi.fn<OnePixApi["health"]["get"]>().mockResolvedValue({});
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
        return dispose;
      },
    },
    settings: { get: settingsGet, update: settingsUpdate },
    dialog: { selectFiles },
  };

  return {
    api,
    cancel,
    health,
    resume,
    selectFiles,
    settingsGet,
    settingsUpdate,
    start,
    subscriptions,
    ...overrides,
  };
}

function installApi(api: OnePixApi): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(window, "onePix");
  Object.defineProperty(window, "onePix", { configurable: true, value: api });
  return () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(window, "onePix");
    } else {
      Object.defineProperty(window, "onePix", descriptor);
    }
  };
}

function installRendererGlobalTrap(): () => void {
  const names = ["process", "require", "electron"] as const;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const name of names) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => {
        throw new Error(`Renderer read forbidden global: ${name}`);
      },
    });
  }
  return () => {
    for (const name of names) {
      const descriptor = descriptors.get(name);
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, name);
      } else {
        Object.defineProperty(globalThis, name, descriptor);
      }
    }
  };
}

function renderWorkbench(harness = createApiHarness()): { harness: ApiHarness; unmount: () => void } {
  const restoreApi = installApi(harness.api);
  const restoreGlobals = installRendererGlobalTrap();
  let rendered: ReturnType<typeof render>;
  try {
    rendered = render(<App />);
  } finally {
    restoreGlobals();
  }
  return {
    harness,
    unmount: () => {
      rendered.unmount();
      restoreApi();
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("onePix renderer workbench", () => {
  it("uses only the narrow preload API instead of Node or Electron globals", () => {
    expect(rendererSources.join("\n")).not.toMatch(
      /\bprocess\b|\brequire\b|\belectron\b|globalThis\.(?:process|require|electron)|window\.(?:process|require|electron)/i,
    );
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
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");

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

  it.each([
    [390, "compact"],
    [1280, "wide"],
  ])("keeps the primary controls contained in the %ipx %s layout", async (width, layout) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const workbench = renderWorkbench();
    fireEvent(window, new Event("resize"));

    const surface = await screen.findByRole("main", { name: "onePix workbench" });
    expect(surface.getAttribute("data-layout")).toBe(layout);
    for (const control of screen.getAllByRole("button")) {
      expect(surface.contains(control)).toBe(true);
    }
    expect(screen.getByRole("button", { name: "Select files" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDefined();

    workbench.unmount();
  });
});
