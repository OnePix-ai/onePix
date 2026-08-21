// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defaultRenderStyleSpec,
  templateBundleRefSchema,
  renderStyleRecordSchema,
} from "@onepix/domain";
import type { OnePixApi } from "../../src/preload/api.js";
import { RenderStyleWorkbench } from "../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const bundle = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
});
const builtin = {
  agentMetadata: {
    compatibleInputs: ["image"] as const,
    summary: "编辑布局",
    tags: ["editorial"],
    visualTraits: [
      "composition:gallery-vertical-rail",
      "accent:#18886e",
      "calm",
    ],
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  ...bundle,
  displayName: "杂志",
  hidden: false,
  parameters: {},
};
const managed = renderStyleRecordSchema.parse({
  base_bundle: bundle,
  bundle: templateBundleRefSchema.parse({
    digest: "b".repeat(64),
    id: `onepix.1080x1920.user-${"c".repeat(26)}`,
    version: "1.0.0",
  }),
  created_at: "2026-08-20T00:00:00.000Z",
  description: "暖色标题",
  display_name: "暖阳",
  intent: {
    content_focus: "visual",
    moods: ["warm", "premium"],
    use_cases: ["product-launch"],
  },
  render_style_id: `render_style_${"c".repeat(26)}`,
  revision: 0,
  schema_version: 2,
  spec: {
    ...defaultRenderStyleSpec,
    colors: { ...defaultRenderStyleSpec.colors, accent: "#FF5A36" },
  },
  updated_at: "2026-08-20T00:00:00.000Z",
});

afterEach(() => cleanup());

function renderWorkbench() {
  const onUseTemplate = vi.fn();
  const api = {
    renderStyles: {
      create: vi.fn(async (input) => renderStyleRecordSchema.parse({
        ...input,
        bundle: managed.bundle,
        created_at: managed.created_at,
        render_style_id: `render_style_${"d".repeat(26)}`,
        revision: 0,
        schema_version: 2,
        updated_at: managed.updated_at,
      })),
      list: vi.fn(async () => ({ builtins: [builtin], managed: [managed] })),
      propose: vi.fn(async () => { throw new Error("not exposed by this workbench"); }),
      remove: vi.fn(async () => ({ removed: true as const })),
      update: vi.fn(async () => managed),
    },
    templates: {
      list: vi.fn(async () => [builtin]),
      preview: vi.fn(async () => { throw new Error("not needed"); }),
    },
  } as unknown as OnePixApi;
  function Harness(): React.JSX.Element {
    const [detail, setDetail] = useState<React.ReactNode>();
    return (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <RenderStyleWorkbench
          active={false}
          api={api}
          onDetailChange={setDetail}
          onUseTemplate={onUseTemplate}
          useDisabled={false}
          utilityReady
        />
        <aside aria-label="样式预览">{detail}</aside>
      </LocaleProvider>
    );
  }
  render(<Harness />);
  return { api, onUseTemplate };
}

describe("RenderStyleWorkbench", () => {
  it("does not expose a dedicated Agent management entry", async () => {
    renderWorkbench();
    await screen.findByRole("heading", { name: "渲染样式" });
    expect(screen.queryByRole("button", { name: "Agent 管理" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Agent 样式管理" })).toBeNull();
  });

  it("publishes a read-only preview outside the card-only catalog", async () => {
    renderWorkbench();
    expect(await screen.findAllByRole("list", { name: "样式目录" })).toHaveLength(1);
    expect(screen.getAllByText("杂志").length).toBeGreaterThan(0);
    expect(screen.getAllByText("暖阳").length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "内置样式" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "自定义样式" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "预览与使用" })).toBeNull();

    const workbench = screen.getByTestId("render-style-workbench");
    expect(within(workbench).queryByRole("region", { name: "样式详情" })).toBeNull();
    const preview = screen.getByRole("complementary", { name: "样式预览" });
    expect(await within(preview).findByRole("region", { name: "样式详情" })).toBeDefined();
    expect(within(preview).queryByRole("button", { name: "用于任务" })).toBeNull();
    expect(within(preview).queryByRole("button", { name: "复制" })).toBeNull();
    expect(within(preview).queryByRole("button", { name: "编辑" })).toBeNull();
    expect(within(preview).queryByRole("button", { name: "删除" })).toBeNull();

    fireEvent.click(within(workbench).getByRole("button", { name: "选择暖阳" }));
    expect(within(preview).getByRole("region", { name: "样式详情" }).textContent)
      .toContain("product-launch");
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索样式" }), {
      target: { value: "premium" },
    });
    expect(screen.getAllByText("暖阳").length).toBeGreaterThan(0);
    expect(screen.queryByText("杂志")).toBeNull();
  });

  it("filters by source without splitting the catalog", async () => {
    renderWorkbench();
    await screen.findByRole("list", { name: "样式目录" });
    fireEvent.change(screen.getByRole("combobox", { name: "样式来源" }), {
      target: { value: "system" },
    });
    expect(screen.getAllByText("杂志").length).toBeGreaterThan(0);
    expect(screen.queryByText("暖阳")).toBeNull();
    expect(screen.getAllByRole("list", { name: "样式目录" })).toHaveLength(1);
  });

  it("filters the unified catalog by category and canvas", async () => {
    renderWorkbench();
    await screen.findByRole("list", { name: "样式目录" });
    expect(screen.getByRole("combobox", { name: "样式类别" })).toBeDefined();
    expect(screen.getByRole("combobox", { name: "画布尺寸" })).toBeDefined();

    fireEvent.change(screen.getByRole("combobox", { name: "样式类别" }), {
      target: { value: "static" },
    });
    expect(screen.getByText("没有匹配的样式")).toBeDefined();

    fireEvent.change(screen.getByRole("combobox", { name: "样式类别" }), {
      target: { value: "image" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "画布尺寸" }), {
      target: { value: "1080x1920" },
    });
    expect(screen.getAllByText("杂志").length).toBeGreaterThan(0);
    expect(screen.getAllByText("暖阳").length).toBeGreaterThan(0);
  });

  it("copies a built-in style through the bounded manual editor", async () => {
    const { api } = renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "复制杂志" }));
    expect(screen.getByRole("dialog", { name: "创建样式" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("样式名称"), { target: { value: "杂志副本" } });
    fireEvent.click(screen.getByRole("button", { name: "保存样式" }));
    await waitFor(() => expect(api.renderStyles.create).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: "杂志副本",
        intent: expect.objectContaining({ moods: expect.arrayContaining(["calm"]) }),
        spec: expect.objectContaining({
          colors: expect.objectContaining({ accent: "#18886E" }),
        }),
      }),
    ));
  });

  it("refreshes a conflicted revision without discarding local editor fields", async () => {
    const { api } = renderWorkbench();
    await screen.findByRole("heading", { name: "渲染样式" });
    vi.mocked(api.renderStyles.update)
      .mockRejectedValueOnce({ code: "RENDER_STYLE_CONFLICT" })
      .mockResolvedValueOnce({ ...managed, revision: 2 });
    vi.mocked(api.renderStyles.list).mockResolvedValueOnce({
      builtins: [builtin as never],
      managed: [{ ...managed, revision: 1 }],
    });

    fireEvent.click(screen.getByRole("button", { name: "编辑暖阳" }));
    const name = screen.getByLabelText("样式名称");
    fireEvent.change(name, { target: { value: "本地暖阳" } });
    fireEvent.click(screen.getByRole("button", { name: "保存样式" }));
    expect(await screen.findByText(/该样式已在其他位置更新/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "刷新版本" }));
    await waitFor(() => expect(api.renderStyles.list).toHaveBeenCalledTimes(2));
    expect(name).toHaveProperty("value", "本地暖阳");
    fireEvent.click(screen.getByRole("button", { name: "保存样式" }));
    await waitFor(() => expect(api.renderStyles.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        display_name: "本地暖阳",
        expected_revision: 1,
      }),
    ));
  });

  it("keeps the editor mounted when one mood is toggled repeatedly in a batch", async () => {
    renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "编辑暖阳" }));
    const editorial = screen.getByRole("checkbox", { name: "editorial" });

    act(() => {
      editorial.click();
      editorial.click();
      editorial.click();
    });

    expect(screen.getByRole("dialog", { name: "编辑样式" })).toBeDefined();
    expect(editorial).toHaveProperty("checked", true);
  });

  it("never queues more than four moods during rapid selection", async () => {
    renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "编辑暖阳" }));
    const dialog = screen.getByRole("dialog", { name: "编辑样式" });

    act(() => {
      within(dialog).getByRole("checkbox", { name: "editorial" }).click();
      within(dialog).getByRole("checkbox", { name: "natural" }).click();
      within(dialog).getByRole("checkbox", { name: "playful" }).click();
    });

    expect(within(dialog).getAllByRole("checkbox").filter((input) =>
      (input as HTMLInputElement).checked
    )).toHaveLength(4);
  });

  it("keeps the editor mounted when a color input changes repeatedly in a batch", async () => {
    renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "编辑暖阳" }));
    const accent = screen.getByLabelText("强调色") as HTMLInputElement;
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;

    act(() => {
      valueSetter?.call(accent, "#123456");
      accent.dispatchEvent(new Event("input", { bubbles: true }));
      valueSetter?.call(accent, "#654321");
      accent.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(screen.getByRole("dialog", { name: "编辑样式" })).toBeDefined();
    expect(screen.getByText("#654321")).toBeDefined();
  });

});
