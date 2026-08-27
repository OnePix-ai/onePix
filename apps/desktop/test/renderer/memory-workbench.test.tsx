// @vitest-environment happy-dom

import type {
  RendererLibraryDetailV1,
  RendererLibraryPageV1,
} from "@onepix/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { MemoryWorkbench } from "../../src/renderer/src/features/libraries/MemoryWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const UPDATED = "2026-08-15T09:30:00.000Z";
const SHOTS_AUDIT: RendererLibraryDetailV1["audit"] = [
  { action: "upsert", actor: "agent", previous_digest: null, result: "applied", resulting_digest: "a".repeat(64), schema_version: 1, timestamp: "2026-08-14T09:00:00.000Z" },
  { action: "upsert", actor: "agent", previous_digest: "a".repeat(64), result: "approval-required", resulting_digest: "a".repeat(64), schema_version: 1, timestamp: "2026-08-15T09:29:00.000Z" },
  { action: "upsert", actor: "human", previous_digest: "a".repeat(64), result: "applied", resulting_digest: "b".repeat(64), schema_version: 1, timestamp: UPDATED },
];

function memoryRecord(overrides: Record<string, unknown> = {}) {
  return {
    content: "默认使用简体中文",
    created_at: "2026-08-14T09:00:00.000Z",
    id: "memory.language",
    kind: "memory" as const,
    name: "语言偏好",
    origin: "human-created" as const,
    revision: 3,
    schema_version: 1 as const,
    scope: { kind: "global" as const },
    status: "active" as const,
    updated_at: UPDATED,
    ...overrides,
  };
}

function detail(record = memoryRecord(), audit: RendererLibraryDetailV1["audit"] = []): RendererLibraryDetailV1 {
  return { audit, record, schema_version: 1 } as RendererLibraryDetailV1;
}

function page(): RendererLibraryPageV1 {
  return {
    items: [
      {
        display_name: "语言偏好",
        id: "memory.language",
        kind: "memory",
        origin: "human-created",
        revision: 3,
        schema_version: 1,
        scope: { kind: "global" },
        status: "active",
        updated_at: UPDATED,
      },
      {
        display_name: "镜头偏好",
        id: "memory.shots",
        kind: "memory",
        origin: "agent-created",
        revision: 2,
        schema_version: 1,
        scope: { kind: "global" },
        status: "active",
        updated_at: UPDATED,
      },
    ],
    schema_version: 1,
    total: 2,
  };
}

function harness(options: { readonly conflict?: boolean } = {}) {
  const conflict = memoryRecord({ content: "服务端内容", revision: 4 });
  const library = {
    approve: vi.fn<OnePixApi["library"]["approve"]>(),
    deny: vi.fn<OnePixApi["library"]["deny"]>(),
    get: vi.fn<OnePixApi["library"]["get"]>(async (id) => id === "memory.shots"
      ? detail(memoryRecord({ id, name: "镜头偏好", origin: "agent-created", revision: 2 }), SHOTS_AUDIT)
      : detail()),
    history: vi.fn<OnePixApi["library"]["history"]>(async (id) => id === "memory.shots" ? SHOTS_AUDIT : []),
    list: vi.fn<OnePixApi["library"]["list"]>(async () => page()),
    pending: vi.fn<OnePixApi["library"]["pending"]>(async () => []),
    mutate: vi.fn<OnePixApi["library"]["mutate"]>(async () => options.conflict === true
      ? { current: conflict, schema_version: 1, status: "conflict" }
      : { record: memoryRecord({ revision: 4 }), schema_version: 1, status: "applied" }),
  } satisfies OnePixApi["library"];
  return library;
}

function renderWorkbench(
  api: OnePixApi["library"],
  onDetailChange = vi.fn<(detail: React.ReactNode | undefined) => void>(),
  projects: React.ComponentProps<typeof MemoryWorkbench>["projects"] = [],
) {
  function MemoryHost(): React.JSX.Element {
    const [publishedDetail, setPublishedDetail] = useState<React.ReactNode>();
    const publishDetail = useCallback((next: React.ReactNode | undefined) => {
      setPublishedDetail(next);
      onDetailChange(next);
    }, []);
    return (
      <>
        <MemoryWorkbench
          api={api}
          onDetailChange={publishDetail}
          projects={projects}
          utilityReady
        />
        <aside data-testid="memory-detail-host">{publishedDetail}</aside>
      </>
    );
  }
  render(
    <LocaleProvider
      settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async (value) => value }}
      systemLanguages={["zh-CN"]}
    >
      <MemoryHost />
    </LocaleProvider>,
  );
  return { onDetailChange };
}

afterEach(() => cleanup());

