// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  HistoryDetailV1,
  TaskSessionDetailViewV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { WorkspaceTaskContextPanel } from
  "../../src/renderer/src/features/workspace/WorkspaceTaskContextPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const SESSION_ID = `task_session_${"s".repeat(26)}` as const;
const PROJECT_ID = `project_${"p".repeat(26)}` as const;
const TASK_ID = "task_output" as const;
const SCOPE: WorkspaceFileScopeV1 = { kind: "project", project_id: PROJECT_ID };

function detail(revision = 1): TaskSessionDetailViewV1 {
  return {
    agent_attempt_ids: [],
    conversation: [],
    created_at: "2026-09-04T00:00:00.000Z",
    display_title: "视频任务",
    kind: "agent",
    output_policy: "project",
    phase: "idle",
    project_id: PROJECT_ID,
    revision,
    runs: [{
      artifact_available: true,
      ordinal: 1,
      selected: true,
      status: "completed",
      task_id: TASK_ID,
      updated_at: "2026-09-04T00:01:00.000Z",
    }],
    schema_version: 1,
    task_session_id: SESSION_ID,
    updated_at: "2026-09-04T00:01:00.000Z",
  };
}

function apiHarness(): OnePixApi {
  return {
    history: {
      get: vi.fn(async () => ({
        export_eligible: true,
        final_media: {
          url: `onepix-media://history_media_${"m".repeat(26)}/${"a".repeat(64)}.mp4`,
        },
        summary: { status: "completed", task_id: TASK_ID },
      } as unknown as HistoryDetailV1)),
    },
    project: {
      listFiles: vi.fn(async () => ({
        cursor: null,
        items: [],
        schema_version: 1,
        scope: SCOPE,
        scope_revision: 1,
      })),
      openFolder: vi.fn(async () => undefined),
      previewFile: vi.fn(),
      referenceFile: vi.fn(),
      referenceFileForAgent: vi.fn(),
    },
    task: {},
  } as unknown as OnePixApi;
}

function localized(element: React.ReactNode): React.JSX.Element {
  return (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      {element}
    </LocaleProvider>
  );
}

afterEach(() => cleanup());

describe("WorkspaceTaskContextPanel", () => {
  it("keeps files above task artifacts in the right context panel", async () => {
    const api = apiHarness();
    render(localized(
      <WorkspaceTaskContextPanel
        api={api}
        available
        detail={detail()}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={1}
      />,
    ));

    expect(screen.getByRole("heading", { name: "项目文件" })).toBeDefined();
    expect(screen.getByRole("region", { name: "生成产物" })).toBeDefined();
    expect(await screen.findByRole("combobox", { name: "选择生成版本" })).toBeDefined();
    expect(screen.getByLabelText("最终视频").tagName).toBe("VIDEO");
  });

  it("resizes the file and artifact areas with an accessible horizontal divider", async () => {
    const api = apiHarness();
    const { container } = render(localized(
      <WorkspaceTaskContextPanel
        api={api}
        available
        detail={detail()}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={1}
      />,
    ));
    const panel = container.querySelector<HTMLElement>(".workspace-task-context")!;
    Object.defineProperty(panel, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ height: 600, top: 0 }),
    });
    const separator = screen.getByRole("separator", { name: "调整文件与生成产物高度" });
    expect(separator.getAttribute("aria-valuenow")).toBe("50");

    fireEvent.pointerDown(separator, { clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(window, { clientY: 360, pointerId: 1 });
    fireEvent.pointerUp(window, { clientY: 360, pointerId: 1 });
    await waitFor(() => expect(separator.getAttribute("aria-valuenow")).toBe("60"));
    expect(panel.style.gridTemplateRows).toBe("60fr 9px 40fr");

    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(separator.getAttribute("aria-valuenow")).toBe("55");

    fireEvent.keyDown(separator, { key: "Home" });
    expect(separator.getAttribute("aria-valuenow")).toBe("25");
    expect(panel.style.gridTemplateRows).toBe("25fr 9px 75fr");

    fireEvent.keyDown(separator, { key: "End" });
    expect(separator.getAttribute("aria-valuenow")).toBe("75");
    expect(panel.style.gridTemplateRows).toBe("75fr 9px 25fr");

    fireEvent.doubleClick(separator);
    expect(separator.getAttribute("aria-valuenow")).toBe("50");
    expect(panel.style.gridTemplateRows).toBe("50fr 9px 50fr");
  });

  it("refreshes project files when the task session receives new output", async () => {
    const api = apiHarness();
    const output = {
      expandable: false,
      kind: "file" as const,
      label: "最新视频.mp4",
      media_type: "video/mp4",
      node_id: `project_node_${"v".repeat(26)}`,
      relative_path: "最新视频.mp4",
      schema_version: 1 as const,
      size: 128,
    };
    const listFiles = vi.mocked(api.project.listFiles);
    listFiles
      .mockResolvedValueOnce({
        cursor: null,
        items: [],
        schema_version: 1,
        scope: SCOPE,
        scope_revision: 1,
      })
      .mockResolvedValueOnce({
        cursor: null,
        items: [output],
        schema_version: 1,
        scope: SCOPE,
        scope_revision: 2,
      });
    const rendered = render(localized(
      <WorkspaceTaskContextPanel
        api={api}
        available
        detail={detail(1)}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={1}
      />,
    ));
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(1));

    rendered.rerender(localized(
      <WorkspaceTaskContextPanel
        api={api}
        available
        detail={detail(2)}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={1}
      />,
    ));

    expect(await screen.findByRole("button", { name: "最新视频.mp4" })).toBeDefined();
    expect(listFiles).toHaveBeenCalledTimes(2);
  });
});
