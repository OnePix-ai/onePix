// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AgentDocumentViewV1,
  ProjectFileNodeV1,
  ProjectFilePreviewV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import type { ResourceRef, TaskId } from "@onepix/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import type { TaskFileReferenceTarget } from
  "../../src/renderer/src/features/tasks/task-file-reference.js";
import { WorkspaceContextPanel } from
  "../../src/renderer/src/features/workspace/WorkspaceContextPanel.js";
import { LocaleProvider } from
  "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT_ID = `project_${"a".repeat(26)}`;
const SCOPE: WorkspaceFileScopeV1 = Object.freeze({
  kind: "project",
  project_id: PROJECT_ID,
});
const TASK_ID = "task_context_prepared" as TaskId;
const DIGEST = "d".repeat(64);

function node(
  sequence: string,
  label: string,
  mediaType?: string,
): ProjectFileNodeV1 {
  return {
    expandable: false,
    kind: "file",
    label,
    ...(mediaType === undefined ? {} : { media_type: mediaType }),
    node_id: `project_node_${sequence.repeat(26).slice(0, 26)}`,
    relative_path: `素材/${label}`,
    schema_version: 1,
    size: 128,
  };
}

function resource(): ResourceRef {
  return {
    digest: DIGEST,
    id: `res_${"r".repeat(26)}`,
    schema_version: 1,
    task_id: TASK_ID,
  } as ResourceRef;
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function apiHarness(preview: ProjectFilePreviewV1 = {
  kind: "text",
  label: "说明.txt",
  node_id: `project_node_${"t".repeat(26)}`,
  schema_version: 1,
  text: "<script>不会被执行</script>",
}) {
  const project = {
    listFiles: vi.fn<OnePixApi["project"]["listFiles"]>(async () => ({
      cursor: null,
      items: [],
      schema_version: 1,
      scope: SCOPE,
      scope_revision: 7,
    })),
    openFolder: vi.fn<OnePixApi["project"]["openFolder"]>(async () => undefined),
    previewFile: vi.fn<OnePixApi["project"]["previewFile"]>(async () => preview),
    referenceFile: vi.fn<OnePixApi["project"]["referenceFile"]>(async () => ({
      display_name: "参考图.png",
      resource: resource(),
    })),
    referenceFileForAgent:
      vi.fn<OnePixApi["project"]["referenceFileForAgent"]>(async () => ({
        display_label: "创作说明.md",
        document_id: "document-context",
        scope: { id: PROJECT_ID, kind: "project" },
        source_sha256: DIGEST,
      })),
  } as Pick<OnePixApi["project"],
    "listFiles" | "openFolder" | "previewFile" | "referenceFile" |
    "referenceFileForAgent">;
  return { project };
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

function renderPanel(options: {
  readonly api?: ReturnType<typeof apiHarness>["project"];
  readonly onCollapse?: () => void;
  readonly scope?: WorkspaceFileScopeV1;
  readonly target?: TaskFileReferenceTarget;
} = {}) {
  const api = options.api ?? apiHarness().project;
  const scope = options.scope ?? SCOPE;
  return {
    api,
    ...render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        onCollapse={options.onCollapse ?? (() => undefined)}
        referenceTarget={options.target}
        scope={scope}
        scopeRevision={7}
      />,
    )),
  };
}

afterEach(() => cleanup());

