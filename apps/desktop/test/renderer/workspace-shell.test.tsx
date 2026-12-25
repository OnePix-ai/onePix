// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { WorkspaceShell } from "../../src/renderer/src/features/workspace/WorkspaceShell.js";
import { workspaceViewport } from "../../src/renderer/src/features/workspace/workspace-state.js";
import { observeWorkspaceViewport } from "../../src/renderer/src/features/workspace/observe-workspace-viewport.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const rendererDirectory = join(testDirectory, "../../src/renderer/src");
const appCss = readFileSync(join(rendererDirectory, "app.css"), "utf8");
const originalWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

beforeEach(() => setWidth(1_440));
afterEach(() => {
  cleanup();
  window.localStorage.removeItem("dsh.layout.widths");
  if (originalWidth) Object.defineProperty(window, "innerWidth", originalWidth);
  else Reflect.deleteProperty(window, "innerWidth");
});

function ShellHarness({
  panel = "conversation",
  taskStatus,
}: {
  readonly panel?: "conversation" | "settings" | "history";
  readonly taskStatus?: React.ReactNode;
}): React.JSX.Element {
  const [width, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => observeWorkspaceViewport(setViewportWidth), []);
  const [contextCollapsed, setContextCollapsed] = useState(false);
  const [drawer, setDrawer] = useState<"files">();
  return (
    <WorkspaceShell
      appLabel="onePix workbench"
      headerLabel="Episode one"
      context={(
        <div>
          Project files
          <video data-testid="workspace-video" />
          <button onClick={() => setContextCollapsed(true)} type="button">
            Collapse context
          </button>
        </div>
      )}
      contextCollapsed={contextCollapsed}
      contextOpenLabel="Open files"
      drawer={drawer}
      main={<div>{panel === "conversation" ? "Task form" : panel}</div>}
      navigationFooter={<button type="button">Preferences</button>}
      onContextExpand={() => setContextCollapsed(false)}
      onDrawerClose={() => setDrawer(undefined)}
      onOpenContext={() => setDrawer("files")}
      panel={panel}
      sidebar={<div>Projects</div>}
      taskStatus={taskStatus}
      viewport={workspaceViewport(width)}
    />
  );
}

function installPointerCapture(handle: HTMLElement): {
  readonly release: ReturnType<typeof vi.fn>;
  readonly set: ReturnType<typeof vi.fn>;
} {
  const set = vi.fn();
  const release = vi.fn();
  Object.defineProperties(handle, {
    hasPointerCapture: {
      configurable: true,
      value: vi.fn(() => true),
    },
    releasePointerCapture: { configurable: true, value: release },
    setPointerCapture: { configurable: true, value: set },
  });
  return { release, set };
}

function handleFor(side: "sidebar" | "rightbar"): HTMLElement {
  const handle = document.querySelector<HTMLElement>(`[data-slot="root"] [data-side="${side}"]`);
  if (!handle) throw Error(`Missing ${side} drag handle`);
  return handle;
}

