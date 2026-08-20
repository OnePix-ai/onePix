// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import type { TaskTemplateRecordV1 } from "@onepix/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OnePixApiError, type OnePixApi } from "../../src/preload/api.js";
import { TaskTemplateWorkbench } from
  "../../src/renderer/src/features/task-templates/TaskTemplateWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT_A = `project_${"a".repeat(26)}` as const;
const PROJECT_B = `project_${"b".repeat(26)}` as const;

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

const SCRIPT_TEMPLATE = {
  created_at: "2026-08-19T00:00:00.000Z",
  description: "发布会标准文案",
  display_name: "春季发布",
  draft: {
    bgm_mode: "loop",
    bgm_volume: 0.2,
    concurrency: 1,
    fps: 30,
    kind: "script",
    max_prompt_words: 60,
    min_prompt_words: 30,
    mode: "generate",
    n_scenes: 5,
    speech_speed: 1.2,
    split_mode: "paragraph",
    text: "发布会开场文案",
    title: "春季发布",
  },
  project_id: PROJECT_A,
  revision: 2,
  schema_version: 1,
  task_display_title: "春季发布任务",
  task_template_id: `task_template_${"s".repeat(26)}`,
  updated_at: "2026-08-19T01:00:00.000Z",
} as const satisfies TaskTemplateRecordV1;

const MOTION_TEMPLATE = {
  created_at: "2026-08-19T00:00:00.000Z",
  description: "",
  display_name: "失联项目镜头",
  draft: { kind: "motion", prompt: "镜头缓慢推近" },
  project_id: PROJECT_B,
  revision: 0,
  schema_version: 1,
  task_display_title: "镜头任务",
  task_template_id: `task_template_${"m".repeat(26)}`,
  updated_at: "2026-08-19T00:00:00.000Z",
} as const satisfies TaskTemplateRecordV1;

function harness(records: readonly TaskTemplateRecordV1[] = [
  SCRIPT_TEMPLATE,
  MOTION_TEMPLATE,
]) {
  let templates = [...records];
  const api = {
    create: vi.fn<OnePixApi["taskTemplates"]["create"]>(async (input) => {
      const created = {
        ...input,
        created_at: "2026-08-19T02:00:00.000Z",
        revision: 0,
        schema_version: 1 as const,
        task_template_id: `task_template_${"c".repeat(26)}`,
        updated_at: "2026-08-19T02:00:00.000Z",
      } satisfies TaskTemplateRecordV1;
      templates = [...templates, created];
      return created;
    }),
    list: vi.fn<OnePixApi["taskTemplates"]["list"]>(async () => templates),
    remove: vi.fn<OnePixApi["taskTemplates"]["remove"]>(async (id) => {
      templates = templates.filter(({ task_template_id }) => task_template_id !== id);
      return { removed: true };
    }),
    update: vi.fn<OnePixApi["taskTemplates"]["update"]>(async (input) => {
      const current = templates.find(({ task_template_id }) =>
        task_template_id === input.task_template_id
      )!;
      const updated = {
        ...current,
        ...input,
        project_id: current.project_id,
        revision: current.revision + 1,
        updated_at: "2026-08-19T03:00:00.000Z",
      } satisfies TaskTemplateRecordV1;
      templates = templates.map((record) =>
        record.task_template_id === updated.task_template_id ? updated : record
      );
      return updated;
    }),
  };
  return { api };
}

function renderWorkbench(
  api: ReturnType<typeof harness>["api"],
  overrides: Partial<React.ComponentProps<typeof TaskTemplateWorkbench>> = {},
) {
  const props: React.ComponentProps<typeof TaskTemplateWorkbench> = {
    api,
    onUseTemplate: vi.fn(),
    projects: PROJECTS,
    useDisabled: false,
    ...overrides,
  };
  render(
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <TaskTemplateWorkbench {...props} />
    </LocaleProvider>,
  );
  return props;
}

afterEach(() => cleanup());

