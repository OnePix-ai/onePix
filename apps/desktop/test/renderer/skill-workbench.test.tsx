// @vitest-environment happy-dom

import type { RendererLibraryDetailV1, RendererLibraryPageV1 } from "@onepix/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCallback, useState } from "react";

import type { OnePixApi } from "../../src/preload/api.js";
import { SkillWorkbench } from "../../src/renderer/src/features/libraries/SkillWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const NOW = "2026-08-15T11:00:00.000Z";
const MANIFEST = {
  allowed_tools: [
    { id: "library.read", version: "1.0.0" },
    { id: "library.draft-upsert", version: "1.0.0" },
  ],
  approval_policy: "explicit-before-start" as const,
  execution: {
    allowed_commands: [
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
    ],
    completion_artifact_kinds: ["configuration-receipt"],
    max_retries: 1,
    max_turns: 8,
    worker_role: "library-management-worker",
  },
  id: "library-management",
  input_schema: {
    additionalProperties: false,
    properties: { kind: { const: "library-management", type: "string" } },
    required: ["kind"],
    type: "object",
  },
  instructions: "只读取摘要并创建声明式草稿。",
  output_schema: {
    additionalProperties: false,
    properties: { kind: { const: "candidate", type: "string" } },
    required: ["kind"],
    type: "object",
  },
  pipeline: { id: "standard", version: "1.0.0" },
  retrieval_scopes: ["global", "project"],
  schema_version: 1 as const,
  version: "1.0.0" as const,
};
const RECORD = {
  created_at: NOW,
  id: "skill.library-management",
  kind: "skill" as const,
  definition: { kind: "manifest-v1" as const, manifest: MANIFEST },
  origin: "packaged" as const,
  revision: 0,
  schema_version: 1 as const,
  scope: { kind: "global" as const },
  status: "active" as const,
  updated_at: NOW,
  validation_issues: [],
};

function page(status: "active" | "disabled" | "draft" | "invalid" = "active"): RendererLibraryPageV1 {
  return {
    items: [{
      display_name: MANIFEST.id,
      id: RECORD.id,
      kind: "skill",
      origin: status === "active" ? "packaged" : status === "disabled" ? "human-created" : "agent-created",
      revision: status === "active" ? 0 : 1,
      schema_version: 1,
      scope: { kind: "global" },
      status,
      updated_at: NOW,
      version: MANIFEST.version,
    }],
    schema_version: 1,
    total: 1,
  };
}

function harness(status: "active" | "disabled" | "draft" | "invalid" = "active") {
  const record = status === "invalid"
    ? {
      ...RECORD,
      origin: "agent-created" as const,
      revision: 1,
      status: "invalid" as const,
      validation_issues: ["skill.unknown_tool"],
    }
    : status === "draft"
    ? { ...RECORD, origin: "agent-created" as const, revision: 1, status: "draft" as const }
    : status === "disabled"
    ? {
      ...RECORD,
      origin: "human-created" as const,
      packaged_ref: { id: RECORD.id, version: MANIFEST.version },
      revision: 1,
      status: "disabled" as const,
    }
    : RECORD;
  const library = {
    approve: vi.fn<OnePixApi["library"]["approve"]>(async () => ({
      record: RECORD,
      schema_version: 1,
      status: "applied",
    })),
    deny: vi.fn<OnePixApi["library"]["deny"]>(async () => ({ denied: true })),
    get: vi.fn<OnePixApi["library"]["get"]>(async () => ({
      audit: [],
      record,
      schema_version: 1,
    } as RendererLibraryDetailV1)),
    history: vi.fn<OnePixApi["library"]["history"]>(async () => []),
    list: vi.fn<OnePixApi["library"]["list"]>(async () => page(status)),
    pending: vi.fn(async () => [{
      actor: "agent" as const,
      approval_id: "approval.skill.activate",
      created_at: NOW,
      expected_revision: 0,
      expires_at: "2026-08-16T11:00:00.000Z",
      operation: "activate" as const,
      record_id: RECORD.id,
      schema_version: 1 as const,
    }]),
    mutate: vi.fn<OnePixApi["library"]["mutate"]>(async () => status === "invalid"
      ? {
        issues: ["skill.unknown_tool"],
        record,
        schema_version: 1,
        status: "invalid",
      }
      : { record: RECORD, schema_version: 1, status: "applied" }),
  } as unknown as OnePixApi["library"];
  return library;
}

