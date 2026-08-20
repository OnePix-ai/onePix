// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LibraryWorkbench,
  useLibraryData,
} from "../../src/renderer/src/features/libraries/LibraryWorkbench.js";
import { ProjectSidebar } from "../../src/renderer/src/features/projects/ProjectSidebar.js";
import { WorkspaceContextPanel } from "../../src/renderer/src/features/workspace/WorkspaceContextPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { useI18n } from "../../src/renderer/src/localization/LocaleProvider.js";

function localized(children: React.ReactNode): React.JSX.Element {
  return (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      {children}
    </LocaleProvider>
  );
}

afterEach(() => cleanup());

describe("LibraryWorkbench", () => {
  it("clears a stale selected-detail failure after a refreshed list selects a valid replacement", async () => {
    const first = {
      display_name: "旧记录",
      id: "memory.old",
      kind: "memory" as const,
      origin: "human-created" as const,
      revision: 0,
      schema_version: 1 as const,
      scope: { kind: "global" as const },
      status: "active" as const,
      updated_at: "2026-08-15T00:00:00.000Z",
    };
    const second = { ...first, display_name: "新记录", id: "memory.new" };
    const api = {
      get: vi.fn(async (recordId: string) => {
        if (recordId === first.id) throw new Error("deleted");
        const record = second;
        return {
          audit: [],
          record: {
            ...record,
            content: "新内容",
            name: record.display_name,
          },
          schema_version: 1 as const,
        };
      }),
      list: vi.fn().mockResolvedValue({
        items: [first, second],
        schema_version: 1,
        total: 2,
      }),
    } as never;

    function Probe(): React.JSX.Element {
      const data = useLibraryData(api, {
        kind: "memory",
        limit: 100,
        offset: 0,
      }, true);
      return (
        <div>
          <span>{data.error ?? data.detail?.record.id ?? "loading"}</span>
          <button onClick={() => data.select(second.id)} type="button">选择替代记录</button>
        </div>
      );
    }

    render(<Probe />);
    expect(await screen.findByText("detail")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "选择替代记录" }));
    expect(await screen.findByText("memory.new")).toBeDefined();
  });

  it("keeps heading, New, search, filters, list, and detail in the active library surface", async () => {
    const onSearchChange = vi.fn();
    const onDetailChange = vi.fn();
    render(localized(
      <LibraryWorkbench
        actions={<button type="button">新建记忆</button>}
        detail={<form aria-label="记忆详情">detail</form>}
        filters={<select aria-label="范围"><option>全部范围</option></select>}
        heading="记忆"
        list={<div role="list"><button aria-current="true" role="listitem">偏好</button></div>}
        loading={false}
        onDetailChange={onDetailChange}
        onSearchChange={onSearchChange}
        search=""
      />,
    ));

    const surface = screen.getByTestId("library-workbench");
    expect(within(surface).getByRole("heading", { name: "记忆" })).toBeDefined();
    expect(within(surface).getByRole("button", { name: "新建记忆" })).toBeDefined();
    expect(within(surface).getByRole("combobox", { name: "范围" })).toBeDefined();
    const row = within(surface).getByRole("listitem");
    expect(row.textContent).toBe("偏好");
    expect(row.getAttribute("aria-current")).toBe("true");
    const search = within(surface).getByRole("searchbox", { name: "搜索记忆" });
    await userEvent.type(search, "语言");
    expect(onSearchChange).toHaveBeenLastCalledWith("言");
    expect(onDetailChange).toHaveBeenCalledWith(
      expect.objectContaining({ type: "form" }),
    );
  });

  it("contains loading, empty, and error states inside the active surface", () => {
    const { rerender } = render(localized(
      <LibraryWorkbench
        actions={null}
        detail={<p>请选择一条记录</p>}
        filters={null}
        heading="知识库"
        list={null}
        loading
        onDetailChange={() => undefined}
        onSearchChange={() => undefined}
        search=""
      />,
    ));
    let surface = screen.getByTestId("library-workbench");
    expect(within(surface).getByRole("status").textContent).toContain("加载中");

    rerender(localized(
      <LibraryWorkbench
        actions={null}
        detail={<p>请选择一条记录</p>}
        error="技能库暂时不可用"
        filters={null}
        heading="技能库"
        list={null}
        loading={false}
        onDetailChange={() => undefined}
        onSearchChange={() => undefined}
        search=""
      />,
    ));
    surface = screen.getByTestId("library-workbench");
    expect(within(surface).getByRole("alert").textContent).toBe("技能库暂时不可用");
    expect(surface.contains(within(surface).getByRole("alert"))).toBe(true);
  });

  it("renders the detail editor through the right context-panel contract", () => {
    render(localized(
      <WorkspaceContextPanel
        detail={<form aria-label="技能详情"><input aria-label="技能 ID" /></form>}
        onCollapse={() => undefined}
        title="技能详情"
        variant="library"
      />,
    ));

    const panel = screen.getByRole("region", { name: "技能详情" });
    expect(within(panel).getByRole("form", { name: "技能详情" })).toBeDefined();
    expect(within(panel).getByRole("button", { name: "收起详情面板" })
      .getAttribute("title")).toBe("收起详情面板");
  });

  it("republishes translated right detail without changing record identity", async () => {
    const onDetailChange = vi.fn<(detail: React.ReactNode | undefined) => void>();
    function SwitchingWorkbench(): React.JSX.Element {
      const { setPreference, t } = useI18n();
      return (
        <>
          <button onClick={() => void setPreference("zh-CN")} type="button">中文</button>
          <LibraryWorkbench
            actions={null}
            detail={<form aria-label={t("memory.details")} />}
            detailIdentity="memory.language@3"
            filters={null}
            heading={t("memory.heading")}
            list={null}
            loading={false}
            onDetailChange={onDetailChange}
            onSearchChange={() => undefined}
            search=""
          />
        </>
      );
    }
    render(
      <LocaleProvider
        settings={{ get: async () => ({ ui_language: "en-US" }), update: async (settings) => settings }}
        systemLanguages={["en-US"]}
      >
        <SwitchingWorkbench />
      </LocaleProvider>,
    );
    await waitFor(() => expect(onDetailChange).toHaveBeenCalled());
    const english = onDetailChange.mock.calls.at(-1)?.[0] as React.ReactElement<{ "aria-label": string }>;
    expect(english.props["aria-label"]).toBe("Memory details");

    await userEvent.click(screen.getByRole("button", { name: "中文" }));
    await waitFor(() => expect(onDetailChange.mock.calls.length).toBeGreaterThan(1));
    const chinese = onDetailChange.mock.calls.at(-1)?.[0] as React.ReactElement<{ "aria-label": string }>;
    expect(chinese.props["aria-label"]).toBe("记忆详情");
  });

  it("keeps bottom navigation in the exact order without a Configuration title", async () => {
    const api = {
      history: { list: vi.fn(async () => ({ items: [], page: 1, page_size: 20, schema_version: 1, stats: { cancelled: 0, completed: 0, failed: 0, interrupted: 0, pending: 0, running: 0, schema_version: 1, total: 0 }, total: 0, total_pages: 0 })) },
      project: { list: vi.fn(async () => []) },
    } as never;
    render(localized(
      <ProjectSidebar
        api={api}
        destination={{ kind: "configuration", section: "memory" }}
        newTaskDisabled={false}
        onNavigate={() => undefined}
        onNewTask={() => undefined}
        onNewTaskForProject={() => undefined}
        onProjectRemoved={() => undefined}
        onProjectsChanged={() => undefined}
      />,
    ));

    const navigation = await screen.findByTestId("configuration-nav");
    expect([...navigation.querySelectorAll("button")].map(({ textContent }) => textContent))
      .toEqual(["模板", "样式", "记忆", "知识", "技能", "设置"]);
    expect(within(navigation).queryByText("配置")).toBeNull();
  });
});
