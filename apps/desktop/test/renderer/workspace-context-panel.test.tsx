import { workspaceOperationEvidenceFixture } from "../../../../tests/support/workspace-operation-evidence-fixture.js";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { FocusDrawer } from "../../src/renderer/src/features/workspace/FocusDrawer.js";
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

it("references a selected directory into durable creation without treating it as a file preview",async()=>{
 const directory:ProjectFileNodeV1={schema_version:1,node_id:`project_node_${"d".repeat(26)}`,relative_path:"素材",label:"素材",kind:"directory",expandable:true};
 const reference={schema_version:1 as const,id:`agent_file_${"d".repeat(32)}`,digest:DIGEST,display_name:"素材",kind:"directory" as const,scope:SCOPE};
 const captureFileForCreation=vi.fn(async()=>reference),receive=vi.fn(),api={...apiHarness().project,captureFileForCreation};
 render(localized(<WorkspaceContextPanel api={api} available initialSelection={directory} onCollapse={()=>{}} referenceTarget={{kind:"creation",scope:SCOPE,receive}} scope={SCOPE}/>));
 await userEvent.click(await screen.findByRole("button",{name:"引用到当前任务"}));
 await waitFor(()=>expect(receive).toHaveBeenCalledWith(reference));
 expect(captureFileForCreation).toHaveBeenCalledWith(SCOPE,directory.node_id,undefined);
 expect(screen.getByRole("button",{name:"文件预览"})).toHaveProperty("disabled",true);
});

it("references the selected workspace root using the native root selection contract",async()=>{
 const reference={schema_version:1 as const,id:`agent_file_${"e".repeat(32)}`,digest:DIGEST,display_name:"workspace",kind:"directory" as const,scope:SCOPE};
 const captureFileForCreation=vi.fn(async()=>reference),receive=vi.fn(),api={...apiHarness().project,captureFileForCreation};
 render(localized(<WorkspaceContextPanel api={api} available onCollapse={()=>{}} referenceTarget={{kind:"creation",scope:SCOPE,receive}} scope={SCOPE}/>));
 await userEvent.click(await screen.findByRole("button",{name:"项目目录"}));
 await userEvent.click(screen.getByRole("button",{name:"引用到当前任务"}));
 await waitFor(()=>expect(receive).toHaveBeenCalledWith(reference));
 expect(captureFileForCreation).toHaveBeenCalledWith(SCOPE,null,undefined);
});

function renderPanel(options: {
  readonly api?: ReturnType<typeof apiHarness>["project"];
  readonly onCollapse?: () => void;
  readonly scope?: WorkspaceFileScopeV1;
  readonly target?: TaskFileReferenceTarget;
  readonly selected?: ProjectFileNodeV1;
} = {}) {
  const api = options.api ?? apiHarness().project;
  const scope = options.scope ?? SCOPE;
  return {
    api,
    ...render(localized(
      <WorkspaceContextPanel
        api={api}
        available
        {...(options.selected ? { initialSelection: options.selected } : {})}
        onCollapse={options.onCollapse ?? (() => undefined)}
        referenceTarget={options.target}
        scope={scope}
        scopeRevision={7}
      />,
    )),
  };
}

afterEach(() => cleanup());

it("captures an exact media source for the current durable Agent receiver",async()=>{
  const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:DIGEST,display_name:"参考.mp4",kind:"video" as const,scope:{kind:"project" as const,project_id:PROJECT_ID}};
  const captureFileForCreation=vi.fn(async()=>reference),receive=vi.fn();
  const api={...apiHarness().project,captureFileForCreation};
  renderPanel({api,selected:node("v","参考.mp4","video/mp4"),target:{kind:"creation",scope:reference.scope,taskSessionId:"task_session_current",receive}});
  const button=screen.getByRole("button",{name:"引用到当前任务"});
  expect(button).toHaveProperty("disabled",false);
  await userEvent.click(button);
  await waitFor(()=>expect(receive).toHaveBeenCalledWith(reference));
  expect(captureFileForCreation).toHaveBeenCalledWith(SCOPE,node("v","参考.mp4","video/mp4").node_id,"task_session_current");
});

it("discards a late native file capture when its durable task receiver changes",async()=>{
  const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:DIGEST,display_name:"剧本.md",kind:"text" as const,scope:{kind:"project" as const,project_id:PROJECT_ID}};
  const pending=deferred<typeof reference>(),captureFileForCreation=vi.fn(()=>pending.promise),oldReceive=vi.fn(),nextReceive=vi.fn();
  const api={...apiHarness().project,captureFileForCreation},selected=node("t","剧本.md");
  const panel=(taskSessionId:string,receive:typeof oldReceive)=>localized(<WorkspaceContextPanel api={api} available initialSelection={selected} onCollapse={()=>undefined} scope={SCOPE} referenceTarget={{kind:"creation",scope:reference.scope,taskSessionId,receive}}/>);
  const rendered=render(panel("task_session_first",oldReceive));
  await userEvent.click(screen.getByRole("button",{name:"引用到当前任务"}));
  rendered.rerender(panel("task_session_second",nextReceive));
  await act(async()=>pending.resolve(reference));
  expect(oldReceive).not.toHaveBeenCalled();expect(nextReceive).not.toHaveBeenCalled();
});

