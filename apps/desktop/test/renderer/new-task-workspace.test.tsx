// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AgentPlanRequestIpcV1,
  AgentDocumentViewV1,
  AgentSessionViewV1,
  RendererProjectSummaryV1,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import type {
  ResourceRef,
  TaskId,
  TaskTemplateDraftV1,
  TaskTemplateRecordV1,
} from "@onepix/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import {
  NewTaskWorkspace,
  scopedOnePixApi,
} from "../../src/renderer/src/features/tasks/NewTaskWorkspace.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import type { TaskFileReferenceTarget } from
  "../../src/renderer/src/features/tasks/task-file-reference.js";
import { taskTemplateEntryRequest } from
  "../../src/renderer/src/features/task-templates/task-template-entry.js";

const PROJECT_A = `project_${"a".repeat(26)}`;
const PROJECT_B = `project_${"b".repeat(26)}`;
const AGENT_CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
  model_display_name: "Planning model",
  model_id: "planning-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_display_name: "Planning provider",
  provider_id: "planning-provider",
}] as const;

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

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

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
      capabilityCatalog: vi.fn(async () => ({
        defaults: {},
        entries: [],
      })),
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
  const workspaceSelection = { draftRevision: 0, ...selection };
  const props: React.ComponentProps<typeof NewTaskWorkspace> = {
    api: harness.api,
    onActiveChange: vi.fn(),
    onOutputSelected: vi.fn(),
    onProjectCleared: vi.fn(),
    onProjectSelected: vi.fn(),
    onTitleChanged: vi.fn(),
    onWorkspaceLocked: vi.fn(),
    projects: PROJECTS,
    selection: workspaceSelection,
    utilityReady: true,
    workflowCatalogRevision: 0,
    ...overrides,
  };
  const localized = (
    nextSelection: typeof selection,
    nextOverrides: Partial<React.ComponentProps<typeof NewTaskWorkspace>> = {},
  ): React.JSX.Element => (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <NewTaskWorkspace
        {...props}
        {...nextOverrides}
        selection={{ draftRevision: 0, ...nextSelection }}
      />
    </LocaleProvider>
  );
  const rendered = render(localized(selection));
  return {
    harness,
    props,
    rerenderSelection: (nextSelection: typeof selection) =>
      rendered.rerender(localized(nextSelection)),
    rerenderWorkspace: (
      nextOverrides: Partial<React.ComponentProps<typeof NewTaskWorkspace>>,
    ) => rendered.rerender(localized(selection, nextOverrides)),
  };
}

function taskTemplate(
  draft: TaskTemplateDraftV1,
  taskTemplateIdSuffix: string,
): TaskTemplateRecordV1 {
  return {
    created_at: "2026-08-19T00:00:00.000Z",
    description: "可复用任务草稿",
    display_name: `模板 ${draft.kind}`,
    draft,
    project_id: PROJECT_A,
    revision: 0,
    schema_version: 1,
    task_display_title: `模板任务 ${draft.kind}`,
    task_template_id: `task_template_${taskTemplateIdSuffix.repeat(26)}`,
    updated_at: "2026-08-19T00:00:00.000Z",
  } as TaskTemplateRecordV1;
}

async function openTaskSettings(): Promise<HTMLButtonElement> {
  const settings = await screen.findByRole("button", { name: "任务设置" });
  if (settings.getAttribute("aria-expanded") !== "true") {
    await userEvent.setup().click(settings);
  }
  return settings as HTMLButtonElement;
}

async function switchToManualParameters(): Promise<HTMLButtonElement> {
  const manual = await screen.findByRole("switch", { name: "手动参数" });
  await waitFor(() => expect((manual as HTMLButtonElement).disabled).toBe(false));
  if (manual.getAttribute("aria-checked") !== "true") {
    await userEvent.setup().click(manual);
  }
  return manual as HTMLButtonElement;
}

afterEach(() => cleanup());

