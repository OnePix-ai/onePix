import {resourceDescriptor, taskResourceApi} from "./task-resource-fixtures.js";
// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  historyPageSchema,
  templateSummarySchema,
} from "@onepix/contracts";
import { previewRefSchema } from "@onepix/domain";

import type { OnePixApi } from "../src/preload/api.js";

let App: typeof import("../src/renderer/src/App.js").default;

const TEMPLATE = templateSummarySchema.parse({
  agentMetadata: {
    compatibleInputs: ["image"],
    summary: "Editorial",
    tags: ["editorial"],
    visualTraits: ["minimal"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {},
  version: "1.0.0",
});

const ASSET_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  digest: "b".repeat(64),
  displayName: "Asset default",
  hidden: true,
  id: "onepix.1080x1920.asset-default",
});

const EMPTY_HISTORY = historyPageSchema.parse({
  items: [],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0,
    completed: 0,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: 0,
  },
  total: 0,
  total_pages: 0,
});

function localizedApi(settings: OnePixApi["settings"] = {
  get: async () => ({ ui_language: "zh-CN" }),
  update: async (snapshot) => snapshot,
}, app: OnePixApi["app"] = {
  openRepository: async () => undefined,
  copyVideoScreenshot: async () => undefined,
}): OnePixApi {
  let prepared = 0;
  return {
    agent: {
      activityForTask: async () => null,
      approveAndStart: async () => { throw new Error("Agent unavailable"); },
      cancel: async () => { throw new Error("Agent unavailable"); },
      current: async () => ({
        availability: { available: false, reason: "provider_unavailable" },
        session: null,
      }),
      importDocument: async () => { throw new Error("Agent unavailable"); },
      plan: async () => { throw new Error("Agent unavailable"); },
      reject: async () => { throw new Error("Agent unavailable"); },
      removeDocument: async () => undefined,
      subscribe: () => () => undefined,
    },
    taskSession: { list: async () => ({ schema_version: 1, items: [] }) } as unknown as OnePixApi["taskSession"],
    app,
    cliSkill: {
      status: async () => ({ mode: "packaged", agents: [] }),
      install: async (agentIds) => ({ installed: agentIds }),
      download: async () => ({ saved: false }),
    },
    batch: {
      cancel: async (batchId) => ({ batch_id: batchId }),
      start: async () => ({ batch_id: "batch_localized" }),
      subscribe: () => () => undefined,
    },
    health: { get: async () => ({}) },
    project: {
      list: async () => [],
      pickFolder: async () => undefined,
    } as unknown as OnePixApi["project"],
    history: {
      deleteTask: async () => ({
        schema_version: 1,
        status: "cancelled",
        task_id: "task_localized",
      }),
      exportTask: async () => ({ schema_version: 1, status: "cancelled" }),
      get: async () => {
        throw new Error("No selected task");
      },
      list: async () => EMPTY_HISTORY,
      resourceUsage: async () => ({
        active_execution_ms: 0,
        cache_eligible_lookups: null,
        cache_hits: null,
        first_response_ms: null,
        generation_requests: 0,
        input_tokens: null,
        output_tokens: null,
        schema_version: 1,
        token_reporting: "not_applicable",
      }),
      recoverDownload: vi.fn(),
      saveVideo: async () => ({ schema_version: 1, status: "cancelled" }),
    },
    taskResources: {
      ...taskResourceApi(),
      async settings({ action }) {
        const descriptor = resourceDescriptor("style.editorial", "style", "Editorial", 0);
        if (action.kind === "list") return { kind: "settings", value: { kind: "list", page: {
          schema_version: 1, scope: descriptor.ref.scope, query_digest: "a".repeat(64),
          system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0,
          total_count: 1, items: [descriptor],
        } } };
        if (action.kind === "get") return { kind: "settings", value: { kind: "get", descriptor, body_summary: { subtype: "style" } } };
        if (action.kind === "pending") return { kind: "settings", value: { kind: "pending", action: null, running: false } };
        if (action.kind === "effect_for_resource") return { kind: "settings", value: { kind: "effect_absent" } };
        if (action.kind === "changes") return { kind: "settings", value: { kind: "changes", page: {
          schema_version: 1, scope: descriptor.ref.scope, system_inventory_digest: "b".repeat(64),
          after_revision: 0, through_revision: 0, catalog_revision: 0, items: [],
        } } };
        throw Error(`Settings action ${action.kind} not configured in this localization fixture`);
      },
    },

    providers: {
      probeModelCapabilities: async () => { throw new Error("No probe in fixture"); },
      actionTransferCatalog: async () => [],
      capabilityCatalog: async () => ({ defaults: {}, entries: [] }),
      catalog: async () => [],
      create: async () => { throw new Error("No provider"); },
      i2vCatalog: async () => [],
      list: async () => [],
      settings: async () => ({
        global_model_settings: { agent_defaults: {}, defaults: {} },
        profiles: [],
      }),
      refreshModels: async () => {
        throw new Error("No provider");
      },
      refreshVoices: async () => {
        throw new Error("No provider");
      },
      remove: async () => { throw new Error("No provider"); },
      refreshWorkflows: async () => {
        throw new Error("No provider");
      },
      setCredential: async () => ({ credential_configured: true }),
      setAgentDefault: async () => { throw new Error("No provider"); },
      setDefault: async () => { throw new Error("No provider"); },
      setGlobalModelSettings: async () => { throw new Error("No provider"); },
      templates: async () => [],
      test: async () => {
        throw new Error("No provider");
      },
      update: async () => {
        throw new Error("No provider");
      },
      voices: async () => ({
        catalog: null,
        custom_voice_id_allowed: false,
      }),
      workflowCatalog: async () => [],
    },
    resource: {
      select: async () => ({}),
      selectAssets: async () => ({}),
      selectImages: async () => ({}),
    },
    settings,
    storage: {
      cacheStatus: async () => ({ bytes: 0, entries: 0 }),
      clearCache: async () => ({ cleared: true, removed: { bytes: 0, entries: 0 } }),
    },
    task: {
      cancel: async (taskId) => ({ task_id: taskId }),
      prepare: async () => ({ task_id: `task_localized_${String(++prepared)}` }),
      resume: async (taskId) => ({ task_id: taskId }),
      start: async (taskId) => ({ task_id: taskId }),
      subscribe: () => () => undefined,
    },

    templates: {
      list: async () => [TEMPLATE, ASSET_TEMPLATE],
      preview: async () => previewRefSchema.parse({
        digest: "c".repeat(64),
        expires_at: "2099-01-01T00:00:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_01j00000000000000000000000",
      }),
    },
    updates: {
      check: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      dismissReminder: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      download: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      get: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      restartAndInstall: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      subscribe: () => () => undefined,
    },
  };
}