it("edits row permissions independently and resets inherited child overrides before lazy expansion", async () => {
  const folder = { ...node("d", "素材"), kind: "directory" as const, expandable: true, relative_path: "素材" };
  const child = node("f", "说明.txt");
  const initial = { schema_version: 1 as const, root_id: "root_project", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: [] as string[], revoked: false, revision: 0,
    path_permissions: [{ schema_version: 1 as const, path: child.relative_path, read: true, write: true }] };
  let current: import("@onepix/contracts").WorkspaceGrantViewV1 = initial;
  const api = { ...apiHarness().project, getWorkspaceGrant: async () => current,
    updateWorkspaceGrant: vi.fn<NonNullable<OnePixApi["project"]["updateWorkspaceGrant"]>>(async (_id, revision, writable_prefixes, revoked, source_read_revoked, path_permissions) => {
      current = { ...current, revision: revision + 1, writable_prefixes, revoked, ...(source_read_revoked === undefined ? {} : { source_read_revoked }), ...(path_permissions === undefined ? {} : { path_permissions }) }; return current;
    }) };
  vi.mocked(api.listFiles).mockImplementation(async (_scope, parent) => ({ schema_version: 1, scope: SCOPE, scope_revision: 7, cursor: null, items: parent === null ? [folder] : [child] }));
  render(localized(<WorkspaceContextPanel api={api} available onCollapse={() => undefined} scope={SCOPE} taskSessionId="task_session_acl" />));
  const read = await screen.findByRole("checkbox", { name: "读取 素材" });
  expect(read).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "写入 素材" })).toHaveProperty("checked", false);
  await userEvent.click(read);
  await waitFor(() => expect(read).toHaveProperty("checked", false));
  expect(current.path_permissions).toEqual([{ schema_version: 1, path: "素材", read: false }, { schema_version: 1, path: "素材/说明.txt", write: true }]);
  expect(screen.getByRole("button", { name: "素材" }).getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(screen.getByRole("button", { name: "素材" }));
  expect(await screen.findByRole("checkbox", { name: "读取 素材/说明.txt" })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: "写入 素材/说明.txt" })).toHaveProperty("checked", true);
  await userEvent.click(screen.getByRole("checkbox", { name: "读取 素材/说明.txt" }));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "读取 素材/说明.txt" })).toHaveProperty("checked", true));
  expect(read).toHaveProperty("checked", false);
  expect(screen.queryByText("允许 Agent 读取工作区来源")).toBeNull();
  expect(screen.queryByRole("button", { name: "允许 Agent 修改所选文件或目录" })).toBeNull();
  expect(screen.queryByRole("button", { name: "撤销额外文件授权" })).toBeNull();
});

