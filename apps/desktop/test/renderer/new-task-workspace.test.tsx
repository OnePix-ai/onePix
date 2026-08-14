// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AgentPlanRequestIpcV1,
  RendererProjectSummaryV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import {
  NewTaskWorkspace,
  scopedOnePixApi,
} from "../../src/renderer/src/features/tasks/NewTaskWorkspace.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT_A = `project_${"a".repeat(26)}`;
const PROJECT_B = `project_${"b".repeat(26)}`;

const PROJECTS = [
  {
    availability: "available",
    display_name: "春季新品",
    project_id: PROJECT_A,
    revision: 1,
    schema_version: 1,
  },
  {
    availability: "missing",
    display_name: "失联目录",
    project_id: PROJECT_B,
    revision: 2,
    schema_version: 1,
  },
] as const satisfies readonly RendererProjectSummaryV1[];

function apiHarness() {
  const taskStart = vi.fn<OnePixApi["task"]["start"]>(async (taskId) => ({ task_id: taskId }));
  const batchStart = vi.fn<OnePixApi["batch"]["start"]>(async () => ({ batch_id: "batch_workspace" }));
  const agentPlan = vi.fn<OnePixApi["agent"]["plan"]>(async () => {
    throw new Error("not needed for adapter assertion");
  });
  const api = {
    agent: {
      approveAndStart: vi.fn(),
      cancel: vi.fn(),
      current: vi.fn(async () => ({
        availability: { available: false, reason: "provider_unavailable" },
        session: null,
      })),
      importDocument: vi.fn(),
      plan: agentPlan,
      reject: vi.fn(),
      removeDocument: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    },
    batch: {
      cancel: vi.fn(),
      start: batchStart,
      subscribe: vi.fn(() => () => undefined),
    },
    providers: {
      actionTransferCatalog: vi.fn(async () => []),
      i2vCatalog: vi.fn(async () => []),
      workflowCatalog: vi.fn(async () => []),
    },
    resource: {
      select: vi.fn(async () => ({})),
      selectAssets: vi.fn(async () => ({})),
      selectImages: vi.fn(async () => ({})),
    },
    task: {
      cancel: vi.fn(),
      prepare: vi.fn(async () => ({ task_id: "task_workspace_prepare" })),
      resume: vi.fn(),
      start: taskStart,
      subscribe: vi.fn(() => () => undefined),
    },
    templates: { list: vi.fn(async () => []) },
  } as unknown as OnePixApi;
  return { agentPlan, api, batchStart, taskStart };
}

function renderWorkspace(
  selection: TaskWorkspaceSelectionV1 & {
    readonly locked: boolean;
    readonly reconfirmOutput: boolean;
  },
  overrides: Partial<React.ComponentProps<typeof NewTaskWorkspace>> = {},
) {
  const harness = apiHarness();
  const props: React.ComponentProps<typeof NewTaskWorkspace> = {
    api: harness.api,
    onActiveChange: vi.fn(),
    onOutputSelected: vi.fn(),
    onProjectCleared: vi.fn(),
    onProjectSelected: vi.fn(),
    onTitleChanged: vi.fn(),
    onWorkspaceLocked: vi.fn(),
    projects: PROJECTS,
    selection,
    utilityReady: true,
    workflowCatalogRevision: 0,
    ...overrides,
  };
  const localized = (
    nextSelection: typeof selection,
  ): React.JSX.Element => (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <NewTaskWorkspace {...props} selection={nextSelection} />
    </LocaleProvider>
  );
  const rendered = render(localized(selection));
  return {
    harness,
    props,
    rerenderSelection: (nextSelection: typeof selection) =>
      rendered.rerender(localized(nextSelection)),
  };
}

afterEach(() => cleanup());

