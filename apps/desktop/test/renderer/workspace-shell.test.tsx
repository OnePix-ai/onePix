// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { WorkspaceResizeHandle } from "../../src/renderer/src/features/workspace/WorkspaceResizeHandle.js";
import { WorkspaceShell } from "../../src/renderer/src/features/workspace/WorkspaceShell.js";
import {
  workspaceViewport,
  clampWorkspacePanelWidths,
  WORKSPACE_PANEL_DEFAULTS,
  type WorkspacePanel,
  type WorkspacePanelWidths,
  type WorkspaceViewport,
} from "../../src/renderer/src/features/workspace/workspace-state.js";

import { observeWorkspaceViewport } from "../../src/renderer/src/features/workspace/observe-workspace-viewport.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const rendererDirectory = join(testDirectory, "../../src/renderer/src");
const appCss = readFileSync(join(rendererDirectory, "app.css"), "utf8");

afterEach(() => {
  cleanup();
  document.body.classList.remove("workspace-is-resizing");
});

function ShellHarness({
  initialWidths = WORKSPACE_PANEL_DEFAULTS,
  initialContextCollapsed = false,
  taskStatus,
  viewport = "wide",
  viewportWidth = 1_280,
}: {
  readonly initialContextCollapsed?: boolean;
  readonly initialWidths?: WorkspacePanelWidths;
  readonly taskStatus?: React.ReactNode;
  readonly viewport?: WorkspaceViewport;
  readonly viewportWidth?: number;
}): React.JSX.Element {
  const [widths, setWidths] = useState(() =>
    clampWorkspacePanelWidths(initialWidths, viewportWidth)
  );
  const [contextCollapsed, setContextCollapsed] = useState(initialContextCollapsed);
  const [drawer, setDrawer] = useState<"files" | "projects">();
  const resize = (panel: WorkspacePanel, value: number): void => {
    setWidths((current) =>
      clampWorkspacePanelWidths(
        { ...current, [panel]: value },
        viewportWidth,
        panel,
      )
    );
  };
  return (
    <WorkspaceShell
      appLabel="onePix workbench"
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
      main={<div>Task form</div>}
      onContextExpand={() => {
        setContextCollapsed(false);
        resize("context", WORKSPACE_PANEL_DEFAULTS.context);
      }}
      onDrawerClose={() => setDrawer(undefined)}
      onOpenContext={() => setDrawer("files")}
      onOpenProjects={() => setDrawer("projects")}
      onPanelReset={() => {
        setWidths(clampWorkspacePanelWidths(WORKSPACE_PANEL_DEFAULTS, viewportWidth));
      }}
      onPanelResize={resize}
      onPanelResizeCommit={() => undefined}
      panelWidths={widths}
      sidebar={<div>Projects</div>}
      taskStatus={taskStatus}
      viewport={viewport}
      viewportWidth={viewportWidth}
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

describe("WorkspaceShell", () => {
  test("renders a full-height wide shell without a task status row by default", () => {
    render(<ShellHarness />);

    expect(screen.queryByRole("banner", { name: "Workspace header" })).toBeNull();
    expect(screen.queryByLabelText("Task resource status")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Project navigation" }).textContent)
      .toContain("Projects");
    expect(screen.getByRole("main", { name: "onePix workbench" }).textContent)
      .toContain("Task form");
    expect(screen.getByRole("complementary", { name: "Workspace context" }).textContent)
      .toContain("Project files");
    expect(screen.queryByRole("button", { name: "Open projects" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open files" })).toBeNull();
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

  test("collapses context to a 40px rail and expands it to the 260px default", () => {
    render(<ShellHarness initialWidths={{ context: 320, sidebar: 220 }} />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse context" }));
    const layout = document.querySelector<HTMLElement>(".workspace-layout");
    expect(layout?.style.getPropertyValue("--workspace-context-column-width"))
      .toBe("40px");
    expect(screen.queryByText("Project files")).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize context panel" })).toBeNull();
    expect(screen.getAllByRole("separator")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Expand context panel" }));
    expect(layout?.style.getPropertyValue("--workspace-context-column-width"))
      .toBe("260px");
    expect(screen.getByText("Project files")).toBeDefined();
    expect(screen.getByRole("separator", { name: "Resize context panel" })
      .getAttribute("aria-valuenow")).toBe("260");
  });

  test("renders exact localized separator names, orientation, values, and live bounds", () => {
    render(<ShellHarness />);

    const sidebar = screen.getByRole("separator", { name: "Resize project sidebar" });
    expect(sidebar.getAttribute("aria-orientation")).toBe("vertical");
    expect(sidebar.getAttribute("aria-valuemin")).toBe("184");
    expect(sidebar.getAttribute("aria-valuemax")).toBe("360");
    expect(sidebar.getAttribute("aria-valuenow")).toBe("220");
    expect(sidebar.getAttribute("tabindex")).toBe("0");

    const context = screen.getByRole("separator", { name: "Resize context panel" });
    expect(context.getAttribute("aria-orientation")).toBe("vertical");
    expect(context.getAttribute("aria-valuemin")).toBe("220");
    expect(context.getAttribute("aria-valuemax")).toBe("418");
    expect(context.getAttribute("aria-valuenow")).toBe("260");
  });

  test("drags the sidebar border with pointer capture outside the handle", () => {
    render(<ShellHarness />);
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    const capture = installPointerCapture(handle);

    fireEvent.pointerDown(handle, {
      button: 0,
      clientX: 220,
      pointerId: 7,
      pointerType: "mouse",
    });
    expect(capture.set).toHaveBeenCalledWith(7);
    expect(document.body.classList.contains("workspace-is-resizing")).toBe(true);

    fireEvent.pointerMove(window, { clientX: 260, pointerId: 7 });
    expect(handle.getAttribute("aria-valuenow")).toBe("260");
    expect(document.querySelector<HTMLElement>(".workspace-layout")?.style
      .getPropertyValue("--workspace-sidebar-width")).toBe("260px");

    fireEvent.pointerUp(window, { clientX: 260, pointerId: 7 });
    expect(capture.release).toHaveBeenCalledWith(7);
    expect(document.body.classList.contains("workspace-is-resizing")).toBe(false);
    fireEvent.pointerMove(window, { clientX: 320, pointerId: 7 });
    expect(handle.getAttribute("aria-valuenow")).toBe("260");
  });

  test("drags the right visual border with touch pointer semantics", () => {
    render(<ShellHarness />);
    const handle = screen.getByRole("separator", { name: "Resize context panel" });
    const capture = installPointerCapture(handle);

    fireEvent.pointerDown(handle, {
      button: 0,
      clientX: 1_020,
      pointerId: 11,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, { clientX: 980, pointerId: 11 });
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    expect(document.querySelector<HTMLElement>(".workspace-layout")?.style
      .getPropertyValue("--workspace-context-width")).toBe("300px");

    fireEvent.pointerCancel(window, { clientX: 980, pointerId: 11 });
    expect(capture.release).toHaveBeenCalledWith(11);
    fireEvent.pointerMove(window, { clientX: 900, pointerId: 11 });
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
  });

  test("cleans pointer listeners and capture on unmount", () => {
    const onChange = vi.fn();
    const rendered = render(
      <WorkspaceResizeHandle
        label="Resize project sidebar"
        max={360}
        min={184}
        onChange={onChange}
        onCommit={() => undefined}
        onReset={() => undefined}
        panel="sidebar"
        value={220}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    const capture = installPointerCapture(handle);
    fireEvent.pointerDown(handle, { button: 0, clientX: 220, pointerId: 9 });
    rendered.unmount();
    expect(capture.release).toHaveBeenCalledWith(9);
    fireEvent.pointerMove(window, { clientX: 280, pointerId: 9 });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.classList.contains("workspace-is-resizing")).toBe(false);
  });

  test("supports sidebar 8/32px arrows, Home, End, reset, and stable focus", () => {
    render(<ShellHarness />);
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    handle.focus();

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle.getAttribute("aria-valuenow")).toBe("228");
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("196");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(handle.getAttribute("aria-valuenow")).toBe("184");
    fireEvent.keyDown(handle, { key: "End" });
    expect(handle.getAttribute("aria-valuenow")).toBe("360");
    fireEvent.keyDown(handle, { key: "Enter" });
    expect(handle.getAttribute("aria-valuenow")).toBe("220");
    expect(screen.getByRole("separator", { name: "Resize context panel" })
      .getAttribute("aria-valuenow")).toBe("260");
    expect(document.activeElement).toBe(handle);
  });

  test("moves the context border in the arrow direction without inverted semantics", () => {
    render(<ShellHarness />);
    const handle = screen.getByRole("separator", { name: "Resize context panel" });
    handle.focus();

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle.getAttribute("aria-valuenow")).toBe("252");
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("284");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(handle.getAttribute("aria-valuenow")).toBe("418");
    fireEvent.keyDown(handle, { key: "End" });
    expect(handle.getAttribute("aria-valuenow")).toBe("220");
    expect(document.activeElement).toBe(handle);
  });

  test("exposes only the Files trigger and persistent project region in medium", () => {
    render(<ShellHarness viewport="medium" viewportWidth={900} />);
    expect(screen.getByRole("navigation", { name: "Project navigation" }))
      .toBeDefined();
    expect(screen.getByRole("main", { name: "onePix workbench" }))
      .toBeDefined();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open files" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Open projects" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open files" }));
    expect(screen.getByRole("dialog", { name: "Project files" }).textContent)
      .toContain("Project files");
  });

  test("exposes both drawer triggers and no invisible side regions in compact", () => {
    render(<ShellHarness viewport="compact" viewportWidth={390} />);
    expect(screen.queryByRole("navigation", { name: "Project navigation" })).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open projects" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Open files" })).toBeDefined();

    const projects = screen.getByRole("button", { name: "Open projects" });
    const files = screen.getByRole("button", { name: "Open files" });
    fireEvent.click(projects);
    const projectDrawer = screen.getByRole("dialog", { name: "Project navigation" });
    expect(projectDrawer.textContent).toContain("Projects");
    fireEvent.click(files);
    expect(screen.queryByRole("dialog", { name: "Project navigation" })).toBeNull();
    const fileDrawer = screen.getByRole("dialog", { name: "Project files" });
    expect(fileDrawer.textContent).toContain("Project files");
    fireEvent.keyDown(fileDrawer, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(files);
  });

  test("defines scroll ownership, bounded columns, actual border handles, and no page overflow", () => {
    expect(appCss).toMatch(
      /\.workspace-layout\s*\{[^}]*grid-template-columns:\s*var\(--workspace-sidebar-width, 220px\) minmax\(640px, 1fr\) var\(--workspace-context-column-width, 260px\)/s,
    );
    expect(appCss).toMatch(/\.workspace-layout\s*\{[^}]*height:\s*100%/s);
    expect(appCss).toMatch(/\.workspace-context-rail\s*\{[^}]*width:\s*40px/s);
    for (const className of [
      "workspace-sidebar",
      "workspace-main",
      "workspace-context",
      "project-scroll-region",
    ]) {
      expect(appCss).toMatch(
        new RegExp(`\\.${className}\\s*\\{[^}]*min-height:\\s*0[^}]*overflow:\\s*auto`, "s"),
      );
    }
    expect(appCss).toMatch(/body\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-root\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-drawer-panel\s*\{[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.workspace-drawer-panel--left\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.workspace-drawer-panel--left \.workspace-drawer-content\s*\{[^}]*height:\s*100%/s);
    expect(appCss).toMatch(/\.workspace-resize-handle--sidebar\s*\{[^}]*var\(--workspace-sidebar-width\)/s);
    expect(appCss).toMatch(/\.workspace-resize-handle--context\s*\{[^}]*var\(--workspace-context-width\)/s);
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

  test("publishes live pointer changes but commits only the final resize value", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <WorkspaceResizeHandle
        label="Resize project sidebar"
        max={360}
        min={184}
        onChange={onChange}
        onCommit={onCommit}
        onReset={() => undefined}
        panel="sidebar"
        value={220}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    installPointerCapture(handle);

    fireEvent.pointerDown(handle, { button: 0, clientX: 220, pointerId: 13 });
    fireEvent.pointerMove(window, { clientX: 240, pointerId: 13 });
    fireEvent.pointerMove(window, { clientX: 270, pointerId: 13 });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.pointerUp(window, { clientX: 270, pointerId: 13 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(270);
  });

  test("commits each keyboard resize exactly once", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <WorkspaceResizeHandle
        label="Resize context panel"
        max={480}
        min={220}
        onChange={onChange}
        onCommit={onCommit}
        onReset={() => undefined}
        panel="context"
        value={260}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize context panel" });

    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(onChange).toHaveBeenCalledWith(292);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(292);
  });

  test("does not change or commit panel widths while settings are unavailable", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <WorkspaceResizeHandle
        disabled
        label="Resize project sidebar"
        max={360}
        min={184}
        onChange={onChange}
        onCommit={onCommit}
        onReset={() => undefined}
        panel="sidebar"
        value={220}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    expect(handle.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.pointerDown(handle, { button: 0, clientX: 220, pointerId: 21 });
    fireEvent.pointerMove(window, { clientX: 280, pointerId: 21 });
    fireEvent.pointerUp(window, { clientX: 280, pointerId: 21 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  test("cleans a cancelled pointer drag without persisting its transient value", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <WorkspaceResizeHandle
        label="Resize project sidebar"
        max={360}
        min={184}
        onChange={onChange}
        onCommit={onCommit}
        onReset={() => undefined}
        panel="sidebar"
        value={220}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize project sidebar" });
    installPointerCapture(handle);
    fireEvent.pointerDown(handle, { button: 0, clientX: 220, pointerId: 22 });
    fireEvent.pointerMove(window, { clientX: 250, pointerId: 22 });
    fireEvent.pointerCancel(window, { clientX: 250, pointerId: 22 });
    expect(onChange).toHaveBeenCalledWith(250);
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.body.classList.contains("workspace-is-resizing")).toBe(false);
  });
});

function FullscreenViewportHarness(): React.JSX.Element {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => observeWorkspaceViewport(setWidth), []);
  return <ShellHarness viewport={workspaceViewport(width)} viewportWidth={width} />;
}
test("retains the fullscreen player when native resize crosses the drawer breakpoint", () => {
  const originalWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const originalFullscreen = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
  let fullscreen: Element | null = null;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
  try {
    render(<FullscreenViewportHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open files" }));
    const player = screen.getByTestId("workspace-video"); fullscreen = player;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
    fireEvent(window, new Event("resize"));
    expect(screen.getByTestId("workspace-video")).toBe(player);
    expect(player.isConnected).toBe(true);
    fullscreen = null; fireEvent(document, new Event("fullscreenchange"));
    expect(document.querySelector(".workspace-root")?.getAttribute("data-viewport")).toBe("wide");
  } finally {
    cleanup();
    if (originalWidth) Object.defineProperty(window, "innerWidth", originalWidth);
    else Reflect.deleteProperty(window, "innerWidth");
    if (originalFullscreen) Object.defineProperty(document, "fullscreenElement", originalFullscreen);
    else Reflect.deleteProperty(document, "fullscreenElement");
  }
});