describe("WorkspaceContextPanel", () => {
  it.each([
    { ...node("d", "素材", "image/png"), kind: "directory" as const, expandable: true },
    node("p", "资料.pdf"),
    node("a", "存档.zip"),
    node("g", "动图.gif", "image/gif"),
    node("h", ".png", "image/png"),
    { ...node("z", "空图.png", "image/png"), size: 0 },
    { ...node("l", "大图.png", "image/png"), size: 21 * 1024 * 1024 },
    { ...node("l", "大视频.mp4", "video/mp4"), size: 129 * 1024 * 1024 },
    { ...node("l", "长文.txt"), size: 65_537 },
  ])("does not probe unsupported tree selections: $label", async (selected) => {
    const target: TaskFileReferenceTarget = { accepts: () => true, kind: "direct", receive: vi.fn(), taskId: TASK_ID };
    const { api } = renderPanel({ selected, target });
    const preview = screen.getByRole("button", { name: "文件预览" });
    expect(preview).toHaveProperty("disabled", true);
    await userEvent.click(preview);
    expect(api.previewFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("暂不支持预览")).toBeNull();
    if (selected.kind === "directory") {
      expect(screen.getByRole("button", { name: "引用到当前任务" })).toHaveProperty("disabled", true);
    }
  });

  it("closes pending previews without reopening on late completion, and restores toolbar focus", async () => {
    const selected = node("t", "说明.txt");
    const pending = deferred<ProjectFilePreviewV1>();
    const api = apiHarness().project;
    vi.mocked(api.previewFile).mockReturnValueOnce(pending.promise);
    renderPanel({ api, selected });
    const preview = screen.getByRole("button", { name: "文件预览" });
    await userEvent.click(preview);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("status").textContent).toContain("正在加载预览");
    await userEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(document.activeElement).toBe(preview);
    await act(async () => pending.resolve({ kind: "text", label: selected.label, node_id: selected.node_id, schema_version: 1, text: "过期内容" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("过期内容")).toBeNull();
    await userEvent.click(preview);
    expect(await screen.findByText("<script>不会被执行</script>")).toBeDefined();
    expect(api.previewFile).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("discards a pending preview after selection or scope changes", async () => {
    const pending = deferred<ProjectFilePreviewV1>();
    const api = apiHarness().project;
    vi.mocked(api.previewFile).mockReturnValueOnce(pending.promise);
    const old = node("o", "旧文件.txt");
    const { rerender } = renderPanel({ api, selected: old });
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    rerender(localized(<WorkspaceContextPanel api={api} available initialSelection={node("n", "新文件.txt")} onCollapse={() => undefined} scope={{ kind: "global" }} />));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    await screen.findByText("<script>不会被执行</script>");
    await act(async () => pending.resolve({ kind: "text", label: old.label, node_id: old.node_id, schema_version: 1, text: "旧范围内容" }));
    expect(screen.queryByText("旧范围内容")).toBeNull();
    expect(api.previewFile).toHaveBeenLastCalledWith({ kind: "global" }, node("n", "新文件.txt").node_id);
  });

  it("plays video only inside the modal and handles Escape without closing its parent drawer", async () => {
    const selected = node("v", "片段.mp4", "video/mp4");
    const url = `onepix-project://project_preview_${"p".repeat(26)}/${DIGEST}.mp4`;
    const api = apiHarness({ kind: "media", label: selected.label, node_id: selected.node_id, schema_version: 1, size: 128, digest: DIGEST, preview_id: `project_preview_${"p".repeat(26)}`, expires_at: "2099-01-01T00:00:00.000Z", media_type: "video/mp4", url }).project;
    const onClose = vi.fn();
    render(localized(<FocusDrawer label="文件抽屉" onClose={onClose} open restoreFocusRef={{ current: null }} side="right">
      <WorkspaceContextPanel api={api} available initialSelection={selected} onCollapse={() => undefined} scope={SCOPE} />
    </FocusDrawer>));
    expect(document.querySelector("video")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    const video = await screen.findByLabelText("片段.mp4", { selector: "video" });
    expect(video.tagName).toBe("VIDEO");
    expect(video.getAttribute("src")).toBe(url);
    expect(video.hasAttribute("autoplay")).toBe(false);
    expect(video.hasAttribute("disablepictureinpicture")).toBe(true);
    expect(video.closest("dialog")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(document.querySelector("video")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "文件抽屉" })).toBeDefined();
  });

  it("keeps a pending reference independent of preview and does not duplicate the import", async () => {
    const pending = deferred<Awaited<ReturnType<OnePixApi["project"]["referenceFile"]>>>();
    const api = apiHarness().project;
    vi.mocked(api.referenceFile).mockReturnValueOnce(pending.promise);
    const receive = vi.fn();
    renderPanel({ api, selected: node("i", "参考图.png", "image/png"), target: { accepts: () => true, kind: "direct", receive, taskId: TASK_ID } });
    const reference = screen.getByRole("button", { name: "引用到当前任务" });
    await userEvent.click(reference);
    expect(api.previewFile).not.toHaveBeenCalled();
    expect(reference).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(reference).toHaveProperty("disabled", true);
    await userEvent.click(reference);
    expect(api.referenceFile).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ display_name: "参考图.png", resource: resource() }));
    expect(receive).toHaveBeenCalledTimes(1);
    expect(reference).toHaveProperty("disabled", false);
  });

  it("refreshes an expired preview token and retries a media decoding failure inside the dialog", async () => {
    const selected = node("i", "参考图.PNG", "image/png");
    const media = { kind: "media" as const, label: selected.label, node_id: selected.node_id, schema_version: 1 as const, size: 128, digest: DIGEST, preview_id: `project_preview_${"p".repeat(26)}`, expires_at: "2000-01-01T00:00:00.000Z", media_type: "image/png" as const, url: `onepix-project://project_preview_${"p".repeat(26)}/${DIGEST}.png` };
    const api = apiHarness(media).project;
    renderPanel({ api, selected });
    const trigger = screen.getByRole("button", { name: "文件预览" });
    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("预览已过期，请重试")).toBeDefined();
    expect(within(dialog).queryByRole("img")).toBeNull();
    vi.mocked(api.previewFile).mockResolvedValue({ ...media, expires_at: "2099-01-01T00:00:00.000Z" });
    await userEvent.click(within(dialog).getByRole("button", { name: "重试" }));
    const image = await within(dialog).findByRole("img");
    fireEvent.error(image);
    expect(within(dialog).getByRole("alert").textContent).toContain("文件预览失败");
    await userEvent.click(within(dialog).getByRole("button", { name: "重试" }));
    await within(dialog).findByRole("img");
    expect(api.previewFile).toHaveBeenCalledTimes(3);
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(trigger);
  });

  it("shows project/global titles and keeps icon-only FolderOpen before collapse", async () => {
    const project = apiHarness().project;
    const onCollapse = vi.fn();
    const { rerender } = renderPanel({ api: project, onCollapse });
    const heading = screen.getByRole("heading", { name: "项目文件" });
    const actions = heading.parentElement?.querySelector(".context-panel-actions");
    expect(actions).toBeDefined();
    const buttons = within(actions as HTMLElement).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label")))
      .toEqual(["文件预览", "引用到当前任务", "打开项目文件夹", "收起文件面板"]);
    expect(buttons[0]?.childElementCount).toBe(1);
    expect(buttons[0]?.textContent).toBe("");
    expect(buttons[0]).toHaveProperty("disabled", true);
    expect(buttons[1]).toHaveProperty("disabled", true);
    await userEvent.click(buttons[2]!);
    expect(project.openFolder).toHaveBeenCalledWith(SCOPE);
    await userEvent.click(buttons[3]!);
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

  it("loads escaped text and owner media URLs only after an explicit toolbar preview, silently disabling unsupported content", async () => {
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
    expect(textApi.previewFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    const pre = await screen.findByText("<script>不会被执行</script>");
    expect(pre.tagName).toBe("PRE");
    expect(pre.querySelector("script")).toBeNull();
    expect(within(screen.getByRole("dialog")).getByText("<script>不会被执行</script>")).toBe(pre);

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
    expect(mediaApi.previewFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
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
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    await waitFor(() => expect(unsupportedApi.previewFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "文件预览" })).toHaveProperty("disabled", true);
    expect(screen.queryByText("暂不支持预览")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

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
    await userEvent.click(screen.getByRole("button", { name: "文件预览" }));
    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("文件预览失败");
    await userEvent.click(within(dialog).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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
    const target: TaskFileReferenceTarget = {
      kind: "agent", receive,
      planning: { workspace: { display_title: "Plan", output_policy: "project", project_id: PROJECT_ID } },
    };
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
      expect(api.referenceFileForAgent).toHaveBeenCalledWith(SCOPE, documentNode.node_id, {
        ...target.planning, operation_id: expect.stringMatching(/^planning_import_[a-f0-9]{32}$/u),
      });
      expect(receive).toHaveBeenCalledWith(expect.objectContaining({
        display_label: "创作说明.md",
        document_id: "document-context",
      }));
    });
  });

  it("reconciles the original project import identity after an unknown response without minting another operation", async () => {
    const receive = vi.fn<(document: AgentDocumentViewV1) => void>();
    const target: TaskFileReferenceTarget = {
      kind: "agent", receive,
      planning: { workspace: { display_title: "Plan", output_policy: "project", project_id: PROJECT_ID } },
    };
    const api = apiHarness().project;
    vi.mocked(api.referenceFileForAgent).mockRejectedValue(Object.assign(Error("unknown"), { code: "operation_unknown" }));
    render(localized(<WorkspaceContextPanel api={api} available
      initialSelection={node("d", "创作说明.md")} onCollapse={() => undefined}
      referenceTarget={target} scope={SCOPE} scopeRevision={7} />));
    const button = await screen.findByRole("button", { name: "引用到 Agent 上下文" });
    await userEvent.click(button);
    await screen.findByRole("alert");
    await userEvent.click(button);
    await waitFor(() => expect(api.referenceFileForAgent).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.referenceFileForAgent).mock.calls[1]).toEqual(vi.mocked(api.referenceFileForAgent).mock.calls[0]);
    expect(receive).not.toHaveBeenCalled();
  });

  it("does not offer an Agent context reference for unsupported video files", async () => {
    const receive = vi.fn<(document: AgentDocumentViewV1) => void>();
    const target: TaskFileReferenceTarget = { kind: "agent", receive, planning: { workspace: { display_title: "Video source", output_policy: "project", project_id: PROJECT_ID } } };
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

it.each([{ scope: SCOPE, label: "test1" }, { scope: { kind: "global" } as const, label: "全局空间" }])("grants inherited root permissions for $label without a duplicate selection block", async ({scope, label}) => {
  const selected = {...node("t", "剧本.md"), relative_path:"剧本.md"};
  let view: import("@onepix/contracts").WorkspaceGrantViewV1 = {schema_version:1,root_id:"root_current",task_id:TASK_ID,output_prefix:`onepix-output/${TASK_ID}`,writable_prefixes:[],revoked:false,revision:0,path_permissions:[{schema_version:1,path:"剧本.md",write:false}]};
  const updateWorkspaceGrant = vi.fn(async (_id, revision, _prefixes, _revoked, _source, rules) => view = {...view,revision:revision+1,path_permissions:rules});
  const api = {...apiHarness().project,getWorkspaceGrant:async()=>view,updateWorkspaceGrant};
  vi.mocked(api.listFiles).mockResolvedValue({schema_version:1,scope,scope_revision:7,cursor:null,items:[selected]});
  const {container} = render(localized(<WorkspaceContextPanel api={api} available initialSelection={selected} onCollapse={()=>undefined} scope={scope} rootLabel={label} taskSessionId="task_session_original"/>));
  const rootWrite = await screen.findByRole("checkbox",{name:`写入 ${label}`});
  expect(rootWrite).toHaveProperty("checked",false);
  expect(container.querySelector(".project-file-preview-heading")).toBeNull();
  await userEvent.click(rootWrite);
  await waitFor(()=>expect(screen.getByRole("checkbox",{name:"写入 剧本.md"})).toHaveProperty("checked",true));
  expect(updateWorkspaceGrant).toHaveBeenLastCalledWith("task_session_original",0,[],false,undefined,[{schema_version:1,path:"",write:true}]);
  await userEvent.click(screen.getByRole("button",{name:label}));
  expect(screen.getByRole("button",{name:"文件预览"})).toHaveProperty("disabled",true);
  await userEvent.click(screen.getByRole("button",{name:label}));
  await userEvent.click(screen.getByRole("checkbox",{name:`读取 ${label}`}));
  await waitFor(()=>expect(screen.getByRole("checkbox",{name:"读取 剧本.md"})).toHaveProperty("checked",false));
});

it("edits new-task draft root permissions before a durable session exists", async () => {
  const selected = {...node("t", "剧本.md"),relative_path:"剧本.md"};
  const api=apiHarness().project;
  vi.mocked(api.listFiles).mockResolvedValue({schema_version:1,scope:SCOPE,scope_revision:7,cursor:null,items:[selected]});
  const onChange=vi.fn();
  const panel=(rules: import("@onepix/agent-contracts").WorkspacePathPermissionV1[])=>localized(<WorkspaceContextPanel api={api} available onCollapse={()=>undefined} scope={SCOPE} rootLabel="test1" draftPermissions={{rules,onChange}}/>);
  const rendered=render(panel([]));
  await userEvent.click(await screen.findByRole("checkbox",{name:"写入 test1"}));
  expect(onChange).toHaveBeenCalledWith([{schema_version:1,path:"",write:true}]);
  rendered.rerender(panel([{schema_version:1,path:"",write:true}]));
  expect(await screen.findByRole("checkbox",{name:"写入 剧本.md"})).toHaveProperty("checked",true);
});

it.each([
  { scope: SCOPE, mode: "draft" }, { scope: SCOPE, mode: "task" },
  { scope: { kind: "global" } as const, mode: "draft" }, { scope: { kind: "global" } as const, mode: "task" },
])("defaults output rows to read and write, with inherited user opt-outs in $scope.kind $mode", async ({ scope, mode }) => {
  const output = { ...node("o", "onepix-output"), kind: "directory" as const, expandable: true, relative_path: "onepix-output" };
  const directory = { ...node("d", "task_previous"), kind: "directory" as const, expandable: true, relative_path: "onepix-output/task_previous" };
  const child = { ...node("m", "video.mp4"), relative_path: "onepix-output/task_previous/media/video.mp4" };
  const source = { ...node("s", "source.txt"), relative_path: "source.txt" };
  let rules: import("@onepix/agent-contracts").WorkspacePathPermissionV1[] = [];
  let view: import("@onepix/contracts").WorkspaceGrantViewV1 = { schema_version: 1, root_id: "root_current", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: [], revoked: false, revision: 0 };
  const api = { ...apiHarness().project, getWorkspaceGrant: async () => view,
    updateWorkspaceGrant: async (_id: string, revision: number, _prefixes: string[], _revoked: boolean, _source?: boolean, path_permissions?: import("@onepix/agent-contracts").WorkspacePathPermissionV1[]) => {
      view = { ...view, revision: revision + 1, path_permissions }; return view;
    } };
  vi.mocked(api.listFiles).mockImplementation(async (_scope, parent) => ({ schema_version: 1, scope, scope_revision: 7, cursor: null,
    items: parent === null ? [output, source] : parent === output.node_id ? [directory] : [child] }));
  const panel = () => localized(<WorkspaceContextPanel api={api} available onCollapse={() => undefined} scope={scope}
    {...(mode === "task" ? { taskSessionId: "task_session_output_defaults" } : { draftPermissions: { rules, onChange: next => { rules = next; rendered.rerender(panel()); } } })} />);
  const rendered = render(panel());
  expect(await screen.findByRole("checkbox", { name: "读取 onepix-output" })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "写入 onepix-output" })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "写入 source.txt" })).toHaveProperty("checked", false);
  await userEvent.click(screen.getByRole("button", { name: "onepix-output" }));
  expect(await screen.findByRole("checkbox", { name: "写入 onepix-output/task_previous" })).toHaveProperty("checked", true);
  await userEvent.click(screen.getByRole("checkbox", { name: "写入 onepix-output" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "读取 onepix-output" }));
  await userEvent.click(screen.getByRole("button", { name: "task_previous" }));
  expect(await screen.findByRole("checkbox", { name: "写入 onepix-output/task_previous/media/video.mp4" })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: "读取 onepix-output/task_previous/media/video.mp4" })).toHaveProperty("checked", false);
  expect(mode === "task" ? view.path_permissions : rules).toEqual([{ schema_version: 1, path: "onepix-output", read: false, write: false }]);
});

