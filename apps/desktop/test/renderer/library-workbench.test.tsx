// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioFrame } from "@onepix/dsh-integration/client";

import {
  LibraryWorkbench,
} from "../../src/renderer/src/features/libraries/LibraryWorkbench.js";
import { ConfigurationNavigation } from "../../src/renderer/src/features/projects/ConfigurationNavigation.js";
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
  it("keeps heading, New, search, filters, list, and detail in the active library surface", async () => {
    const onSearchChange = vi.fn();
    const onDetailChange = vi.fn();
    render(localized(
      <LibraryWorkbench
        actions={<button type="button">新建知识集合</button>}
        detail={<form aria-label="知识文档详情">detail</form>}
        filters={<select aria-label="范围"><option>全部范围</option></select>}
        heading="知识"
        list={<div role="list"><button aria-current="true" role="listitem">偏好</button></div>}
        loading={false}
        onDetailChange={onDetailChange}
        onSearchChange={onSearchChange}
        search=""
      />,
    ));

    const surface = screen.getByTestId("library-workbench");
    expect(within(surface).getByRole("heading", { name: "知识" })).toBeDefined();
    expect(within(surface).getByRole("button", { name: "新建知识集合" })).toBeDefined();
    expect(within(surface).getByRole("combobox", { name: "范围" })).toBeDefined();
    const row = within(surface).getByRole("listitem");
    expect(row.textContent).toBe("偏好");
    expect(row.getAttribute("aria-current")).toBe("true");
    const search = within(surface).getByRole("searchbox", { name: "搜索知识" });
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
            detail={<form aria-label={t("knowledge.documentDetails")} />}
            detailIdentity="knowledge.sources@3"
            filters={null}
            heading={t("knowledge.heading")}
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
    expect(english.props["aria-label"]).toBe("Knowledge document details");

    await userEvent.click(screen.getByRole("button", { name: "中文" }));
    await waitFor(() => expect(onDetailChange.mock.calls.length).toBeGreaterThan(1));
    const chinese = onDetailChange.mock.calls.at(-1)?.[0] as React.ReactElement<{ "aria-label": string }>;
    expect(chinese.props["aria-label"]).toBe("知识文档详情");
  });

  it("keeps bottom navigation in the exact order without a Configuration title", async () => {
    const api = {
      taskSession: { list: async () => ({ schema_version: 1, items: [] }) },
      history: { list: vi.fn(async () => ({ items: [], page: 1, page_size: 20, schema_version: 1, stats: { cancelled: 0, completed: 0, failed: 0, interrupted: 0, pending: 0, running: 0, schema_version: 1, total: 0 }, total: 0, total_pages: 0 })) },
      project: { list: vi.fn(async () => []) },
    } as never;
    const destination = { kind: "configuration", section: "knowledge" } as const;
    const onNavigate = vi.fn();
    render(localized(
      <StudioFrame
        panel={destination.section} locale="zh-CN" title="onePix"
        showContext={false} main={null} context={null}
        projects={<ProjectSidebar
          api={api}
          destination={destination}
          newTaskDisabled={false}
          onNavigate={onNavigate}
          onNewTask={() => undefined}
          onNewTaskForProject={() => undefined}
          onProjectRemoved={() => undefined}
          onProjectsChanged={() => undefined}
        />}
        footer={<ConfigurationNavigation destination={destination} onNavigate={onNavigate} />}
      />,
    ));

    const navigation = await screen.findByTestId("configuration-nav");
    expect(navigation.closest('[data-slot="sidebar.settings"]')).toBeTruthy();
    expect([...navigation.querySelectorAll("button")].map(({ textContent }) => textContent))
      .toEqual(["资产", "知识", "技能", "设置"]);
    expect(within(navigation).queryByText("配置")).toBeNull();
    expect(within(navigation).getByRole("button", { name: "知识", current: "page" })).toBeDefined();
    await userEvent.click(within(navigation).getByRole("button", { name: "资产" }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith({ kind: "configuration", section: "styles" });
  });
});