describe("NewTaskWorkspace", () => {
  it("applies and reapplies every safe project task-template draft without resources", async () => {
    const cases = [
      {
        assertPrimary: () => screen.getByRole("textbox", {
          name: "描述你想创作的内容",
        }),
        draft: { goal: "制作春季新品发布短片", kind: "agent" } as const,
        expected: "制作春季新品发布短片",
        selected: { checked: "false", name: "手动参数", role: "switch" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "文案" }),
        draft: {
          bgm_mode: "truncate",
          bgm_volume: 0.35,
          concurrency: 2,
          fps: 25,
          kind: "script",
          max_prompt_words: 72,
          min_prompt_words: 36,
          mode: "fixed",
          n_scenes: 8,
          speech_speed: 1.3,
          split_mode: "sentence",
          text: "模板文案内容",
          title: "模板标题",
        } as const,
        expected: "模板文案内容",
        resourceText: "无",
        selected: { name: "文案", role: "button" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "方向" }),
        draft: {
          intent: "突出轻盈质感",
          kind: "assets",
          target_duration_seconds: 42,
          title: "素材成片",
        } as const,
        expected: "突出轻盈质感",
        resourceText: "无",
        selected: { name: "素材", role: "button" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "口播文案" }),
        draft: {
          kind: "avatar",
          mode: "product",
          product_name: "轻盈跑鞋",
          script: "欢迎了解新品",
          speech_speed: 1.4,
          user_direction: "自然微笑",
          voice_id: "zh-CN-XiaoxiaoNeural",
        } as const,
        expected: "欢迎了解新品",
        resourceText: "无",
        selected: { name: "数字人", role: "button" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "动作提示词" }),
        draft: { kind: "motion", prompt: "缓慢推近并轻微环绕" } as const,
        expected: "缓慢推近并轻微环绕",
        resourceText: "尚未选择图片",
        selected: { name: "图生视频", role: "button" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "动作提示词" }),
        draft: { kind: "transfer", prompt: "保持人物节奏一致" } as const,
        expected: "保持人物节奏一致",
        resourceText: "未选择",
        selected: { name: "动作迁移", role: "button" as const },
      },
      {
        assertPrimary: () => screen.getByRole("textbox", { name: "主题列表" }),
        draft: {
          kind: "batch",
          max_prompt_words: 75,
          min_prompt_words: 40,
          n_scenes: 6,
          narration_max_words: 28,
          narration_min_words: 10,
          title_prefix: "春季系列",
          topics: "晨跑\n通勤",
        } as const,
        expected: "晨跑\n通勤",
        selected: { name: "批量", role: "button" as const },
      },
    ] satisfies readonly {
      readonly assertPrimary: () => HTMLElement;
      readonly draft: TaskTemplateDraftV1;
      readonly expected: string;
      readonly resourceText?: string;
      readonly selected: {
        readonly checked?: "false" | "true";
        readonly name: string;
        readonly role: "button" | "radio" | "switch";
      };
    }[];

    for (const [index, entry] of cases.entries()) {
      const template = taskTemplate(entry.draft, String.fromCharCode(97 + index));
      const request = taskTemplateEntryRequest(template, 1);
      const rendered = renderWorkspace({
        display_title: template.task_display_title,
        locked: false,
        output_policy: "project",
        project_id: PROJECT_A,
        reconfirmOutput: false,
      }, { taskTemplateEntry: request });

      const selected = await screen.findByRole(entry.selected.role, {
        name: entry.selected.name,
      });
      expect(selected.getAttribute(
        entry.selected.role === "button" ? "aria-pressed" : "aria-checked",
      )).toBe(entry.selected.checked ?? "true");
      const primary = entry.assertPrimary() as HTMLInputElement | HTMLTextAreaElement;
      expect(primary.value).toBe(entry.expected);
      if (entry.resourceText !== undefined) {
        expect(screen.getAllByText(entry.resourceText).length).toBeGreaterThan(0);
      }

      await userEvent.setup().clear(primary);
      await userEvent.setup().type(primary, "临时修改");
      rendered.rerenderWorkspace({
        taskTemplateEntry: taskTemplateEntryRequest(template, 2),
      });
      expect((entry.assertPrimary() as HTMLInputElement | HTMLTextAreaElement).value)
        .toBe(entry.expected);
      cleanup();
    }
  });

  it("publishes only the current Agent/direct file target and writes explicit references into visible inputs", async () => {
    let target: TaskFileReferenceTarget | undefined;
    const onFileReferenceTargetChange = vi.fn((next: TaskFileReferenceTarget | undefined) => {
      target = next;
    });
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    }, { onFileReferenceTargetChange });

    await waitFor(() => expect(target?.kind).toBe("agent"));
    const document: AgentDocumentViewV1 = {
      display_label: "项目创作说明.md",
      document_id: "document-project-context",
      scope: { id: "global", kind: "user" },
      source_sha256: "d".repeat(64),
    };
    await act(async () => {
      if (target?.kind !== "agent") throw new TypeError("Agent target missing");
      target.receive(document);
    });
    expect(screen.getByText("项目创作说明.md")).toBeDefined();

    await switchToManualParameters();
    await waitFor(() => {
      expect(target?.kind).toBe("direct");
      if (target?.kind === "direct") {
        expect(target.taskId).toBe("task_workspace_prepare");
        expect(target.accepts("audio/mpeg")).toBe(true);
        expect(target.accepts("image/png")).toBe(false);
      }
    });
    const referenced = {
      displayName: "旁白参考.mp3",
      mediaType: "audio/mpeg",
      resource: {
        digest: "e".repeat(64),
        id: `res_${"r".repeat(26)}`,
        schema_version: 1,
        task_id: "task_workspace_prepare" as TaskId,
      } as ResourceRef,
    };
    await act(async () => {
      if (target?.kind !== "direct") throw new TypeError("Direct target missing");
      target.receive(referenced);
    });
    await userEvent.click(screen.getByText("高级"));
    expect(screen.getByText("旁白参考.mp3")).toBeDefined();
  });

  it("withdraws the Agent file target during planning and awaiting approval", async () => {
    let target: TaskFileReferenceTarget | undefined;
    const planned = deferred<AgentSessionViewV1>();
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        provider_profile_id: "provider_profile_01j00000000000000000000000",
      },
      session: null,
    });
    harness.agentPlan.mockReturnValue(planned.promise);
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    }, {
      api: harness.api,
      onFileReferenceTargetChange: (next) => {
        target = next;
      },
    });
    const user = userEvent.setup();
    await waitFor(() => expect(target?.kind).toBe("agent"));
    await user.type(
      await screen.findByRole("textbox", { name: "描述你想创作的内容" }),
      "制作一支春季新品短片",
    );
    await user.click(screen.getByRole("button", { name: "生成计划" }));
    await waitFor(() => expect(target).toBeUndefined());

    await act(async () => planned.resolve({
      agent_session_id: "agent_session_workspace",
      owner_token: "agent_owner_workspace",
      revision: 1,
      status: "awaiting_approval",
    } as AgentSessionViewV1));
    await waitFor(() => expect(target).toBeUndefined());
  });

  it("passes selected project and deduplicated global document scopes into Agent planning", async () => {
    let target: TaskFileReferenceTarget | undefined;
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        provider_profile_id: "provider_profile_01j00000000000000000000000",
      },
      session: null,
    });
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      project_id: PROJECT_A,
      reconfirmOutput: false,
    }, {
      api: harness.api,
      onFileReferenceTargetChange: (next) => {
        target = next;
      },
    });
    await waitFor(() => expect(target?.kind).toBe("agent"));
    const references = [
      {
        display_label: "全局规范.md",
        document_id: "document-global-guide",
        scope: { id: "global", kind: "user" as const },
        source_sha256: "c".repeat(64),
      },
    ] satisfies readonly AgentDocumentViewV1[];
    for (const reference of references) {
      await act(async () => {
        if (target?.kind !== "agent") throw new TypeError("Agent target missing");
        target.receive(reference);
      });
      await screen.findByText(reference.display_label);
    }

    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "描述你想创作的内容" }),
      "按项目简报制作短片",
    );
    await user.click(screen.getByRole("button", { name: "生成计划" }));
    await waitFor(() => expect(harness.agentPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          context_scopes: [
            { id: "global", kind: "user" },
            { id: PROJECT_A, kind: "project" },
          ],
        }),
      }),
    ));
  });

  it("applies one Avatar image reference to only the first empty role", async () => {
    let target: TaskFileReferenceTarget | undefined;
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    }, {
      onFileReferenceTargetChange: (next) => {
        target = next;
      },
    });
    await switchToManualParameters();
    await userEvent.click(await screen.findByRole("button", { name: "数字人" }));
    await waitFor(() => expect(target?.kind).toBe("direct"));

    await act(async () => {
      if (target?.kind !== "direct") throw new TypeError("Direct target missing");
      target.receive({
        displayName: "人物.png",
        mediaType: "image/png",
        resource: {
          digest: "f".repeat(64),
          id: `res_${"i".repeat(26)}`,
          schema_version: 1,
          task_id: target.taskId,
        } as ResourceRef,
      });
    });

    const character = screen.getByRole("button", { name: "选择人物" })
      .closest(".role-picker");
    const product = screen.getByRole("button", { name: "选择商品" })
      .closest(".role-picker");
    expect(within(character as HTMLElement).getByText("已选择")).toBeDefined();
    expect(within(product as HTMLElement).getByText("无")).toBeDefined();
  });

  it("starts as an Agent conversation with task settings collapsed into its composer", async () => {
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    });

    const manual = screen.getByRole("switch", { name: "手动参数" });
    expect(manual.getAttribute("aria-checked")).toBe("false");
    const composer = screen.getByRole("group", { name: "Agent 创作区" });
    const settings = within(composer).getByRole("button", { name: "任务设置" });
    expect(settings.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("textbox", { name: "任务名称" })).toBeNull();
    expect(within(composer).getByRole("textbox", {
      name: "描述你想创作的内容",
    })).toBeDefined();
    expect(within(settings).getByText("未选择项目")).toBeDefined();
    expect(within(settings).getByText("全局空间")).toBeDefined();

    await userEvent.setup().click(settings);
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    expect((screen.getByRole("textbox", { name: "任务名称" }) as HTMLInputElement).value)
      .toBe("新任务");
    expect((screen.getByRole("combobox", { name: "项目（可选）" }) as HTMLSelectElement).value)
      .toBe("");
  });

  it("turns an Agent suggestion into an editable conversation goal", async () => {
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    });

    const goal = await screen.findByRole("textbox", { name: "描述你想创作的内容" });
    await userEvent.setup().click(screen.getByRole("button", {
      name: "制作一支新品发布短片",
    }));
    expect((goal as HTMLTextAreaElement).value).toBe("制作一支新品发布短片");
    expect(document.activeElement).toBe(goal);
  });

  it("keeps the workspace editable while Agent restores its current session", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockImplementation(() =>
      new Promise(() => undefined)
    );
    const onWorkspaceLocked = vi.fn();
    const rendered = renderWorkspace({
      display_title: "新任务",
      locked: false,
      output_policy: "global",
      reconfirmOutput: false,
    }, {
      api: harness.api,
      onOpenTemplates: vi.fn(),
      onWorkspaceLocked,
    });

    expect((screen.getByRole("switch", {
      name: "手动参数",
    }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", {
      name: "渲染样式",
    }) as HTMLButtonElement).disabled).toBe(true);
    rendered.rerenderWorkspace({
      templateEntry: {
        digest: "a".repeat(64),
        id: "editorial",
        requestId: 1,
        version: "1.0.0",
      },
    });
    expect(screen.getByRole("textbox", {
      name: "描述你想创作的内容",
    })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "文案" })).toBeNull();
    await openTaskSettings();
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
    await switchToManualParameters();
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
        capability_catalog: AGENT_CAPABILITY_CATALOG,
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

    await openTaskSettings();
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
    await openTaskSettings();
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
    await openTaskSettings();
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
    await openTaskSettings();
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
    await openTaskSettings();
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
    await switchToManualParameters();
    for (const name of ["文案", "素材", "数字人", "图生视频", "动作迁移", "批量"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });

  it("submits Smart planning through the same project workspace and locks the draft", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: AGENT_CAPABILITY_CATALOG,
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