it("lets the user grant and revoke writes on the exact file row", async () => {
  const sessionId = "task_session_01k00000000000000000000000", selected = node("t", "说明.txt");
  let view: import("@onepix/contracts").WorkspaceGrantViewV1 = { schema_version: 1, root_id: "root_project", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: [], revoked: false, revision: 0 };
  const updateWorkspaceGrant = vi.fn<NonNullable<OnePixApi["project"]["updateWorkspaceGrant"]>>(async (_id, revision, _prefixes, _revoked, _source, path_permissions) => { view = { ...view, revision: revision + 1, path_permissions }; return view; });
  const api = { ...apiHarness().project, getWorkspaceGrant: async () => view, updateWorkspaceGrant };
  vi.mocked(api.listFiles).mockResolvedValue({ schema_version: 1, scope: SCOPE, scope_revision: 7, cursor: null, items: [selected] });
  render(localized(<WorkspaceContextPanel api={api} available initialSelection={selected} onCollapse={() => undefined} scope={SCOPE} taskSessionId={sessionId} />));
  const write = await screen.findByRole("checkbox", { name: "写入 素材/说明.txt" });
  await userEvent.click(write);
  await waitFor(() => expect(write).toHaveProperty("checked", true));
  expect(updateWorkspaceGrant).toHaveBeenCalledWith(sessionId, 0, [], false, undefined, [{ schema_version: 1, path: selected.relative_path, write: true }]);
  await userEvent.click(write);
  await waitFor(() => expect(write).toHaveProperty("checked", false));
  expect(updateWorkspaceGrant).toHaveBeenLastCalledWith(sessionId, 1, [], false, undefined, [{ schema_version: 1, path: selected.relative_path, write: false }]);
});