describe("MemoryWorkbench", () => {
  it("explains that matching memories automatically enter Agent context", async () => {
    renderWorkbench(harness());

    const surface = screen.getByTestId("library-workbench");
    expect(await within(surface).findByText("自动进入上下文")).toBeDefined();
    expect(within(surface).getByText(
      "保存你的偏好、项目约束和反复验证的经验；相关任务会自动参考。",
    )).toBeDefined();
  });

  it("filters dense rows and labels human, Agent-added, and Agent-updated origins from audit", async () => {
    const api = harness();
    renderWorkbench(api);

    const list = await screen.findByRole("list", { name: "记忆列表" });
    expect(within(list).getByText("语言偏好")).toBeDefined();
    expect(within(list).getByText("人工添加")).toBeDefined();
    const pencil = within(list).getByRole("button", { name: "编辑语言偏好" });
    const trash = within(list).getByRole("button", { name: "删除语言偏好" });
    expect(pencil.textContent).toBe("");
    expect(trash.textContent).toBe("");
    expect(pencil.getAttribute("title")).toBe("编辑语言偏好");
    expect(trash.getAttribute("title")).toBe("删除语言偏好");
    expect(within(list).getByText("Agent 更新")).toBeDefined();

    await userEvent.click(within(list).getByRole("button", { name: "选择镜头偏好" }));
    const form = await screen.findByRole("form", { name: "记忆详情" });
    expect(within(form).getByLabelText("名称")).toBeDefined();
    expect(within(form).getByLabelText("内容")).toBeDefined();
    expect(within(form).getByRole("combobox")).toBeDefined();
  });

  it("submits the exact revision and preserves user fields across conflict until explicit retry choice", async () => {
    const api = harness({ conflict: true });
    const { onDetailChange } = renderWorkbench(api);
    await screen.findByText("语言偏好");
    const content = await screen.findByLabelText("内容");
    await userEvent.clear(content);
    await userEvent.type(content, "保留我的草稿");
    await userEvent.click(screen.getByRole("button", { name: "保存记忆" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 3,
      operation: "upsert",
      record: {
        content: "保留我的草稿",
        kind: "memory",
        name: "语言偏好",
        scope: { kind: "global" },
      },
      record_id: "memory.language",
      schema_version: 1,
    }));

    await waitFor(() => expect(onDetailChange.mock.calls.length).toBeGreaterThan(1));
    expect((screen.getByLabelText("内容") as HTMLTextAreaElement).value)
      .toBe("保留我的草稿");
    expect(screen.getByRole("alert").textContent).toContain("当前修订 4");
    expect((screen.getByRole("button", { name: "重试保存" }) as HTMLButtonElement).disabled)
      .toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "保留草稿值" }));
    await userEvent.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(api.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_revision: 4,
      record: expect.objectContaining({ content: "保留我的草稿" }),
    })));
  });

  it("applies the current scope when resolving a conflict with current values", async () => {
    const api = harness({ conflict: true });
    renderWorkbench(api, vi.fn(), [{
      availability: "available",
      display_name: "项目甲",
      project_id: "project_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      revision: 0,
      schema_version: 1,
    }]);
    const form = await screen.findByRole("form", { name: "记忆详情" });
    const scope = within(form).getByRole("combobox", { name: "范围" });
    await userEvent.selectOptions(scope, "project:project_aaaaaaaaaaaaaaaaaaaaaaaaaa");
    await userEvent.click(screen.getByRole("button", { name: "保存记忆" }));
    await userEvent.click(await screen.findByRole("button", { name: "使用当前值" }));
    expect((scope as HTMLSelectElement).value).toBe("global");
  });

  it("opens a confirmation before delete", async () => {
    const api = harness();
    renderWorkbench(api);
    const list = await screen.findByRole("list", { name: "记忆列表" });
    await userEvent.click(within(list).getByRole("button", { name: "删除语言偏好" }));
    expect(screen.getByRole("dialog", { name: "删除语言偏好" })).toBeDefined();
    expect(api.mutate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 3,
      operation: "delete",
      record_id: "memory.language",
      schema_version: 1,
    }));
  });

  it("clears the prior list and detail when a new scope query fails", async () => {
    const api = harness();
    vi.mocked(api.list)
      .mockResolvedValueOnce(page())
      .mockRejectedValueOnce(new Error("project scope unavailable"));
    renderWorkbench(api);
    const surface = screen.getByTestId("library-workbench");
    expect(await within(surface).findByText("语言偏好")).toBeDefined();
    expect(await screen.findByRole("form", { name: "记忆详情" })).toBeDefined();

    await userEvent.selectOptions(within(surface).getByRole("combobox", { name: "范围" }), "global");
    expect(await within(surface).findByRole("alert")).toBeDefined();
    expect(within(surface).queryByText("语言偏好")).toBeNull();
    expect(within(screen.getByTestId("memory-detail-host")).queryByRole("form", { name: "记忆详情" }))
      .toBeNull();
  });
});