describe("NewTaskWorkspace", () => {
  it("starts without a project and exposes only global output before the existing task forms", async () => {
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    });

    const project = await screen.findByRole("combobox", { name: "项目（可选）" });
    expect((project as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("radio", { name: "全局空间" }).getAttribute("aria-checked"))
      .toBe("true");
    expect(screen.queryByRole("radio", { name: "项目目录 / 生成结果" })).toBeNull();
    const smart = screen.getByRole("radio", { name: "智能" });
    expect(smart.getAttribute("aria-checked")).toBe("true");
    expect(smart.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    expect(project.compareDocumentPosition(screen.getByRole("textbox", {
      name: "描述你想创作的内容",
    })) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("keeps the workspace editable while Agent restores its current session", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockImplementation(() =>
      new Promise(() => undefined)
    );
    const onWorkspaceLocked = vi.fn();
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    }, {
      api: harness.api,
      onWorkspaceLocked,
    });

    const title = await screen.findByRole("textbox", { name: "任务名称" });
    expect((title as HTMLInputElement).disabled).toBe(false);
    expect(onWorkspaceLocked).not.toHaveBeenCalled();
  });

  it("keeps direct form preparation stable while editable workspace fields change", async () => {
    const initial = {
      display_title: "新任务",
      locked: false,
      output_policy: "global" as const,
      reconfirmOutput: false,
    };
    const rendered = renderWorkspace(initial);
    await userEvent.setup().click(await screen.findByRole("radio", { name: "手动" }));
    await waitFor(() => expect(rendered.harness.api.task.prepare).toHaveBeenCalledTimes(1));

    rendered.rerenderSelection({ ...initial, display_title: "春季新品短片" });
    rendered.rerenderSelection({
      ...initial,
      display_title: "春季新品短片",
      output_policy: "project",
      project_id: PROJECT_A,
    });

    await waitFor(() => expect(rendered.harness.api.task.prepare).toHaveBeenCalledTimes(1));
  });

  it("blocks creation after project removal until global output is explicitly reconfirmed", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockResolvedValue({
      availability: {
        available: true,
        provider_profile_id: "provider_profile_01j00000000000000000000000",
      },
      session: null,
    });
    const rendered = renderWorkspace({
      display_title: "项目已移除任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: true,
    }, { api: harness.api });
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("textbox", { name: "描述你想创作的内容" }),
      "继续创作已移除项目中的任务",
    );
    const plan = screen.getByRole("button", { name: "生成计划" });
    await waitFor(() => expect((plan as HTMLButtonElement).disabled).toBe(true));

    await user.click(screen.getByRole("radio", { name: "全局空间" }));
    expect(rendered.props.onOutputSelected).toHaveBeenCalledWith("global");
  });

  it("selects an available project with recommended project output and clearing immediately forces global", async () => {
    const { props } = renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    });
    const user = userEvent.setup();
    const project = await screen.findByRole("combobox", { name: "项目（可选）" });
    await user.selectOptions(project, PROJECT_A);
    expect(props.onProjectSelected).toHaveBeenCalledWith(PROJECT_A);

    cleanup();
    const selected = renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
      output_policy: "project",
      project_id: PROJECT_A,
      reconfirmOutput: false,
    });
    expect((await screen.findByRole("radio", { name: "项目目录 / 生成结果" }))
      .getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "全局空间" })).toBeDefined();
    await userEvent.setup().selectOptions(
      screen.getByRole("combobox", { name: "项目（可选）" }),
      "",
    );
    expect(selected.props.onProjectCleared).toHaveBeenCalledTimes(1);
  });

  it("keeps a missing project visible while project output is disabled and reports relocation/removal requirement", async () => {
    renderWorkspace({
      display_title: "失联项目任务",
      locked: false,
      output_policy: "global",
      project_id: PROJECT_B,
      reconfirmOutput: false,
    });
    const projectOutput = await screen.findByRole("radio", {
      name: "项目目录 / 生成结果",
    });
    expect((projectOutput as HTMLButtonElement).disabled).toBe(true);
    const warning = screen.getAllByRole("status").find(({ textContent }) =>
      textContent?.includes("目录不可用")
    );
    expect(warning?.textContent).toContain("目录不可用");
    expect(warning?.textContent).toContain("重新定位或移除项目");
  });

  it("locks title/project/output without losing all six manual creation entries", async () => {
    renderWorkspace({
      display_title: "锁定任务",
      locked: true,
      output_policy: "project",
      project_id: PROJECT_A,
      reconfirmOutput: false,
    });
    expect((await screen.findByRole("textbox", { name: "任务名称" }) as HTMLInputElement).disabled)
      .toBe(true);
    expect((screen.getByRole("combobox", { name: "项目（可选）" }) as HTMLSelectElement).disabled)
      .toBe(true);
    expect((screen.getByRole("radio", { name: "全局空间" }) as HTMLButtonElement).disabled)
      .toBe(true);

    cleanup();
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "手动" }));
    for (const name of ["文案", "素材", "数字人", "图生视频", "动作迁移", "批量"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });

  it("submits Smart planning through the same project workspace and locks the draft", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockResolvedValue({
      availability: {
        available: true,
        provider_profile_id: "provider_profile_01j00000000000000000000000",
      },
      session: null,
    });
    const onWorkspaceLocked = vi.fn();
    renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
      output_policy: "project",
      project_id: PROJECT_A,
      reconfirmOutput: false,
    }, {
      api: harness.api,
      onWorkspaceLocked,
    });
    const user = userEvent.setup();
    const goal = await screen.findByRole("textbox", { name: "描述你想创作的内容" });
    await user.type(goal, "制作一支春季新品短片");
    await waitFor(() => expect(screen.getByRole("button", { name: "生成计划" }))
      .not.toHaveProperty("disabled", true));
    await user.click(screen.getByRole("button", { name: "生成计划" }));

    await waitFor(() => expect(harness.agentPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: {
          display_title: "春季新品短片",
          output_policy: "project",
          project_id: PROJECT_A,
        },
      }),
    ));
    await waitFor(() => expect(onWorkspaceLocked).toHaveBeenCalledTimes(1));
  });
});

describe("scopedOnePixApi", () => {
  it("attaches the same immutable workspace to direct, batch, and Agent starts", async () => {
    const harness = apiHarness();
    const workspace = Object.freeze({
      display_title: "春季新品短片",
      output_policy: "project" as const,
      project_id: PROJECT_A,
    });
    const scoped = scopedOnePixApi(harness.api, workspace);
    const directInput = { pipeline_id: "standard" } as never;
    const batchInput = { topics: ["launch"] } as never;
    const agentInput = {
      request: { goal: "Create launch video" },
      workspace: { display_title: "被覆盖", output_policy: "global" },
    } as AgentPlanRequestIpcV1;

    await scoped.task.start("task_workspace_direct", directInput);
    await scoped.batch.start(batchInput);
    await expect(scoped.agent.plan(agentInput)).rejects.toThrow("not needed");

    expect(harness.taskStart).toHaveBeenCalledWith(
      "task_workspace_direct",
      directInput,
      workspace,
    );
    expect(harness.batchStart).toHaveBeenCalledWith(batchInput, workspace);
    expect(harness.agentPlan).toHaveBeenCalledWith({
      ...agentInput,
      workspace,
    });
  });
});
