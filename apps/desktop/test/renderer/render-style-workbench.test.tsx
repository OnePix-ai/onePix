// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { templateBundleRefSchema, renderStyleRecordSchema } from "@onepix/domain";
import type { OnePixApi } from "../../src/preload/api.js";
import { RenderStyleWorkbench } from "../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const bundle = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
});
const tokens = {
  accent: "#FF5A36",
  ink: "#171717",
  muted: "#6B6B6B",
  surface: "#FFFFFF",
  title_size_px: 72,
};
const builtin = {
  agentMetadata: {
    compatibleInputs: ["image"] as const,
    summary: "编辑布局",
    tags: ["editorial"],
    visualTraits: ["warm"],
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
  render_style_id: `render_style_${"c".repeat(26)}`,
  revision: 0,
  schema_version: 1,
  tokens,
  updated_at: "2026-08-20T00:00:00.000Z",
});

afterEach(() => cleanup());

function renderWorkbench(proposal: unknown = {
  explanation: "删除暖阳",
  input: { expected_revision: 0, render_style_id: managed.render_style_id },
  kind: "remove",
}) {
  const api = {
    renderStyles: {
      create: vi.fn(async (input) => renderStyleRecordSchema.parse({
        ...input,
        bundle: managed.bundle,
        created_at: managed.created_at,
        render_style_id: `render_style_${"d".repeat(26)}`,
        revision: 0,
        schema_version: 1,
        updated_at: managed.updated_at,
      })),
      list: vi.fn(async () => ({ builtins: [builtin], managed: [managed] })),
      propose: vi.fn(async () => proposal),
      remove: vi.fn(async () => ({ removed: true as const })),
      update: vi.fn(async () => managed),
    },
    templates: {
      list: vi.fn(async () => [builtin]),
      preview: vi.fn(async () => { throw new Error("not needed"); }),
    },
  } as unknown as OnePixApi;
  render(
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
        onUseTemplate={() => undefined}
        useDisabled={false}
        utilityReady
      />
    </LocaleProvider>,
  );
  return api;
}

describe("RenderStyleWorkbench", () => {
  it("copies a built-in style through the bounded manual editor", async () => {
    const api = renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "复制杂志" }));
    expect(screen.getByRole("dialog", { name: "创建样式" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("样式名称"), { target: { value: "杂志副本" } });
    fireEvent.click(screen.getByRole("button", { name: "保存样式" }));
    await waitFor(() => expect(api.renderStyles.create).toHaveBeenCalledWith(
      expect.objectContaining({ display_name: "杂志副本" }),
    ));
  });

  it("requires confirmation before applying an Agent mutation", async () => {
    const api = renderWorkbench();
    fireEvent.click(await screen.findByRole("button", { name: "Agent 管理" }));
    fireEvent.change(screen.getByLabelText("Agent 指令"), {
      target: { value: "删除暖阳" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成提案" }));
    const dialog = await screen.findByRole("dialog", { name: "Agent 样式管理" });
    await screen.findByText("删除提案");
    expect(dialog.textContent).toContain("暖阳");
    expect(dialog.textContent).toContain(managed.render_style_id);
    expect(dialog.textContent).toContain("0");
    expect(api.renderStyles.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => expect(api.renderStyles.remove).toHaveBeenCalledWith({
      expected_revision: 0,
      render_style_id: managed.render_style_id,
    }));
  });

  it("shows every normalized create field before confirming an Agent proposal", async () => {
    const api = renderWorkbench({
      explanation: "创建醒目的暖色样式",
      input: {
        base_bundle: bundle,
        description: "Agent 描述",
        display_name: "Agent 新样式",
        tokens,
      },
      kind: "create",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Agent 管理" }));
    fireEvent.change(screen.getByLabelText("Agent 指令"), {
      target: { value: "创建醒目的暖色样式" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成提案" }));

    const dialog = await screen.findByRole("dialog", { name: "Agent 样式管理" });
    await screen.findByText("创建提案");
    for (const value of [
      builtin.displayName,
      bundle.id,
      bundle.version,
      bundle.digest,
      "Agent 新样式",
      "Agent 描述",
      tokens.accent,
      tokens.ink,
      tokens.muted,
      tokens.surface,
      String(tokens.title_size_px),
    ]) {
      expect(dialog.textContent).toContain(value);
    }
    expect(api.renderStyles.create).not.toHaveBeenCalled();
  });

  it("shows the exact target, revision, and replacement fields for an Agent update", async () => {
    const nextTokens = { ...tokens, accent: "#3366FF", title_size_px: 80 };
    const api = renderWorkbench({
      explanation: "更新暖阳",
      input: {
        description: "更新后的描述",
        display_name: "暖阳新版",
        expected_revision: managed.revision,
        render_style_id: managed.render_style_id,
        tokens: nextTokens,
      },
      kind: "update",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Agent 管理" }));
    fireEvent.change(screen.getByLabelText("Agent 指令"), { target: { value: "更新暖阳" } });
    fireEvent.click(screen.getByRole("button", { name: "生成提案" }));

    const dialog = await screen.findByRole("dialog", { name: "Agent 样式管理" });
    await screen.findByText("更新提案");
    for (const value of [
      managed.display_name,
      managed.render_style_id,
      String(managed.revision),
      "暖阳新版",
      "更新后的描述",
      nextTokens.accent,
      nextTokens.ink,
      nextTokens.muted,
      nextTokens.surface,
      String(nextTokens.title_size_px),
    ]) {
      expect(dialog.textContent).toContain(value);
    }
    expect(api.renderStyles.update).not.toHaveBeenCalled();
  });
});