beforeAll(async () => {
  App = (await import("../src/renderer/src/App.js")).default;
});

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("Renderer task localization", () => {
  it("renders the shell, system, styles, and task navigation in Simplified Chinese", async () => {
    const openRepository = vi.fn(async () => undefined);
    Object.defineProperty(window, "onePix", {
      configurable: true,
      value: localizedApi(undefined, { openRepository, copyVideoScreenshot: async () => undefined }),
    });
    render(<App />);

    const main = await screen.findByRole("main", { name: "onePix 工作台" });
    expect(main).toBeDefined();
    expect(screen.getByTestId("project-sidebar")).toBeDefined();
    expect(within(screen.getByTestId("project-sidebar")).getByText("项目")).toBeDefined();
    expect(screen.getByRole("button", { name: "新任务" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "记忆" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "执行服务" })).toBeDefined();
    expect(await screen.findByText("执行服务已就绪")).toBeDefined();

    await userEvent.click(within(screen.getByRole("navigation", { name: "配置" })).getByRole("button", { name: "资产" }));
    expect(await screen.findByRole("heading", { name: "资产" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "素材" }).getAttribute("aria-selected")).toBe("true");
    await userEvent.click(screen.getByRole("tab", { name: "样式" }));
    expect(screen.getByRole("tab", { name: "样式" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "样式" })).toBeDefined();
    expect(await screen.findByRole("table", { name: "样式目录" })).toBeDefined();
    expect(screen.getByRole("button", { name: "用于任务" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "用于任务" }));
    const otherGroupLabel = screen.getByText("其他");
    expect(otherGroupLabel.closest(".project-row-label")?.tagName).toBe("SPAN");
    expect(screen.queryByRole("button", { name: "其他" })).toBeNull();
    expect(screen.getByRole("button", { name: "收起其他" })).toBeDefined();
    expect(screen.getByRole("searchbox", { name: "搜索任务" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("heading", { name: "模型服务商" })).toBeDefined();
    expect(screen.getByRole("combobox", { name: "界面语言" })).toBeDefined();
    expect(within(main).queryByRole("heading", { name: "更新" })).toBeNull();
    expect(await screen.findByText("尚未配置服务商。")).toBeDefined();
    const openSettingsContext = screen.queryByRole("button", {
      name: "打开执行服务",
    });
    if (openSettingsContext !== null) await userEvent.click(openSettingsContext);
    const projectInformation = await screen.findByRole("region", {
      name: "关于 onePix",
    });
    const updates = within(projectInformation).getByRole("heading", { name: "更新" });
    expect(within(projectInformation).getByRole("button", { name: "检查更新" }))
      .toBeDefined();
    expect(within(projectInformation).getByText("当前版本 0.1.0")).toBeDefined();
    const cliSkill = within(projectInformation).getByRole("region", { name: "CLI Skill" });
    expect(await within(cliSkill).findByText("正式 Skill 调用本机 onePix CLI。")).toBeDefined();
    expect(within(cliSkill).getByRole("button", { name: "安装" })).toBeDefined();
    expect(within(cliSkill).getByRole("button", { name: "下载" })).toBeDefined();
    expect(within(projectInformation).getByRole("img", {
      name: "onePix / 一素 项目图标",
    })).toBeDefined();
    expect(within(projectInformation).getByText("GitHub")).toBeDefined();
    const repositoryLink = within(projectInformation).getByRole("link", {
      name: "https://github.com/OnePix-ai/onePix",
    });
    expect(repositoryLink.compareDocumentPosition(updates) &
      Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(updates.compareDocumentPosition(cliSkill) &
      Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(repositoryLink).toHaveProperty(
      "href",
      "https://github.com/OnePix-ai/onePix",
    );
    await userEvent.click(repositoryLink);
    expect(openRepository).toHaveBeenCalledOnce();
  });

  it("uses a system-first language select and persists the chosen option", async () => {
    const update = vi.fn<OnePixApi["settings"]["update"]>(async (snapshot) => snapshot);
    Object.defineProperty(window, "onePix", {
      configurable: true,
      value: localizedApi({ get: async () => ({}), update }),
    });
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const select = await screen.findByRole("combobox", { name: "Interface language" });
    expect([...select.querySelectorAll("option")].map(({ value }) => value))
      .toEqual(["system", "zh-CN", "en-US"]);
    expect(select).toHaveProperty("value", "system");

    await userEvent.selectOptions(select, "zh-CN");
    await waitFor(() => expect(update).toHaveBeenCalledWith({ ui_language: "zh-CN" }));
  });

  it("renders all six task creation sources in Simplified Chinese", async () => {
    Object.defineProperty(window, "onePix", {
      configurable: true,
      value: localizedApi(),
    });
    render(<App />);

    const taskBand = document.querySelector("#tasks");
    if (!(taskBand instanceof HTMLElement)) throw new Error("Tasks band missing");
    const tasks = within(taskBand);
    const manual = await tasks.findByRole("switch", { name: "手动参数" });
    await waitFor(() => expect(manual).not.toHaveProperty("disabled", true));
    await userEvent.click(manual);
    expect(await tasks.findByRole("heading", { name: "快速创作" })).toBeDefined();
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-CN"));
    expect(tasks.getByRole("group", { name: "创作来源" })).toBeDefined();
    expect(tasks.getByRole("button", { name: "文案" })).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "文案生成服务商" })).toBeDefined();
    expect(tasks.getByText("没有进行中的任务")).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();

    await userEvent.click(tasks.getByRole("button", { name: "素材" }));
    expect(await tasks.findByText("选择素材")).toBeDefined();
    expect(tasks.getByText("时长（秒）")).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "素材分析服务商" })).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "创作方向服务商" })).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();

    await userEvent.click(tasks.getByRole("button", { name: "数字人" }));
    expect(await tasks.findByRole("group", { name: "数字人模式" })).toBeDefined();
    expect(tasks.getByText("口播文案")).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "口播文案服务商" })).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "人物生成服务商" })).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();

    await userEvent.click(tasks.getByRole("button", { name: "图生视频" }));
    expect(await tasks.findByText("源图片")).toBeDefined();
    expect(tasks.getByText("动作提示词")).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();

    await userEvent.click(tasks.getByRole("button", { name: "动作迁移" }));
    expect(await tasks.findByText("角色图片")).toBeDefined();
    expect(tasks.getByText("参考视频")).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();

    await userEvent.click(tasks.getByRole("button", { name: "批量" }));
    expect(await tasks.findByText("主题列表")).toBeDefined();
    expect(tasks.getByRole("combobox", { name: "批量文案服务商" })).toBeDefined();
    expect(tasks.getByRole("button", { name: "创建" })).toBeDefined();
    expect(tasks.getByText("没有进行中的批量任务")).toBeDefined();
    const primaryActionLabels = [...taskBand.querySelectorAll("button.action-button")]
      .map((button) => button.textContent);
    expect(primaryActionLabels).toEqual(["创建"]);
    expect(taskBand.textContent).not.toContain("No active task");
    expect(primaryActionLabels).not.toContain("Create video");
    expect(primaryActionLabels).not.toContain("创建视频");
    expect(primaryActionLabels).not.toContain("Generate plan");
    expect(primaryActionLabels).not.toContain("生成计划");
  });
});