describe("WorkspaceShell", () => {
  test("puts project navigation, the task and file preview into the official frame", () => {
    const { container } = render(<ShellHarness />);
    expect(document.title).toBe("onePix / 一素");
    expect(container.querySelector("[data-slot-error]")).toBeNull();
    expect(screen.queryByRole("banner", { name: "Workspace header" })).toBeNull();
    expect(screen.queryByLabelText("Task resource status")).toBeNull();
    const projects = screen.getByRole("navigation", { name: "Project navigation" });
    expect(projects.textContent).toContain("Projects");
    expect(projects.closest('[data-slot="sidebar.workspaces"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preferences" }).closest('[data-slot="sidebar.settings"]')).toBeTruthy();
    const main = screen.getByRole("main", { name: "onePix workbench" });
    expect(main.textContent).toContain("Task form");
    expect(main.closest('[data-slot="main"]')).toBeTruthy();
    const files = screen.getByRole("complementary", { name: "Workspace context" });
    expect(files.textContent).toContain("Project files");
    expect(files.closest('[data-slot="rightbar"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open files" })).toBeNull();
    expect(container.textContent).not.toMatch(/sign in|log in|remote connection|登录|远程连接/iu);
  });

  test("renders an optional task status only inside the central workspace column", () => {
    render(
      <ShellHarness
        taskStatus={<section aria-label="Task resource status">Task metrics</section>}
      />,
    );

    const status = screen.getByLabelText("Task resource status");
    expect(status.parentElement?.className).toBe("workspace-task-status");
    expect(status.closest(".workspace-center")).not.toBeNull();
    expect(status.closest(".workspace-sidebar")).toBeNull();
    expect(status.closest(".workspace-context")).toBeNull();
    expect(screen.queryByRole("link", { name: /onePix/u })).toBeNull();
  });

  test("switches panels without replacing the project list or the preview", () => {
    const view = render(<ShellHarness />);
    const project = screen.getByText("Projects");
    const player = screen.getByTestId("workspace-video");
    for (const panel of ["settings", "history", "conversation"] as const) {
      view.rerender(<ShellHarness panel={panel} />);
      expect(document.title).toBe("onePix / 一素");
      expect(screen.getByRole("main").textContent).toContain(panel === "conversation" ? "Task form" : panel);
      expect(screen.getByText("Projects")).toBe(project);
      expect(screen.getByTestId("workspace-video")).toBe(player);
    }
  });

  test("collapses the file column and expands it from the center without remounting the task", () => {
    render(<ShellHarness />);
    const task = screen.getByText("Task form");
    fireEvent.click(screen.getByRole("button", { name: "Collapse context" }));
    expect(screen.queryByText("Project files")).toBeNull();
    expect(document.querySelector('[data-side="rightbar"]')).toBeNull();
    const expand = screen.getByRole("button", { name: "Expand context panel" });
    const titlebar = screen.getByText("Episode one").closest("header");
    expect(titlebar?.contains(expand)).toBe(true);
    expect(titlebar?.nextElementSibling).toBe(screen.getByRole("main"));
    expect(document.querySelector(".workspace-floating-actions")).toBeNull();
    fireEvent.click(expand);
    expect(screen.getByText("Project files")).toBeDefined();
    expect(handleFor("rightbar")).toBeDefined();
    expect(screen.getByText("Task form")).toBe(task);
  });

  test("collapses and restores the project sidebar without interrupting the preview", () => {
    render(<ShellHarness />);
    const player = screen.getByTestId("workspace-video");
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(document.querySelector('[data-side="sidebar"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    expect(handleFor("sidebar")).toBeDefined();
    expect(screen.getByText("Projects")).toBeDefined();
    expect(screen.getByTestId("workspace-video")).toBe(player);
  });

  test.each([
    { side: "sidebar", pointerType: "mouse", delta: 40 },
    { side: "rightbar", pointerType: "touch", delta: -40 },
  ] as const)("resizes the $side with pointer capture and restores the saved width", ({ side, pointerType, delta }) => {
    const view = render(<ShellHarness />);
    const handle = handleFor(side);
    const capture = installPointerCapture(handle);
    const start = parseFloat(handle.style.left);
    fireEvent.pointerDown(handle, { button: 0, clientX: start, pointerId: 7, pointerType });
    expect(capture.set).toHaveBeenCalledWith(7);
    fireEvent.pointerMove(handle, { clientX: start + delta, pointerId: 7, pointerType });
    fireEvent.pointerUp(handle, { clientX: start + delta, pointerId: 7, pointerType });
    expect(capture.release).toHaveBeenCalledWith(7);
    expect(parseFloat(handle.style.left)).toBe(start + delta);
    fireEvent.pointerMove(handle, { clientX: start, pointerId: 7, pointerType });
    expect(parseFloat(handle.style.left)).toBe(start + delta);
    view.unmount();
    render(<ShellHarness />);
    expect(parseFloat(handleFor(side).style.left)).toBe(start + delta);
  });

  test("keeps a released pointer from committing a pending resize after cancellation", async () => {
    render(<ShellHarness />);
    const handle = handleFor("rightbar");
    const capture = installPointerCapture(handle);
    const start = parseFloat(handle.style.left);
    fireEvent.pointerDown(handle, { button: 0, clientX: start, pointerId: 11 });
    fireEvent.pointerMove(handle, { clientX: start - 40, pointerId: 11 });
    fireEvent.pointerCancel(handle, { pointerId: 11 });
    expect(capture.release).toHaveBeenCalledWith(11);
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(parseFloat(handle.style.left)).toBe(start);
    expect(handle.hasAttribute("data-dragging")).toBe(false);
  });

  test("releases pointer capture on unmount", () => {
    const view = render(<ShellHarness />);
    const handle = handleFor("sidebar");
    const capture = installPointerCapture(handle);
    fireEvent.pointerDown(handle, { button: 0, clientX: 280, pointerId: 9 });
    view.unmount();
    expect(capture.release).toHaveBeenCalledWith(9);
  });

  test("keeps the project rail and an accessible file drawer at medium widths", () => {
    setWidth(900);
    render(<ShellHarness />);
    expect(screen.getByRole("main", { name: "onePix workbench" })).toBeDefined();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.querySelector('[data-side="rightbar"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    expect(screen.getByRole("navigation", { name: "Project navigation" }).textContent).toContain("Projects");
    fireEvent.click(screen.getByRole("button", { name: "Open files" }));
    expect(screen.getByRole("dialog", { name: "Project files" }).textContent).toContain("Project files");
  });

  test("uses the sidebar drawer in compact view and returns focus after closing the files drawer", () => {
    setWidth(390);
    render(<ShellHarness />);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.querySelector("[data-side]")).toBeNull();
    const openProjects = document.querySelector<HTMLButtonElement>("[data-sidebar-opener]")!;
    expect(openProjects.getAttribute("aria-label")).toBe("Open sidebar");
    fireEvent.click(openProjects);
    const projects = screen.getByRole("dialog", { name: "Navigation" });
    expect(projects.getAttribute("aria-modal")).toBe("true");
    expect(projects.textContent).toContain("Projects");
    fireEvent.click(within(projects).getByRole("button", { name: "Collapse sidebar" }));
    expect(projects.hasAttribute("aria-modal")).toBe(false);

    const files = screen.getByRole("button", { name: "Open files" });
    fireEvent.click(files);
    const fileDrawer = screen.getByRole("dialog", { name: "Project files" });
    expect(fileDrawer.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(fileDrawer, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Project files" })).toBeNull();
    expect(document.activeElement).toBe(files);
  });

  test("bounds scrolling to the workspace and the active content panels", () => {
    expect(appCss).toMatch(/body\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-root\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-center\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-main\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.project-scroll-region\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.workspace-drawer-panel\s*\{[^}]*overflow:\s*auto/s);
  });

  test.each(["workspace-task-context", "workspace-file-panel"])("bounds the right drawer scroll container for %s", (contextClass) => {
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    const drawer = document.createElement("div");
    drawer.className = "workspace-drawer-panel workspace-drawer-panel--right";
    const content = document.createElement("div");
    content.className = "workspace-drawer-content";
    const context = document.createElement("section");
    context.className = contextClass;
    content.append(context);
    drawer.append(content);
    document.body.append(drawer);
    try {
      expect(getComputedStyle(drawer).overflow).toBe("hidden");
      expect(getComputedStyle(content).height).toBe("100%");
      expect(getComputedStyle(content).overflow).toBe("hidden");
    } finally {
      drawer.remove();
      style.remove();
    }
  });
});

test("retains fullscreen playback when the window crosses the drawer breakpoint", () => {
  setWidth(1_000);
  const originalFullscreen = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
  let fullscreen: Element | null = null;
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
  try {
    render(<ShellHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open files" }));
    const player = screen.getByTestId("workspace-video");
    fullscreen = player;
    setWidth(1_920);
    fireEvent(window, new Event("resize"));
    fireEvent.keyDown(player, { key: "Escape" });
    expect(screen.getByTestId("workspace-video")).toBe(player);
    expect(player.isConnected).toBe(true);
    expect(player.closest('[role="dialog"]')).toBeTruthy();
    fullscreen = null;
    fireEvent(document, new Event("fullscreenchange"));
    expect(document.querySelector(".workspace-root")?.getAttribute("data-viewport")).toBe("wide");
    expect(screen.getByTestId("workspace-video").closest(".workspace-context")).toBeTruthy();
  } finally {
    if (originalFullscreen) Object.defineProperty(document, "fullscreenElement", originalFullscreen);
    else Reflect.deleteProperty(document, "fullscreenElement");
  }
});