it("refreshes the same file tree when the controlled host reports a scope change", async () => {
  let changed: (() => void) | undefined;
  const api = { ...apiHarness().project, onFilesChanged: (_scope: WorkspaceFileScopeV1, listener: () => void) => { changed = listener; return () => { changed = undefined; }; } };
  renderPanel({ api });
  await waitFor(() => expect(api.listFiles).toHaveBeenCalledTimes(1));
  expect(changed).toBeTypeOf("function");
  await act(async () => changed!());
  await waitFor(() => expect(api.listFiles).toHaveBeenCalledTimes(2));
});

it("authorizes a directory checkbox without requiring or changing the prior selection", async () => {
  const selected = node("t", "old.txt"), folder = { ...node("d", "Folder"), kind: "directory" as const, expandable: true, relative_path: "Folder" };
  const view = { schema_version: 1 as const, root_id: "root_project", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: [] as string[], revoked: false, revision: 0 };
  const updateWorkspaceGrant = vi.fn(async () => ({ ...view, revision: 1 }));
  const api = { ...apiHarness().project, getWorkspaceGrant: async () => view, updateWorkspaceGrant };
  vi.mocked(api.listFiles).mockImplementation(async (_scope, parent) => ({ schema_version: 1, scope: SCOPE, scope_revision: 7, cursor: null, items: parent === null ? [folder, selected] : [] }));
  render(localized(<WorkspaceContextPanel api={api} available initialSelection={selected} onCollapse={() => undefined} scope={SCOPE} taskSessionId="task_session_original" />));
  await userEvent.click(await screen.findByRole("checkbox", { name: "写入 Folder" }));
  expect(updateWorkspaceGrant).toHaveBeenCalledWith("task_session_original", 0, [], false, undefined, [{ schema_version: 1, path: "Folder", write: true }]);
  expect(screen.getByRole("button", { name: "Folder" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "old.txt" }).getAttribute("aria-current")).toBe("true");
});

