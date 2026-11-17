// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  ProjectFileNodeV1,
  ProjectFilePageV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { ProjectFileTree } from
  "../../src/renderer/src/features/projects/ProjectFileTree.js";
import { LocaleProvider } from
  "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT_A = `project_${"a".repeat(26)}`;
const PROJECT_B = `project_${"b".repeat(26)}`;
const PROJECT_SCOPE: WorkspaceFileScopeV1 = Object.freeze({
  kind: "project",
  project_id: PROJECT_A,
});

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function node(
  sequence: string,
  label: string,
  kind: "directory" | "file",
  parent = "",
  mediaType?: string,
): ProjectFileNodeV1 {
  return {
    expandable: kind === "directory",
    kind,
    label,
    ...(mediaType === undefined ? {} : { media_type: mediaType }),
    node_id: `project_node_${sequence.repeat(26).slice(0, 26)}`,
    relative_path: `${parent}${label}`,
    schema_version: 1,
    ...(kind === "file" ? { size: 128 } : {}),
  };
}

function page(
  scope: WorkspaceFileScopeV1,
  items: readonly ProjectFileNodeV1[],
  cursor: string | null = null,
  revision = 4,
): ProjectFilePageV1 {
  return {
    cursor,
    items: [...items],
    schema_version: 1,
    scope,
    scope_revision: revision,
  };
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

it("finds a collapsed output folder by task title or ID and shows its title beside the ID", async () => {
  const output = node("a", "onepix-output", "directory");
  const task = { ...node("b", "task_rabbit", "directory", "onepix-output/"), task_title: "小兔子跳闪身步" };
  const listFiles: OnePixApi["project"]["listFiles"] = async (_scope, parent) =>
    page(PROJECT_SCOPE, parent === output.node_id ? [task] : parent === null ? [output] : []);
  const onSelect = vi.fn();
  render(localized(<ProjectFileTree api={{ listFiles }} scope={PROJECT_SCOPE} onSelect={onSelect} />));

  const outputButton = await screen.findByRole("button", { name: "onepix-output" });
  expect(outputButton.getAttribute("aria-expanded")).toBe("false");
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "小兔子跳闪身步" } });
  const folder = await screen.findByRole("button", { name: "task_rabbit 小兔子跳闪身步" });
  expect(screen.getByText("task_rabbit").nextElementSibling).toBe(folder.querySelector("small"));
  expect(folder.querySelector("small")?.textContent).toBe("小兔子跳闪身步");
  await userEvent.click(folder);
  expect(onSelect).toHaveBeenLastCalledWith(task);
  await userEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  fireEvent.change(search, { target: { value: "task_rabbit" } });
  await screen.findByRole("button", { name: "task_rabbit 小兔子跳闪身步" });
});

it("keeps managed media readable and disables its write checkbox", async () => {
  const output = node("a", "onepix-output", "directory");
  const task = node("b", "task_rabbit", "directory", "onepix-output/");
  const media = node("c", "media", "directory", "onepix-output/task_rabbit/");
  const listFiles: OnePixApi["project"]["listFiles"] = async (_scope, parent) =>
    page(PROJECT_SCOPE, parent === null ? [output] : parent === output.node_id ? [task] : [media]);
  const onChange = vi.fn();
  render(localized(<ProjectFileTree api={{ listFiles }} scope={PROJECT_SCOPE} onSelect={() => {}} permissions={{
    policy: { readable_prefixes: [""], writable_prefixes: ["onepix-output"] }, busy: false, onChange,
  }} />));
  await userEvent.click(await screen.findByRole("button", { name: "onepix-output" }));
  await userEvent.click(await screen.findByRole("button", { name: "task_rabbit" }));

  const write = await screen.findByRole("checkbox", { name: "写入 onepix-output/task_rabbit/media" });
  expect(write).toHaveProperty("disabled", true);
  expect(write).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: "读取 onepix-output/task_rabbit/media" })).toHaveProperty("checked", true);
  await userEvent.click(write);
  expect(onChange).not.toHaveBeenCalled();
});