describe("TaskTemplateWorkbench", () => {
  it("filters, searches, and applies only templates whose owner project is available", async () => {
    const { api } = harness();
    const props = renderWorkbench(api, { initialProjectId: PROJECT_A });
    const filter = await screen.findByRole("combobox", { name: "项目筛选" });

    expect(filter).toHaveProperty("value", PROJECT_A);
    expect(screen.getByText("春季发布")).toBeDefined();
    expect(screen.queryByText("失联项目镜头")).toBeNull();
    await userEvent.setup().selectOptions(filter, "all");
    expect(await screen.findByText("失联项目镜头")).toBeDefined();
    expect((screen.getByRole("button", {
      name: "用于任务：失联项目镜头",
    }) as HTMLButtonElement).disabled).toBe(true);

    const search = screen.getByRole("searchbox", { name: "搜索模板" });
    await userEvent.setup().type(search, "春季");
    expect(screen.getByText("春季发布")).toBeDefined();
    expect(screen.queryByText("失联项目镜头")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", {
      name: "用于任务：春季发布",
    }));
    expect(props.onUseTemplate).toHaveBeenCalledWith(SCRIPT_TEMPLATE);
  });

  it("creates a manual typed template and preserves safe conditional values", async () => {
    const { api } = harness([]);
    renderWorkbench(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "手动创建" }));

    const dialog = screen.getByRole("dialog", { name: "手动创建模板" });
    await user.selectOptions(within(dialog).getByRole("combobox", {
      name: "创建模式",
    }), "agent");
    await user.type(within(dialog).getByRole("textbox", { name: "模板名称" }), "新品智能模板");
    await user.type(within(dialog).getByRole("textbox", { name: "说明" }), "用于新品发布");
    await user.clear(within(dialog).getByRole("textbox", { name: "默认任务名称" }));
    await user.type(within(dialog).getByRole("textbox", { name: "默认任务名称" }), "新品智能任务");
    await user.type(within(dialog).getByRole("textbox", { name: "创作目标" }), "制作新品短片");
    await user.click(within(dialog).getByRole("button", { name: "创建模板" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledWith({
      description: "用于新品发布",
      display_name: "新品智能模板",
      draft: { goal: "制作新品短片", kind: "agent" },
      project_id: PROJECT_A,
      task_display_title: "新品智能任务",
    }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("新品智能模板")).toBeDefined();
  });

  it("keeps a newly created template when an older list request resolves later", async () => {
    const { api } = harness([]);
    let resolveList: ((records: readonly TaskTemplateRecordV1[]) => void) | undefined;
    vi.mocked(api.list).mockImplementationOnce(() => new Promise((resolve) => {
      resolveList = resolve;
    }));
    renderWorkbench(api);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "手动创建" }));
    const dialog = screen.getByRole("dialog", { name: "手动创建模板" });
    await user.type(within(dialog).getByRole("textbox", { name: "模板名称" }), "并发创建模板");
    await user.clear(within(dialog).getByRole("textbox", { name: "默认任务名称" }));
    await user.type(within(dialog).getByRole("textbox", { name: "默认任务名称" }), "并发创建任务");
    await user.click(within(dialog).getByRole("button", { name: "创建模板" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog")).toBeNull();
    resolveList?.([]);
    expect(await screen.findByText("并发创建模板")).toBeDefined();
  });

  it("edits with an optimistic revision and preserves the draft on conflict", async () => {
    const { api } = harness();
    vi.mocked(api.update).mockRejectedValueOnce(
      new OnePixApiError("TASK_TEMPLATE_CONFLICT", "Task template operation failed"),
    );
    renderWorkbench(api, { initialProjectId: PROJECT_A });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "编辑春季发布" }));
    const dialog = screen.getByRole("dialog", { name: "编辑模板" });
    const name = within(dialog).getByRole("textbox", { name: "模板名称" });
    expect((within(dialog).getByRole("combobox", {
      name: "所属项目",
    }) as HTMLSelectElement).disabled).toBe(true);
    await user.clear(name);
    await user.type(name, "春季发布更新");
    await user.click(within(dialog).getByRole("button", { name: "保存修改" }));

    expect((await within(dialog).findByRole("alert")).textContent)
      .toContain("模板已被修改");
    expect((name as HTMLInputElement).value).toBe("春季发布更新");
    expect(api.update).toHaveBeenCalledWith(expect.objectContaining({
      display_name: "春季发布更新",
      expected_revision: 2,
      task_template_id: SCRIPT_TEMPLATE.task_template_id,
    }));
  });

  it("copies to an independent create identity and deletes only after confirmation", async () => {
    const { api } = harness();
    renderWorkbench(api, { initialProjectId: PROJECT_A });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "复制春季发布" }));
    const copy = screen.getByRole("dialog", { name: "复制模板" });
    expect(within(copy).getByRole("textbox", { name: "模板名称" }))
      .toHaveProperty("value", "春季发布 副本");
    await user.click(within(copy).getByRole("button", { name: "创建副本" }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: "春季发布 副本",
        draft: SCRIPT_TEMPLATE.draft,
        project_id: PROJECT_A,
      }),
    ));

    await user.click(screen.getByRole("button", { name: "删除春季发布" }));
    const confirmation = screen.getByRole("dialog", { name: "删除模板 春季发布" });
    expect(api.remove).not.toHaveBeenCalled();
    await user.click(within(confirmation).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(
      SCRIPT_TEMPLATE.task_template_id,
      SCRIPT_TEMPLATE.revision,
    ));
    expect(screen.queryByText("春季发布")).toBeNull();
  });

  it("offers retry after a closed list failure and distinguishes empty search", async () => {
    const { api } = harness([]);
    vi.mocked(api.list)
      .mockRejectedValueOnce(new Error("closed failure"))
      .mockResolvedValueOnce([]);
    renderWorkbench(api);

    expect((await screen.findByRole("alert")).textContent).toContain("模板暂时不可用");
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有模板")).toBeDefined();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "搜索模板" }), "不存在");
    expect(screen.getByText("没有匹配的模板")).toBeDefined();
  });
});