it("keeps two real paginated branches usable while Main creates the first owner output folder", async () => {
  const { mkdtemp, realpath, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path"); const { tmpdir } = await import("node:os"); const { createHash } = await import("node:crypto");
  const { ProjectFileService } = await import("../../src/main/project-file-service.js");
  const { ProjectPreviewProtocol } = await import("../../src/main/project-preview-protocol.js");
  const { WorkspaceHost } = await import("../../src/main/workspace-host.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-tree-refresh-")));
  const scope = { kind: "global" as const }, ownerId = "task_first_owner";
  const listeners = new Set<(paths?: readonly string[]) => void>();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  try {
    for (const folder of ["A", "B", "onepix-output"]) await mkdir(join(root, folder));
    for (const folder of ["A", "B"]) await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(join(root, folder, `${String(i).padStart(3, "0")}.txt`), "text")));
    const projects = { get: async () => undefined } as never;
    const files = new ProjectFileService({ ...await productEntryNativeFixture(root), globalWorkspaceRoot: root, projects, previewProtocol: new ProjectPreviewProtocol({ ...await productEntryNativeFixture(root), globalWorkspaceRoot: root, projects }), resources: { import: async () => { throw Error("unexpected import"); } }, agentDocuments: { ingest: async () => { throw Error("unexpected ingestion"); }, deleteIfOwned: async () => false }, shell: { openPath: async () => "" } });
    const identity = await files.workspaceRoot(scope);
    const host = new WorkspaceHost({ files, now: () => 0, evidence: workspaceOperationEvidenceFixture(),
      authenticate: async request => ({ scope, operation_id: hash(request.action_id), lease_id: "project_00000000000000000000000000", grant: { schema_version: 1, grant_id: "grant_tree", root_id: "root_global", root_identity: identity.root_identity, root_revision: identity.revision, task_id: ownerId, session_id: "creation_tree", readable_prefixes: [""], writable_prefixes: ["A", `onepix-output/${ownerId}`], operations: ["write"], expires_at: "2050-01-01T00:00:00.000Z", revision: 0, max_operations: 8, max_bytes: 1024 } }),
      changed: (_scope, paths) => { for (const listener of listeners) listener(paths); },
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => ({ schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "missing", sha256: null, byte_count: 0 }), mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { await admit(); if (input.operation === "mkdir") await mkdir(join(root, input.path)); else await writeFile(join(root, input.path), input.text!); return { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: input.text ? hash(input.text) : null, byte_count: input.text?.length ?? 0 }; } } as never });
    const listings: Promise<unknown>[] = [];
    const settleListings = () => act(async () => { await Promise.all(listings); });
    const api = { ...apiHarness().project, listFiles: (value: WorkspaceFileScopeV1, parent: string | null, cursor: string | null) => {
      const request = files.list({ scope: value, parent_node_id: parent, cursor });
      listings.push(request);
      return request;
    }, onFilesChanged: (_scope: WorkspaceFileScopeV1, listener: (paths?: readonly string[]) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    render(localized(<WorkspaceContextPanel api={api} available onCollapse={() => undefined} scope={scope} />));
    for (const folder of ["A", "B", "onepix-output"]) await userEvent.click(await screen.findByRole("button", { name: folder }));
    // Native reads have their own deadline; inspect the DOM after those exact requests settle.
    await settleListings();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "加载更多" })).toHaveLength(2));
    const before = await files.statRelative({ scope, relative_path: "onepix-output" });
    await act(async () => { await host.execute({ session_id: "creation_tree", action_id: "change_a", command: { schema_version: 1, root_id: "root_global", operation: "write", path: "A/000.txt", text: "changed", expected_sha256: hash("text") } }, new AbortController().signal); });
    await settleListings();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "加载更多" })).toHaveLength(2));
    await userEvent.click(screen.getAllByRole("button", { name: "加载更多" })[1]!);
    await settleListings();
    expect(await screen.findByRole("button", { name: "200.txt" })).toBeDefined();
    await act(async () => { await host.execute({ session_id: "creation_tree", action_id: "first_owner", command: { schema_version: 1, root_id: "root_global", operation: "write", path: `onepix-output/${ownerId}/notes.txt`, text: "notes", expected_sha256: null } }, new AbortController().signal); });
    await settleListings();
    expect((await files.statRelative({ scope, relative_path: "onepix-output" })).node.node_id).toBe(before.node.node_id);
    await userEvent.click(await screen.findByRole("button", { name: ownerId }));
    await settleListings();
    expect(await screen.findByRole("button", { name: "notes.txt" })).toBeDefined();
    expect(screen.getByRole("button", { name: "B" }).getAttribute("aria-expanded")).toBe("true");
  } finally { cleanup(); await rm(root, { recursive: true, force: true }); }
}, 60000);