it("searches unopened paginated directories by name or path and restores the lazy tree on clear",async()=>{
 const folder=node("a","Winter","directory"),first=node("b","notes.txt","file","Winter/"),last=node("c","波西.png","file","Winter/"),noise=node("d","summer.mp4","file");
 const listFiles=vi.fn<OnePixApi["project"]["listFiles"]>(async(_scope,parent,cursor)=>cursor?page(PROJECT_SCOPE,[last]):parent?page(PROJECT_SCOPE,[first],"next"):page(PROJECT_SCOPE,[folder,noise]));
 const onSelect=vi.fn();render(localized(<ProjectFileTree api={{listFiles}} scope={PROJECT_SCOPE} onSelect={onSelect}/>));
 await screen.findByRole("button",{name:"Winter"});
 const search=screen.getByRole("searchbox",{name:"搜索文件和目录"});
 fireEvent.change(search,{target:{value:"波西"}});
 await userEvent.click(await screen.findByRole("button",{name:"波西.png"}));expect(onSelect).toHaveBeenLastCalledWith(last);
 expect(screen.getByRole("button",{name:"Winter"}).getAttribute("aria-expanded")).toBe("true");
 expect(screen.queryByRole("button",{name:"summer.mp4"})).toBeNull();
 expect(screen.queryByRole("button",{name:"notes.txt"})).toBeNull();
 const calls=listFiles.mock.calls.length;
 fireEvent.change(search,{target:{value:"  WINTER/notes "}});
 await screen.findByRole("button",{name:"notes.txt"});expect(screen.queryByRole("button",{name:"波西.png"})).toBeNull();expect(listFiles).toHaveBeenCalledTimes(calls);
 await userEvent.click(screen.getByRole("button",{name:"清除搜索"}));
 await screen.findByRole("button",{name:"summer.mp4"});expect(screen.queryByRole("button",{name:"notes.txt"})).toBeNull();
 expect(screen.getByRole("button",{name:"Winter"}).getAttribute("aria-expanded")).toBe("false");
});

it("discards search results from an old scope",async()=>{
 const folder=node("a","旧目录","directory"),pending=deferred<ProjectFilePageV1>(),other={kind:"project" as const,project_id:PROJECT_B};
 const api={listFiles:vi.fn<OnePixApi["project"]["listFiles"]>(async(scope,parent)=>scope.kind==="project"&&scope.project_id===PROJECT_B?page(other,[node("n","新文件.txt","file")]):parent?pending.promise:page(PROJECT_SCOPE,[folder]))};
 const view=render(localized(<ProjectFileTree api={api} scope={PROJECT_SCOPE} onSelect={()=>{}}/>));await screen.findByText("旧目录");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"旧"}});await waitFor(()=>expect(api.listFiles).toHaveBeenCalledWith(PROJECT_SCOPE,folder.node_id,null));
 view.rerender(localized(<ProjectFileTree api={api} scope={other} onSelect={()=>{}}/>));await screen.findByText("新文件.txt");
 await act(async()=>{pending.resolve(page(PROJECT_SCOPE,[node("z","旧结果.txt","file","旧目录/")]));await pending.promise;});
 expect(screen.queryByText("旧结果.txt")).toBeNull();expect(screen.getByRole("searchbox")).toHaveProperty("value","");
 expect(api.listFiles).not.toHaveBeenCalledWith(other,folder.node_id,null);
});

it("rejects a changed search revision and retries discovery without showing foreign results",async()=>{
 const folder=node("a","资料","directory");let changed=true;
 const api={listFiles:vi.fn<OnePixApi["project"]["listFiles"]>(async(_scope,parent)=>parent?page(PROJECT_SCOPE,[node("b",changed?"越界.txt":"目标.txt","file","资料/")],null,changed?5:4):page(PROJECT_SCOPE,[folder]))};
 render(localized(<ProjectFileTree api={api} scope={PROJECT_SCOPE} onSelect={()=>{}}/>));await screen.findByText("资料");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:".txt"}});
 await screen.findByText("目录已更新，请重试");expect(screen.queryByText("越界.txt")).toBeNull();
 changed=false;await userEvent.click(screen.getByRole("button",{name:"重试"}));await screen.findByRole("button",{name:"目标.txt"});
});