function renderWorkbench(api: OnePixApi["library"]) {
  const onDetailChange = vi.fn<(detail: React.ReactNode | undefined) => void>();
  function SkillHost(): React.JSX.Element {
    const [publishedDetail, setPublishedDetail] = useState<React.ReactNode>();
    const publishDetail = useCallback((next: React.ReactNode | undefined) => {
      setPublishedDetail(next);
      onDetailChange(next);
    }, []);
    return (
      <>
        <SkillWorkbench api={api} onDetailChange={publishDetail} projects={[]} utilityReady />
        <aside data-testid="skill-detail-host">{publishedDetail}</aside>
      </>
    );
  }
  render(
    <LocaleProvider
      settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async (value) => value }}
      systemLanguages={["zh-CN"]}
    >
      <SkillHost />
    </LocaleProvider>,
  );
  return onDetailChange;
}

afterEach(() => cleanup());

describe("SkillWorkbench", () => {
  it("keeps the legacy direct header layout when no explanation is configured", async () => {
    renderWorkbench(harness());

    const heading = await screen.findByRole("heading", { name: "技能库" });
    expect(heading.parentElement?.className).toBe("library-workbench-heading");
  });

  it("lists declarative source, status, version, Pipeline, Tools, scopes, and validation", async () => {
    renderWorkbench(harness());
    const list = await screen.findByRole("list", { name: "技能列表" });
    expect(within(list).getByText("内置")).toBeDefined();
    expect(within(list).getByText("已启用")).toBeDefined();
    expect(within(list).getByText("1.0.0")).toBeDefined();
    expect(within(list).getByText("standard@1.0.0")).toBeDefined();
    expect(within(list).getByText("library.read@1.0.0, library.draft-upsert@1.0.0"))
      .toBeDefined();
    expect(within(list).getByText("global, project")).toBeDefined();
    expect(within(list).getByText("验证通过")).toBeDefined();
    const edit = within(list).getByRole("button", { name: "编辑 library-management" });
    const remove = within(list).getByRole("button", { name: "停用 library-management" });
    expect(edit.textContent).toBe("");
    expect(remove.textContent).toBe("");
    expect(await screen.findByRole("form", { name: "技能详情" })).toBeDefined();
    expect((screen.getByRole("button", { name: "启用技能" }) as HTMLButtonElement).disabled)
      .toBe(true);
  });

  it("edits only SkillManifestV1 fields and parses portable schema JSON without executing it", async () => {
    const api = harness();
    renderWorkbench(api);
    await screen.findByText("library-management");
    expect(await screen.findByRole("form", { name: "技能详情" })).toBeDefined();
    expect(screen.getByLabelText("输入 Schema（JSON）")).toBeDefined();
    expect(screen.getByLabelText("输出 Schema（JSON）")).toBeDefined();
    expect(screen.queryByLabelText(/路径|命令|脚本/u)).toBeNull();

    const input = screen.getByLabelText("输入 Schema（JSON）");
    await userEvent.clear(input);
    fireEvent.change(input, { target: { value: "{" } });
    expect(screen.getByRole("alert").textContent).toContain("JSON 格式无效");
    expect((screen.getByRole("button", { name: "保存技能草稿" }) as HTMLButtonElement).disabled)
      .toBe(true);
    expect(api.mutate).not.toHaveBeenCalled();

  });

  it("rejects parseable JSON that is not a valid portable Skill manifest", async () => {
    const api = harness();
    renderWorkbench(api);
    const input = await screen.findByLabelText("输入 Schema（JSON）");
    fireEvent.change(input, { target: { value: "[]" } });
    expect(screen.getByRole("alert").textContent).toContain("草稿无效");
    expect((screen.getByRole("button", { name: "保存技能草稿" }) as HTMLButtonElement).disabled)
      .toBe(true);
    expect(api.mutate).not.toHaveBeenCalled();
  });

  it("requires an explicit execution policy when creating a Skill", async () => {
    const api = harness();
    renderWorkbench(api);
    await userEvent.click(screen.getByRole("button", { name: "新建技能" }));
    await userEvent.type(screen.getByLabelText("技能 ID"), "new-skill");
    await userEvent.type(screen.getByLabelText("说明"), "Create a declarative Skill.");
    fireEvent.change(screen.getByLabelText("Tools（JSON）"), { target: { value: "[]" } });
    fireEvent.change(screen.getByLabelText("执行策略（JSON）"), { target: { value: JSON.stringify({
      allowed_commands: [{ id: "library.read", version: "1.0.0" }],
      completion_artifact_kinds: ["configuration-receipt"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "library-management-worker",
    }) } });

    const save = screen.getByRole("button", { name: "保存技能草稿" });
    expect(save).toHaveProperty("disabled", false);
    await userEvent.click(save);
    expect(api.mutate).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({
        manifest: expect.objectContaining({
          execution: {
            allowed_commands: [{ id: "library.read", version: "1.0.0" }],
            completion_artifact_kinds: ["configuration-receipt"],
            max_retries: 1,
            max_turns: 8,
            worker_role: "library-management-worker",
          },
        }),
      }),
    }));
  });

  it("keeps activation fail-closed until the persisted approval snapshot succeeds", async () => {
    const api = harness("draft");
    let rejectPending: ((error: Error) => void) | undefined;
    vi.mocked(api.pending).mockReturnValue(new Promise((_, reject) => {
      rejectPending = reject;
    }));
    renderWorkbench(api);
    const activate = await screen.findByRole("button", { name: "启用技能" });
    expect((activate as HTMLButtonElement).disabled).toBe(true);
    rejectPending?.(new Error("approval authority unavailable"));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "资料库暂时不可用");
    expect((activate as HTMLButtonElement).disabled).toBe(true);
  });

  it("enables a valid draft only after a successful empty approval snapshot", async () => {
    const api = harness("draft");
    vi.mocked(api.pending).mockResolvedValue([]);
    renderWorkbench(api);
    const activate = await screen.findByRole("button", { name: "启用技能" });
    await waitFor(() => expect((activate as HTMLButtonElement).disabled).toBe(false));
  });

  it("keeps invalid drafts visible with stable issues and disables activation", async () => {
    renderWorkbench(harness("invalid"));
    const list = await screen.findByRole("list", { name: "技能列表" });
    expect(within(list).getByText("草稿无效")).toBeDefined();
    expect(within(list).getByText("未知工具")).toBeDefined();
    await screen.findByRole("form", { name: "技能详情" });
    expect((screen.getByRole("button", { name: "启用技能" }) as HTMLButtonElement).disabled)
      .toBe(true);
  });

  it("restores a disabled built-in Skill instead of disabling it again", async () => {
    const api = harness("disabled");
    renderWorkbench(api);
    const list = await screen.findByRole("list", { name: "技能列表" });
    expect(within(list).getByText("已停用")).toBeDefined();
    expect(within(list).queryByRole("button", { name: "停用 library-management" })).toBeNull();
    await userEvent.click(within(list).getByRole("button", { name: "恢复 library-management" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 1,
      operation: "restore",
      record_id: RECORD.id,
      schema_version: 1,
    }));
  });

  it("loads persisted Agent approvals and applies Approve or Deny with the exact actor/action summary", async () => {
    const api = harness();
    renderWorkbench(api);
    const approvals = await screen.findByRole("region", { name: "待审批操作" });
    expect(within(approvals).getByText("Agent 请求 · 启用 · skill.library-management · 修订 0"))
      .toBeDefined();
    await userEvent.click(within(approvals).getByRole("button", { name: "批准 Agent 启用 skill.library-management" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith("approval.skill.activate"));
    await waitFor(() => expect(vi.mocked(api.list).mock.calls.length).toBeGreaterThan(1));

    await userEvent.click(within(approvals).getByRole("button", { name: "拒绝 Agent 启用 skill.library-management" }));
    await waitFor(() => expect(api.deny).toHaveBeenCalledWith("approval.skill.activate"));
  });

  it("keeps an approval conflict visible with the current revision", async () => {
    const api = harness();
    vi.mocked(api.approve).mockResolvedValueOnce({
      current: { ...RECORD, revision: 2 },
      schema_version: 1,
      status: "conflict",
    });
    renderWorkbench(api);
    const approvals = await screen.findByRole("region", { name: "待审批操作" });
    await userEvent.click(within(approvals).getByRole("button", { name: "批准 Agent 启用 skill.library-management" }));
    expect((await within(approvals).findByRole("alert")).textContent).toContain("当前修订 2");
  });

  it("keeps declarative fields through a revision conflict and retries the current revision", async () => {
    const api = harness();
    vi.mocked(api.mutate).mockResolvedValueOnce({
      current: { ...RECORD, revision: 1 },
      schema_version: 1,
      status: "conflict",
    });
    renderWorkbench(api);
    await screen.findByRole("list", { name: "技能列表" });
    const instructions = await screen.findByLabelText("说明");
    await userEvent.clear(instructions);
    await userEvent.type(instructions, "保留我的声明式草稿");
    await userEvent.click(screen.getByRole("button", { name: "保存技能草稿" }));

    expect(await screen.findByText("记录已更新，当前修订 1")).toBeDefined();
    expect((instructions as HTMLTextAreaElement).value).toBe("保留我的声明式草稿");
    expect(screen.getByRole("button", { name: "重试保存" })).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "保留草稿值" }));
    await userEvent.click(screen.getByRole("button", { name: "重试保存" }));
    expect(api.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_revision: 1,
      record: expect.objectContaining({
        manifest: expect.objectContaining({
          execution: MANIFEST.execution,
          instructions: "保留我的声明式草稿",
        }),
      }),
    }));
  });
});