it("preserves whole-work revocation and default prefixes when a human changes one row", async () => {
  const sessionId = "task_session_original", selected = node("t", "说明.txt");
  const view: import("@onepix/contracts").WorkspaceGrantViewV1 = { schema_version: 1, root_id: "root_project", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: ["kept"], revoked: true, source_read_revoked: false, revision: 7 };
  const pending = deferred<typeof view>(), updateWorkspaceGrant = vi.fn(() => pending.promise);
  const api = { ...apiHarness().project, getWorkspaceGrant: async () => view, updateWorkspaceGrant };
  vi.mocked(api.listFiles).mockResolvedValue({ schema_version: 1, scope: SCOPE, scope_revision: 7, cursor: null, items: [selected] });
  render(localized(<WorkspaceContextPanel api={api} available onCollapse={() => undefined} scope={SCOPE} taskSessionId={sessionId} />));
  const control = await screen.findByRole("checkbox", { name: "读取 素材/说明.txt" });
  await userEvent.click(control);
  expect(updateWorkspaceGrant).toHaveBeenCalledWith(sessionId, 7, ["kept"], true, false, [{ schema_version: 1, path: selected.relative_path, read: false }]);
  expect(control).toHaveProperty("disabled", true);
  await act(async () => pending.resolve({ ...view, path_permissions: [{ schema_version: 1, path: selected.relative_path, read: false }], revision: 8 }));
  expect(control).toHaveProperty("checked", false); expect(control).toHaveProperty("disabled", false);
});

