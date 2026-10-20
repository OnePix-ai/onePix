// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  ProjectFileNodeV1,
  ProjectFilePageV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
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

describe("ProjectFileTree", () => {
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