it("refreshes cached search metadata after file changes and reports failures instead of a false empty result",async()=>{
 const folder=node("a","资料","directory");let name="旧文件.txt",fail=false,notify:((paths?:readonly string[])=>void)|undefined;
 const api={listFiles:vi.fn<OnePixApi["project"]["listFiles"]>(async(_scope,parent)=>{if(parent&&fail)throw Error("unavailable");return page(PROJECT_SCOPE,parent?[node("b",name,"file","资料/")]:[folder]);}),onFilesChanged:(_scope:WorkspaceFileScopeV1,listener:(paths?:readonly string[])=>void)=>{notify=listener;return()=>{notify=undefined;};}};
 render(localized(<ProjectFileTree api={api} scope={PROJECT_SCOPE} onSelect={()=>{}}/>));await screen.findByText("资料");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"文件"}});await screen.findByRole("button",{name:"旧文件.txt"});
 name="新文件.txt";await act(async()=>notify?.(["资料/新文件.txt"]));await screen.findByRole("button",{name:"新文件.txt"});expect(screen.queryByText("旧文件.txt")).toBeNull();
 fail=true;await act(async()=>notify?.(["资料/新文件.txt"]));await screen.findByRole("alert");expect(screen.queryByText("没有匹配的文件或目录")).toBeNull();
 fail=false;await userEvent.click(screen.getByRole("button",{name:"重试"}));await screen.findByRole("button",{name:"新文件.txt"});
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"不存在"}});await screen.findByText("没有匹配的文件或目录");
});

it("keeps the supplied revision bound when refreshing an active search",async()=>{
 let revision=4;
 const api={listFiles:vi.fn<OnePixApi["project"]["listFiles"]>(async()=>page(PROJECT_SCOPE,[node("a",revision===4?"旧.txt":"目标.txt","file")],null,revision))};
 const view=render(localized(<ProjectFileTree api={api} scope={PROJECT_SCOPE} scopeRevision={4} onSelect={()=>{}}/>));await screen.findByText("旧.txt");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"目标"}});await screen.findByText("没有匹配的文件或目录");
 revision=10;view.rerender(localized(<ProjectFileTree api={api} scope={PROJECT_SCOPE} scopeRevision={9} onSelect={()=>{}}/>));
 await screen.findByText("目录已更新，请重试");expect(screen.queryByRole("button",{name:"目标.txt"})).toBeNull();
});

it("does not reuse search node grants when the API is replaced for the same scope",async()=>{
 const oldApi={listFiles:vi.fn(async()=>page(PROJECT_SCOPE,[node("a","旧资料.txt","file")]))},newApi={listFiles:vi.fn(async()=>page(PROJECT_SCOPE,[node("b","新文件.txt","file")]))};
 const view=render(localized(<ProjectFileTree api={oldApi} scope={PROJECT_SCOPE} onSelect={()=>{}}/>));await screen.findByText("旧资料.txt");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"不存在"}});await screen.findByText("没有匹配的文件或目录");
 view.rerender(localized(<ProjectFileTree api={newApi} scope={PROJECT_SCOPE} onSelect={()=>{}}/>));await screen.findByText("新文件.txt");
 fireEvent.change(screen.getByRole("searchbox"),{target:{value:"旧资料"}});await screen.findByText("没有匹配的文件或目录");expect(screen.queryByText("旧资料.txt")).toBeNull();
});