it.each(["resolved", "rejected"] as const)("ignores an old row grant %s after the panel changes scope", async outcome => {
  const oldId = "task_session_old", nextId = "task_session_next", selected = node("t", "说明.txt");
  const oldView: import("@onepix/contracts").WorkspaceGrantViewV1 = { schema_version: 1, root_id: "root_project", task_id: TASK_ID, output_prefix: `onepix-output/${TASK_ID}`, writable_prefixes: ["old"], revoked: true, source_read_revoked: false, revision: 7 };
  const nextView = { ...oldView, root_id: "root_global", writable_prefixes: ["next"], revoked: false, revision: 19 };
  let resolveOld!: (value: typeof oldView) => void, rejectOld!: (error: Error) => void;
  const oldPending = new Promise<typeof oldView>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
  const nextPending = deferred<typeof nextView>();
  const getWorkspaceGrant = vi.fn(async (id: string) => id === oldId ? oldView : nextView);
  const updateWorkspaceGrant = vi.fn((id: string) => id === oldId ? oldPending : nextPending.promise);
  const api = { ...apiHarness().project, getWorkspaceGrant, updateWorkspaceGrant };
  vi.mocked(api.listFiles).mockImplementation(async scope => ({ schema_version: 1, scope, scope_revision: 7, cursor: null, items: [selected] }));
  const panel = (taskSessionId: string, scope: WorkspaceFileScopeV1) => localized(<WorkspaceContextPanel api={api} available onCollapse={() => undefined} scope={scope} taskSessionId={taskSessionId} />);
  const rendered = render(panel(oldId, SCOPE));
  await userEvent.click(await screen.findByRole("checkbox", { name: "读取 素材/说明.txt" }));
  rendered.rerender(panel(nextId, { kind: "global" }));
  const current = await screen.findByRole("checkbox", { name: "读取 素材/说明.txt" });
  expect(current).toHaveProperty("disabled", false);
  await userEvent.click(current);
  const path_permissions = [{ schema_version: 1 as const, path: selected.relative_path, read: false }];
  expect(updateWorkspaceGrant).toHaveBeenLastCalledWith(nextId, 19, ["next"], false, false, path_permissions);
  await act(async () => { if (outcome === "resolved") resolveOld({ ...oldView, path_permissions, revision: 8 }); else rejectOld(Error("old CAS conflict")); });
  expect(current).toHaveProperty("checked", true); expect(current).toHaveProperty("disabled", true);
  expect(getWorkspaceGrant).toHaveBeenCalledTimes(2); expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => nextPending.resolve({ ...nextView, path_permissions, revision: 20 }));
  expect(current).toHaveProperty("checked", false); expect(current).toHaveProperty("disabled", false);
  await userEvent.click(current);
  expect(updateWorkspaceGrant).toHaveBeenLastCalledWith(nextId, 20, ["next"], false, false, [{ schema_version: 1, path: selected.relative_path, read: true }]);
  expect(updateWorkspaceGrant).toHaveBeenNthCalledWith(1, oldId, 7, ["old"], true, false, path_permissions);
});
