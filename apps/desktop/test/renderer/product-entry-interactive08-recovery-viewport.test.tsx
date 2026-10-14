// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HistoryDetailV1, TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../src/preload/api.js";
import { WorkspaceShell } from "../../src/renderer/src/features/workspace/WorkspaceShell.js";
import { WorkspaceTaskContextPanel } from "../../src/renderer/src/features/workspace/WorkspaceTaskContextPanel.js";
import { initialWorkspaceState, reduceWorkspaceState } from "../../src/renderer/src/features/workspace/workspace-state.js";

const bytes = readFileSync(resolve("tests/fixtures/product-entry/interactive08-recovery-viewport.json"));
const original = JSON.parse(bytes.toString());
const detail = original.restart_event.detail as TaskSessionDetailViewV1;
const history = original.history_response.response.value as HistoryDetailV1;
const { readJsonl } = createRequire(import.meta.url)(resolve("tests/e2e/fixtures/product-entry-jsonl.cjs")) as { readJsonl(path: string): string };

beforeEach(() => {
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("45f9817d5e91e2382dddff5ccd3c183bf92ffb470ad4afda50b3c160ae08be65");
  if (process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1") {
    for (const source of original.provenance) {
      const raw = readFileSync(source.path);
      expect(raw.length).toBe(source.bytes);
      expect(statSync(source.path).mode & 0o777).toBe(source.mode);
      expect(createHash("sha256").update(raw).digest("hex")).toBe(source.sha256);
    }
    const ipc = readJsonl(`${original.original_root}/ipc.jsonl`).trim().split("\n").map(line => JSON.parse(line));
    expect(ipc.find(row => row.event === "response" && row.id === original.history_response.id)).toEqual(original.history_response);
    const utility = readFileSync(original.provenance[2].path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(utility.find(row => row.type === "task-session.detail" && row.timestamp === original.restart_event.timestamp)).toEqual(original.restart_event);
  }
  expect(original.geometry).toMatchObject({ innerWidth: 860, clientWidth: 860, viewport: { width: 860, height: 800 } });
  expect(original.checkpoint.run.value.status).toBe("running");
  expect(history.summary.task_id).toBe(original.checkpoint.run.value.task_id);
  expect(history.summary.status).toBe("running");
  expect(detail.runs).toHaveLength(1);
  expect(detail.runs[0]).toMatchObject({ task_id: history.summary.task_id, status: "running", selected: true });
});
afterEach(cleanup);

function harness(initialWidth = 1280) {
  const resume = vi.fn(async () => undefined);
  const api = {
    history: { get: vi.fn(async () => history) },
    task: { resume },
    project: {
      listFiles: vi.fn(async () => ({ cursor: null, items: [], schema_version: 1, scope: { kind: "global" }, scope_revision: 1 })),
      openFolder: vi.fn(async () => undefined),
      previewFile: vi.fn(), referenceFile: vi.fn(), referenceFileForAgent: vi.fn(),
    },
  } as unknown as OnePixApi;
  let resize = (_width: number): void => { throw Error("renderer_not_mounted"); };
  function Harness() {
    const [width, setWidth] = useState(initialWidth);
    const [workspace, setWorkspace] = useState(() => initialWorkspaceState({ viewportWidth: initialWidth }));
    resize = next => {
      setWidth(next);
      setWorkspace(current => reduceWorkspaceState(current, { type: "panels.viewport-resized", viewport_width: next }));
    };
    return <WorkspaceShell appLabel="onePix workbench" sidebar={<div>Projects</div>} main={<div>Original conversation</div>}
      context={<WorkspaceTaskContextPanel api={api} available detail={detail} scope={{ kind: "global" }} onCollapse={() => undefined} />}
      contextCollapsed={workspace.contextCollapsed} contextOpenLabel="Open files" drawer={workspace.drawer}
      onContextExpand={() => undefined} onDrawerClose={() => setWorkspace(current => reduceWorkspaceState(current, { type: "drawer.close" }))}
      onOpenContext={() => setWorkspace(current => reduceWorkspaceState(current, { type: "drawer.open", drawer: "files" }))}
      onOpenProjects={() => undefined} onPanelReset={() => undefined} onPanelResize={() => undefined} onPanelResizeCommit={() => undefined}
      panelWidths={workspace.panelWidths} viewport={workspace.viewport} viewportWidth={width} />;
  }
  render(<Harness />);
  return { api, resume, setViewportSize: async ({ width }: { width: number; height: number }) => { await act(async () => resize(width)); } };
}

it.each(["quick-form", "plan-revised", "rough-cut-maintenance", "quick-completed", "completed-conversation"])("the actual %s screenshot cleanup restores the original operation viewport", async name => {
  const page = harness();
  await screen.findByRole("button", { name: "Check task recovery" });
  const observedWidths: number[] = [];
  const snapshot = async (_name: string, width: number) => {
    observedWidths.push(width);
    await page.setViewportSize({ width, height: 800 });
  };
  // Execute only the original spec's viewport segment against the real shell.
  // No creation command, crash, generation, native work or recovery is executed.
  const source = readFileSync(resolve("tests/e2e/product-entry-quick.electron.spec.ts"), "utf8");
  const start = source.indexOf(`for(const width of [1280,860])await snapshot("${name}",width);`);
  expect(start).toBeGreaterThan(0);
  const segment = source.slice(start).match(/^for\(const width of \[1280,860\]\)await snapshot\("[a-z-]+",width\);(?:\s*await page\.setViewportSize\(\{width:1280,height:800\}\);)?/);
  expect(segment).not.toBeNull();
  const runViewportSegment = new Function("snapshot", "page", `return (async () => {${segment![0]}})();`);
  await runViewportSegment(snapshot, page);
  expect(observedWidths).toEqual([1280, 860]);
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Check task recovery" }).disabled).toBe(false));
  expect(page.resume).not.toHaveBeenCalled();
});

it("the actual 860px layout exposes recovery through the existing Open files drawer", async () => {
  const page = harness(860);
  expect(screen.queryByRole("button", { name: "Check task recovery" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Generated output" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open files" }));
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Check task recovery" });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(screen.getByRole("region", { name: "Generated output" })).toBeDefined();
  expect(page.resume).not.toHaveBeenCalled();
});

it("the actual 1280px layout keeps the same recovery control in its permanent context", async () => {
  const page = harness();
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Check task recovery" });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "Open files" })).toBeNull();
  expect(screen.getByRole("region", { name: "Generated output" })).toBeDefined();
  expect(page.resume).not.toHaveBeenCalled();
});