describe("ProjectFileTree", () => {
  it("reveals an exact nested directory beyond paginated entries and keeps browsing afterward", async () => {
    const unrelated = node("a", "archive", "directory");
    const output = node("b", "onepix-output", "directory");
    const decoy = node("c", "task_rabbit_old", "directory", "onepix-output/");
    const target = { ...node("d", "task_rabbit", "directory", "onepix-output/"), task_title: "小兔子" };
    const video = node("e", "video.mp4", "file", "onepix-output/task_rabbit/");
    const listFiles = vi.fn<OnePixApi["project"]["listFiles"]>(async (_scope, parent, cursor) => {
      if (cursor === "next_root" && parent === null) return page(PROJECT_SCOPE, [output]);
      if (cursor === "next_task" && parent === null) return page(PROJECT_SCOPE, [target]);
      if (parent === output.node_id) return page(PROJECT_SCOPE, [decoy], "next_task");
      if (parent === target.node_id) return page(PROJECT_SCOPE, [video]);
      if (parent === null && cursor === null) return page(PROJECT_SCOPE, [unrelated], "next_root");
      throw Error("Unexpected directory listing");
    });
    const api = { listFiles };
    const reveal = { path: "onepix-output/task_rabbit", requestId: 1 };
    function Tree({ locate, refreshKey }: { locate?: typeof reveal; refreshKey?: number }) {
      const [selected, setSelected] = useState<ProjectFileNodeV1>();
      return <ProjectFileTree api={api} scope={PROJECT_SCOPE} scopeRevision={4} onSelect={setSelected}
        selectedNodeId={selected?.node_id} reveal={locate} refreshKey={refreshKey} />;
    }
    const view = render(localized(<Tree />));
    await screen.findByRole("button", { name: "archive" });
    const root = screen.getByRole("button", { name: "项目目录" });
    fireEvent.click(root);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "unrelated search" } });

    view.rerender(localized(<Tree locate={reveal} />));
    const task = await screen.findByRole("button", { name: "task_rabbit 小兔子" });
    expect(search).toHaveProperty("value", "");
    expect(root.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "onepix-output" }).getAttribute("aria-expanded")).toBe("true");
    expect(task.getAttribute("aria-expanded")).toBe("true");
    expect(task.getAttribute("aria-current")).toBe("true");
    expect(listFiles).not.toHaveBeenCalledWith(PROJECT_SCOPE, unrelated.node_id, null);
    expect(listFiles).not.toHaveBeenCalledWith(PROJECT_SCOPE, decoy.node_id, null);
    const videoButton = await screen.findByRole("button", { name: "video.mp4" });
    await userEvent.click(videoButton);
    expect(videoButton.getAttribute("aria-current")).toBe("true");
    expect(task.getAttribute("aria-current")).toBeNull();

    view.rerender(localized(<Tree locate={reveal} refreshKey={2} />));
    await screen.findByRole("button", { name: "archive" });
    expect(screen.queryByRole("button", { name: "task_rabbit 小兔子" })).toBeNull();
  });

  it("ignores unfinished Locate requests when a newer request or scope takes over", async () => {
    const oldBranch = node("a", "older", "directory");
    const oldTarget = node("b", "old-task", "directory", "older/");
    const nextTarget = node("c", "next-task", "directory");
    const otherScope = { kind: "project" as const, project_id: PROJECT_B };
    const otherRoot = node("d", "other-file.txt", "file");
    const oldResult = deferred<ProjectFilePageV1>();
    const staleResult = deferred<ProjectFilePageV1>();
    let branchResult = oldResult;
    const listFiles = vi.fn<OnePixApi["project"]["listFiles"]>(async (scope, parent) => {
      if (scope.kind === "project" && scope.project_id === PROJECT_B) return page(otherScope, [otherRoot]);
      if (parent === oldBranch.node_id) return branchResult.promise;
      return page(PROJECT_SCOPE, parent === null ? [oldBranch, nextTarget] : []);
    });
    const api = { listFiles };
    const onSelect = vi.fn();
    const old = { path: "older/old-task", requestId: 1 };
    const next = { path: "next-task", requestId: 2 };
    const tree = (scope: WorkspaceFileScopeV1, reveal: typeof old) =>
      localized(<ProjectFileTree api={api} scope={scope} onSelect={onSelect} reveal={reveal} />);
    const view = render(tree(PROJECT_SCOPE, old));
    await waitFor(() => expect(listFiles).toHaveBeenCalledWith(PROJECT_SCOPE, oldBranch.node_id, null));

    view.rerender(tree(PROJECT_SCOPE, next));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(nextTarget));
    await act(async () => oldResult.resolve(page(PROJECT_SCOPE, [oldTarget])));
    expect(onSelect).toHaveBeenCalledTimes(1);

    view.rerender(tree(otherScope, { ...old, requestId: 3 }));
    await screen.findByRole("button", { name: "other-file.txt" });
    branchResult = staleResult;
    listFiles.mockClear();
    view.rerender(tree(PROJECT_SCOPE, { ...old, requestId: 4 }));
    await waitFor(() => expect(listFiles).toHaveBeenCalledWith(PROJECT_SCOPE, oldBranch.node_id, null));
    view.rerender(tree(otherScope, { ...old, requestId: 4 }));
    await screen.findByRole("button", { name: "other-file.txt" });
    await act(async () => staleResult.resolve(page(PROJECT_SCOPE, [oldTarget])));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "old-task" })).toBeNull();
    expect(listFiles).not.toHaveBeenCalledWith(otherScope, oldBranch.node_id, null);
  });

  it("loads root, nested directory, and next pages only with opaque node IDs and cursors", async () => {
    const directory = node("a", "素材", "directory");
    const first = node("b", "片头.png", "file", "素材/", "image/png");
    const second = node("c", "片尾.png", "file", "素材/", "image/png");
    const listFiles = vi.fn<OnePixApi["project"]["listFiles"]>(
      async (_scope, parentNodeId, cursor) => {
        if (cursor !== null) return page(PROJECT_SCOPE, [second]);
        if (parentNodeId === null) return page(PROJECT_SCOPE, [directory]);
        if (cursor === null) return page(PROJECT_SCOPE, [first], "cursor_next");
        return page(PROJECT_SCOPE, [second]);
      },
    );
    const onSelect = vi.fn();

    render(localized(
      <ProjectFileTree
        api={{ listFiles }}
        onSelect={onSelect}
        scope={PROJECT_SCOPE}
        scopeRevision={4}
      />,
    ));

    const folder = await screen.findByRole("button", { name: "素材" });
    expect(listFiles).toHaveBeenNthCalledWith(1, PROJECT_SCOPE, null, null);
    expect(folder.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(folder);
    expect(await screen.findByRole("button", { name: "片头.png" })).toBeDefined();
    expect(listFiles).toHaveBeenNthCalledWith(
      2,
      PROJECT_SCOPE,
      directory.node_id,
      null,
    );
    expect(folder.getAttribute("aria-expanded")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByRole("button", { name: "片尾.png" })).toBeDefined();
    expect(listFiles).toHaveBeenNthCalledWith(
      3,
      PROJECT_SCOPE,
      null,
      "cursor_next",
    );

    await userEvent.click(screen.getByRole("button", { name: "片尾.png" }));
    expect(onSelect).toHaveBeenCalledWith(second);
    expect(listFiles).toHaveBeenCalledTimes(3);
  });

  it("discards a late page after scope identity or revision changes", async () => {
    const oldRoot = deferred<ProjectFilePageV1>();
    const newScope: WorkspaceFileScopeV1 = Object.freeze({
      kind: "project",
      project_id: PROJECT_B,
    });
    const listFiles = vi.fn<OnePixApi["project"]["listFiles"]>(
      async (scope) => scope.kind === "project" && scope.project_id === PROJECT_A
        ? oldRoot.promise
        : page(newScope, [node("n", "新项目.txt", "file")], null, 9),
    );
    const rendered = render(localized(
      <ProjectFileTree
        api={{ listFiles }}
        onSelect={() => undefined}
        scope={PROJECT_SCOPE}
        scopeRevision={4}
      />,
    ));

    rendered.rerender(localized(
      <ProjectFileTree
        api={{ listFiles }}
        onSelect={() => undefined}
        scope={newScope}
        scopeRevision={9}
      />,
    ));
    expect(await screen.findByRole("button", { name: "新项目.txt" })).toBeDefined();

    await act(async () => {
      oldRoot.resolve(page(PROJECT_SCOPE, [node("o", "旧项目.txt", "file")], null, 4));
      await oldRoot.promise;
    });
    expect(screen.queryByRole("button", { name: "旧项目.txt" })).toBeNull();
  });

  it("invalidates nested results whose returned scope revision no longer matches", async () => {
    const directory = node("d", "目录", "directory");
    const nested = deferred<ProjectFilePageV1>();
    const listFiles = vi.fn<OnePixApi["project"]["listFiles"]>(
      async (_scope, parentNodeId) => parentNodeId === null
        ? page(PROJECT_SCOPE, [directory], null, 4)
        : nested.promise,
    );
    render(localized(
      <ProjectFileTree
        api={{ listFiles }}
        onSelect={() => undefined}
        scope={PROJECT_SCOPE}
        scopeRevision={4}
      />,
    ));

    await userEvent.click(await screen.findByRole("button", { name: "目录" }));
    await act(async () => {
      nested.resolve(page(PROJECT_SCOPE, [node("x", "越界.txt", "file")], null, 5));
      await nested.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "越界.txt" })).toBeNull();
      expect(screen.getByText("目录已更新，请重试")).toBeDefined();
    });
  });
});

it("marks an asset manifest within the existing file row and preserves its selection callback",async()=>{
 const file=node("p","asset-manifest.v1.json","file"),onSelect=vi.fn(),listFiles=vi.fn(async()=>page(PROJECT_SCOPE,[file]));
 render(localized(<ProjectFileTree api={{listFiles}} scope={PROJECT_SCOPE} onSelect={onSelect}/>));
 await screen.findByText("资产清单");await userEvent.click(screen.getByText("asset-manifest.v1.json"));expect(onSelect).toHaveBeenCalledWith(file);
});