describe("WorkspaceContextPanel", () => {
  it("shows project/global titles and keeps icon-only FolderOpen before collapse", async () => {
    const project = apiHarness().project;
    const onCollapse = vi.fn();
    const { rerender } = renderPanel({ api: project, onCollapse });
    const heading = screen.getByRole("heading", { name: "项目文件" });
    const actions = heading.parentElement?.querySelector(".context-panel-actions");
    expect(actions).toBeDefined();
    const buttons = within(actions as HTMLElement).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label")))
      .toEqual(["打开项目文件夹", "收起文件面板"]);
    expect(buttons[0]?.childElementCount).toBe(1);
    expect(buttons[0]?.textContent).toBe("");
    await userEvent.click(buttons[0]!);
    expect(project.openFolder).toHaveBeenCalledWith(SCOPE);
    await userEvent.click(buttons[1]!);
    expect(onCollapse).toHaveBeenCalledTimes(1);

    const globalScope: WorkspaceFileScopeV1 = Object.freeze({ kind: "global" });
    rerender(localized(
      <WorkspaceContextPanel
        api={project}
        available
        onCollapse={() => undefined}
        scope={globalScope}
        scopeRevision={2}
      />,
    ));
    expect(screen.getByRole("heading", { name: "全局文件" })).toBeDefined();
    expect(screen.getByRole("button", { name: "打开全局文件夹" })).toBeDefined();
  });

  it("renders text as text content, returned media URLs only, unsupported and closed errors", async () => {
    const textNode = node("t", "说明.txt");
    const textApi = apiHarness({
      kind: "text",
      label: textNode.label,
      node_id: textNode.node_id,
      schema_version: 1,
      text: "<script>不会被执行</script>",
    }).project;
    const { rerender } = renderPanel({ api: textApi });
    rerender(localized(
      <WorkspaceContextPanel
        api={textApi}
        available
        initialSelection={textNode}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    const pre = await screen.findByText("<script>不会被执行</script>");
    expect(pre.tagName).toBe("PRE");
    expect(pre.querySelector("script")).toBeNull();

    const mediaNode = node("m", "参考图.png", "image/png");
    const mediaUrl = `onepix-project://project_preview_${"p".repeat(26)}/${DIGEST}.png`;
    const mediaApi = apiHarness({
      digest: DIGEST,
      expires_at: "2099-01-01T00:00:00.000Z",
      kind: "media",
      label: mediaNode.label,
      media_type: "image/png",
      node_id: mediaNode.node_id,
      preview_id: `project_preview_${"p".repeat(26)}`,
      schema_version: 1,
      size: 128,
      url: mediaUrl,
    }).project;
    rerender(localized(
      <WorkspaceContextPanel
        api={mediaApi}
        available
        initialSelection={mediaNode}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    expect((await screen.findByRole("img", { name: "参考图.png" }))
      .getAttribute("src")).toBe(mediaUrl);

    const unsupportedApi = apiHarness({
      kind: "unsupported",
      label: textNode.label,
      node_id: textNode.node_id,
      schema_version: 1,
    }).project;
    rerender(localized(
      <WorkspaceContextPanel
        api={unsupportedApi}
        available
        initialSelection={textNode}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    expect(await screen.findByText("暂不支持预览")).toBeDefined();

    vi.mocked(unsupportedApi.previewFile).mockRejectedValueOnce(new Error("closed"));
    rerender(localized(
      <WorkspaceContextPanel
        api={unsupportedApi}
        available
        initialSelection={node("e", "失败.txt")}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    expect((await screen.findByRole("alert")).textContent).toContain("文件预览失败");
  });

  it("requires a prepared compatible direct target and references exactly once", async () => {
    const receive = vi.fn();
    const target: TaskFileReferenceTarget = {
      accepts: (mediaType) => mediaType.startsWith("image/"),
      kind: "direct",
      receive,
      taskId: TASK_ID,
    };
    const api = apiHarness().project;
    const compatible = node("i", "参考图.png", "image/png");
    render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={compatible}
        onCollapse={() => undefined}
        referenceTarget={target}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));

    const reference = await screen.findByRole("button", { name: "引用到当前任务" });
    expect((reference as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(reference);
    await waitFor(() => {
      expect(api.referenceFile).toHaveBeenCalledTimes(1);
      expect(api.referenceFile).toHaveBeenCalledWith(SCOPE, compatible.node_id, TASK_ID);
      expect(receive).toHaveBeenCalledWith({
        displayName: "参考图.png",
        mediaType: "image/png",
        resource: expect.objectContaining({ task_id: TASK_ID }),
      });
    });

    cleanup();
    render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={node("v", "参考视频.mp4", "video/mp4")}
        onCollapse={() => undefined}
        referenceTarget={target}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    expect((await screen.findByRole("button", { name: "引用到当前任务" }) as HTMLButtonElement)
      .disabled).toBe(true);
    expect(api.referenceFile).toHaveBeenCalledTimes(1);
  });

  it("adds an explicitly referenced project document to the visible Agent context target", async () => {
    const receive = vi.fn<(document: AgentDocumentViewV1) => void>();
    const target: TaskFileReferenceTarget = { kind: "agent", receive };
    const api = apiHarness().project;
    const documentNode = node("d", "创作说明.md");
    render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={documentNode}
        onCollapse={() => undefined}
        referenceTarget={target}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));

    await userEvent.click(await screen.findByRole("button", { name: "引用到 Agent 上下文" }));
    await waitFor(() => {
      expect(api.referenceFileForAgent).toHaveBeenCalledWith(SCOPE, documentNode.node_id);
      expect(receive).toHaveBeenCalledWith(expect.objectContaining({
        display_label: "创作说明.md",
        document_id: "document-context",
      }));
    });
  });

  it("does not offer an Agent context reference for unsupported video files", async () => {
    const receive = vi.fn<(document: AgentDocumentViewV1) => void>();
    const target: TaskFileReferenceTarget = { kind: "agent", receive };
    const api = apiHarness().project;
    const videoNode = node("v", "参考视频.mp4", "video/mp4");
    render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={videoNode}
        onCollapse={() => undefined}
        referenceTarget={target}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));

    const reference = await screen.findByRole("button", { name: "引用到 Agent 上下文" });
    expect((reference as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(reference);
    expect(api.referenceFileForAgent).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  });

  it("discards a reference completion after the active task target changes", async () => {
    const pending = deferred<Awaited<ReturnType<OnePixApi["project"]["referenceFile"]>>>();
    const api = apiHarness().project;
    vi.mocked(api.referenceFile).mockReturnValueOnce(pending.promise);
    const oldReceive = vi.fn();
    const nextReceive = vi.fn();
    const compatible = node("s", "参考图.png", "image/png");
    const rendered = render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={compatible}
        onCollapse={() => undefined}
        referenceTarget={{
          accepts: () => true,
          kind: "direct",
          receive: oldReceive,
          taskId: TASK_ID,
        }}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));

    await userEvent.click(await screen.findByRole("button", { name: "引用到当前任务" }));
    rendered.rerender(localized(
      <WorkspaceContextPanel
        api={api}
        available
        initialSelection={compatible}
        onCollapse={() => undefined}
        referenceTarget={{
          accepts: () => true,
          kind: "direct",
          receive: nextReceive,
          taskId: "task_context_next",
        }}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    await act(async () => pending.resolve({
      display_name: "参考图.png",
      resource: resource(),
    }));

    expect(oldReceive).not.toHaveBeenCalled();
    expect(nextReceive).not.toHaveBeenCalled();
  });

  it("keeps an unavailable project closed without listing or referencing", async () => {
    const api = apiHarness().project;
    render(localized(
      <WorkspaceContextPanel
        api={api}
        available={false}
        onCollapse={() => undefined}
        scope={SCOPE}
        scopeRevision={7}
      />,
    ));
    expect(screen.getByText("目录不可用")).toBeDefined();
    expect(api.listFiles).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "打开项目文件夹" }) as HTMLButtonElement)
      .disabled).toBe(true);
  });
});
