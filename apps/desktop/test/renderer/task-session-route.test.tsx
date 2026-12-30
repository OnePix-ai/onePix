import {creationControl} from "../creation-detail-fixtures.js";
import {taskResourceApi,resourceDescriptor} from "../task-resource-fixtures.js";
// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  TaskSessionCreationAssessmentRequestV1,
  TaskSessionDetailViewV1,
  TaskSessionSubscriptionEventV1,
} from "@onepix/contracts";
import { seriesCreationDocumentSchema, type CollaborationProgress, type TaskConversationEventV1 } from "@onepix/domain";
import {agentPlanSummarySchema} from "@onepix/contracts/agent";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { TaskSessionRoute } from "../../src/renderer/src/features/tasks/TaskSessionRoute.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const ID = `task_session_${"a".repeat(26)}` as const;
const NEXT_ID = `task_session_${"n".repeat(26)}` as const;
const planningModel = {
  model_id: "planning-model",
  profile_id: `provider_profile_${"a".repeat(26)}`,
  provider_id: "studio",
};
const removedModel = {
  ...planningModel,
  model_id: "removed-model",
  profile_id: `provider_profile_${"b".repeat(26)}`,
};

function detail(revision = 1): TaskSessionDetailViewV1 {
  return {
    agent_attempt_ids: [],
    conversation: [
      {
        event_id: `task_session_event_${"b".repeat(26)}`,
        payload: { message: "做一条兔子视频", type: "user.message" },
        schema_version: 1,
        sequence: 0,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:00.000Z",
      },
      {
        event_id: `task_session_event_${"c".repeat(26)}`,
        payload: {
          item_count: 2,
          kind: "knowledge",
          status: "completed",
          type: "process.activity",
        },
        schema_version: 1,
        sequence: 1,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:01.000Z",
      },
      {
        event_id: `task_session_event_${"d".repeat(26)}`,
        payload: {
          decision: "continue",
          message: "你希望画风偏卡通还是写实？",
          rolling_summary: "用户想制作兔子视频。",
          rolling_summary_revision: 1,
          type: "assistant.reply",
        },
        schema_version: 1,
        sequence: 2,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:02.000Z",
      },
    ],
    created_at: "2026-09-02T00:00:00.000Z",
    display_title: "兔子短片",
    kind: "agent",
    output_policy: "global",
    phase: "conversing",
    revision,
    runs: [],
    schema_version: 1,
    task_session_id: ID,
    updated_at: "2026-09-02T00:00:02.000Z",
  };
}

function renderRoute(
  onChanged = vi.fn(),
  initialDetail: TaskSessionDetailViewV1 = detail(),
  resourceApi:OnePixApi["taskResources"]=taskResourceApi(),
  onFileReferenceTargetChange?: (target:import("../../src/renderer/src/features/tasks/task-file-reference.js").TaskFileReferenceTarget|undefined)=>void,
) {
  let current = initialDetail;
  const send = vi.fn<OnePixApi["taskSession"]["send"]>(async () => {
    current = detail(current.revision + 1);
    return current;
  });
  const creationNewIntent = vi.fn<OnePixApi["taskSession"]["creationNewIntent"]>(async request => {current={...current,manual_draft:undefined,kind:"agent",phase:"conversing",agent_composition:request.agent_composition,revision:current.revision+1};return current;});
  const generate = vi.fn<OnePixApi["taskSession"]["generate"]>(async () => current);
  const reject = vi.fn(async () => { current={...current,phase:"conversing",revision:current.revision+1};return current; });
  const cancel = vi.fn<OnePixApi["taskSession"]["cancel"]>(async () => ({ ...current, last_outcome: "cancelled" as const }));
  const api = {
    ...(onFileReferenceTargetChange?{project:{captureFileForCreation:vi.fn()}}:{}),
    agent: availableAgentApi(),

      taskResources:resourceApi,
    taskSession: {
      cancel,
      creationNewIntent,
      generate,
      reject,
      get: vi.fn(async () => current),
      send,
      subscribe: vi.fn(() => () => undefined),
      update: vi.fn(async request => {current={...current, ...(request.agent_composition?{agent_composition:request.agent_composition,creation_intent_required:current.creation!==undefined}:{}), revision:current.revision+1};return current;}),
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
      <TaskSessionRoute
        api={api}
        onChanged={onChanged}
        taskSessionId={initialDetail.task_session_id}
        utilityReady
        onFileReferenceTargetChange={onFileReferenceTargetChange}
      />
    </LocaleProvider>,
  );
  return { api, cancel, creationNewIntent, generate, reject, onChanged, send };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TaskSessionRoute", () => {
  it("opens the native task trace, keeps prompts out of diagnostics, copies the reply and shows footer metrics", async () => {
    const task = detail();
    const request = { ...task.conversation[1]!, payload: {
      type: "creation.stage" as const, status: "running" as const, review: false, label: "Model request started",
      summary:{operation:"model" as const,facts:[{kind:"input_tokens" as const,value:1200}],context_budget:{source:"declared" as const,input_budget_tokens:3000}},
    }};
    renderRoute(undefined, {...task,conversation:[task.conversation[0]!,request,task.conversation[2]!]});
    const stats=await screen.findByRole("group",{name:"对话统计"},{timeout:8000});
    expect(stats.textContent).toContain("1 轮");
    expect(stats.textContent).toContain("1 步");
    expect(stats.textContent).toContain("累计输入约 1,200 tok");
    expect(stats.textContent).toContain("最近一次上下文 40%");
    const conversation = within(screen.getByRole("log"));
    expect(conversation.getByText("本轮累计输入约 1,200 tok")).toBeDefined();
    expect(conversation.getByText("最近一次上下文 40%").title).toContain("1,200 / 3,000");
    expect(stats.textContent).not.toMatch(/缓存命中|tok\/s/u);
    const process=within(screen.getByRole("log")).getByRole("button",{name:"任务过程 · 1 步"});
    expect(process.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(process);
    expect(process.getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByRole("log")).getByText("已开始请求模型")).toBeDefined();
    await userEvent.click(screen.getByRole("button",{name:"复制回复"}));
    expect(await navigator.clipboard.readText()).toBe("你希望画风偏卡通还是写实？");
    const log = screen.getByRole("log");
    const header = document.querySelector<HTMLElement>(".task-session-header")!;
    const open = within(header).getByRole("button", { name: "轨迹" });
    expect(open.getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.queryByText("对话")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(open);
    const dialog=await screen.findByRole("dialog",{name:"调用轨迹"});
    expect(dialog.textContent).toContain("已开始请求模型");
    expect(dialog.textContent).toContain("1,200");
    expect(dialog.textContent).not.toMatch(/兔子视频|画风偏卡通/u);
    fireEvent.change(within(dialog).getByRole("searchbox"),{target:{value:"not_present"}});
    expect(dialog.textContent).toContain("暂无符合条件的记录");
    fireEvent.change(within(dialog).getByRole("searchbox"),{target:{value:"Model request"}});
    await userEvent.click(within(dialog).getByRole("button",{name:"复制轨迹"}));
    const copied=JSON.parse(await navigator.clipboard.readText()) as {events:{type:string}[]};
    expect(copied.events).toMatchObject([{type:"creation.stage"}]);
    expect(JSON.stringify(copied)).not.toMatch(/兔子视频|画风偏卡通/u);
    fireEvent.keyDown(dialog,{key:"Escape"});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
    expect(screen.getByRole("log")).toBe(log);
    expect(process.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(screen.getByRole("button",{name:"查看本轮轨迹"}));
    const turnDialog=screen.getByRole("dialog",{name:"本轮轨迹"});
    expect(turnDialog.textContent).toContain("用户消息");
    expect(turnDialog.textContent).not.toMatch(/兔子视频|画风偏卡通/u);
  });
  it("updates the trace ledger live, lets the user inspect timing and searches inside folded turns", async () => {
    const task = detail();
    const action = {
      ...task.conversation[1]!, creation:{event_id:"start", action_event_id:"compose.1",stage:"brief" as const,document_revision:2},
      payload:{type:"creation.stage" as const, status:"running" as const, review:false,label:"Action started",
        summary:{operation:"command" as const,tool:"creation.compose",facts:[]}},
    };
    const initial = {...task, conversation:[task.conversation[0]!,action]};
    const {api} = renderRoute(undefined,initial);
    await userEvent.click(await screen.findByRole("button",{name:"轨迹"}));
    const dialog = await screen.findByRole("dialog",{name:"调用轨迹"});
    const view = within(dialog);
    expect(view.getByRole("group",{name:"时间轴"})).toBeDefined();
    expect(view.getByRole("button",{name:/第 1 轮/}).getAttribute("aria-expanded")).toBe("true");
    const details = view.getByRole("region",{name:"记录详情"});
    expect(details.textContent).toContain("creation.compose");
    expect(details.textContent).not.toContain("耗时");
    const failed = {...task.conversation[2]!,creation:{...action.creation,event_id:"failed"},payload:{...action.payload,
      status:"failed" as const,label:"Action failed",summary:{...action.payload.summary,
        facts:[{kind:"elapsed_ms" as const,value:1000},{kind:"error" as const,value:"scope_denied" as const}]}}};
    const listener = vi.mocked(api.taskSession.subscribe).mock.calls[0]![1];
    await act(async()=>listener(subscriptionDetail({...initial,conversation:[...initial.conversation,failed]},1)));
    expect(details.textContent).toContain("权限不足");
    expect(details.textContent).toContain("1,000 ms");
    expect(dialog.textContent).not.toContain("做一条兔子视频");
    await userEvent.click(view.getByRole("button",{name:/第 1 轮/}));
    expect(view.getByRole("button",{name:/第 1 轮/}).getAttribute("aria-expanded")).toBe("false");
    fireEvent.change(view.getByRole("searchbox"),{target:{value:"权限不足"}});
    expect(view.getByRole("button",{name:/第 1 轮/}).getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(view.getByRole("button",{name:"复制轨迹"}));
    const copied=JSON.parse(await navigator.clipboard.readText()) as {events:{type:string}[]};
    expect(copied.events).toMatchObject([{sequence:2,status:"failed"}]);
    fireEvent.change(view.getByRole("searchbox"),{target:{value:""}});
    await userEvent.click(view.getByRole("checkbox",{name:"仅看异常"}));
    expect(view.getByRole("region",{name:"记录详情"}).textContent).toContain("compose.1");
  });
  it("copies the workspace folder ID from the task header before a run exists", async () => {
    const user = userEvent.setup();
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      taskSession: { get: async () => ({ ...detail(), output_owner_task_id: "task_workspace_owner" }), subscribe: () => () => undefined },
    } as unknown as OnePixApi;
    renderTaskRoute(api);

    const heading = await screen.findByRole("heading", { name: "兔子短片" });
    const header = within(heading.closest("header")!);
    await header.findByText("task_workspace_owner");
    expect(header.queryByText(ID)).toBeNull();
    await user.click(header.getByRole("button", { name: "复制任务 ID" }));
    expect(await navigator.clipboard.readText()).toBe("task_workspace_owner");
    await header.findByText("已复制任务 ID");
  });

  it("leaves the header without folder actions when a run has no proven output owner", async () => {
    const locate = vi.fn();
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      project: { getWorkspaceGrant: vi.fn(async () => { throw Error("No grant was assigned"); }) },
      taskSession: { get: async () => ({
        ...detail(),
        runs: [{ task_id: "task_prior_run", ordinal: 1, status: "completed", selected: true, artifact_available: true, updated_at: detail().updated_at }],
      }), subscribe: () => () => undefined },
    } as unknown as OnePixApi;
    renderTaskRoute(api, locate);

    const heading = await screen.findByRole("heading", { name: "兔子短片" });
    const header = within(heading.closest("header")!);
    expect(header.queryByRole("button", { name: "复制任务 ID" })).toBeNull();
    expect(header.queryByRole("button", { name: "定位" })).toBeNull();
    expect(api.project.getWorkspaceGrant).not.toHaveBeenCalled();
  });

  it("locates the output in global space when the project task reports a global folder", async () => {
    const locate = vi.fn();
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      taskSession: { get: async () => ({
        ...detail(), project_id: `project_${"p".repeat(26)}`, output_policy: "project", output_owner_scope: "global",
        output_owner_task_id: "task_published_owner",
      }), subscribe: () => () => undefined },
    } as unknown as OnePixApi;
    renderTaskRoute(api, locate);

    const folder = await screen.findByText("task_published_owner");
    expect(folder.title).toBe("全局空间 / onepix-output/task_published_owner");
    const header = within(folder.closest("header")!);
    await userEvent.click(header.getByRole("button", { name: "定位" }));
    expect(locate).toHaveBeenCalledExactlyOnceWith("task_published_owner", { kind: "global" });
  });

  it.each(["project", undefined] as const)("locates the task's project folder with owner scope %s", async output_owner_scope => {
    const locate = vi.fn();
    const projectId = `project_${"p".repeat(26)}` as const;
    const outputDetail: TaskSessionDetailViewV1 = {
      ...detail(), project_id: projectId, output_owner_scope, output_owner_task_id: "task_project_owner",
    };
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      taskSession: { get: async () => outputDetail, subscribe: () => () => undefined },
    } as unknown as OnePixApi;
    renderTaskRoute(api, locate);

    const folder = await screen.findByText("task_project_owner");
    const header = within(folder.closest("header")!);
    await userEvent.click(header.getByRole("button", { name: "定位" }));
    expect(locate).toHaveBeenCalledExactlyOnceWith("task_project_owner", { kind: "project", project_id: projectId });
  });

  it("selects the folder ID when clipboard writes are unavailable", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(Error("Clipboard unavailable"));
    const originalCopy = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => { throw Error("Copy unavailable"); } });
    try {
      const api = {
        agent: availableAgentApi(), taskResources: taskResourceApi(),
        taskSession: { get: async () => ({ ...detail(), output_owner_task_id: "task_workspace_owner" }), subscribe: () => () => undefined },
      } as unknown as OnePixApi;
      renderTaskRoute(api);

      await user.click(await screen.findByRole("button", { name: "复制任务 ID" }));
      expect(window.getSelection()?.toString()).toBe("task_workspace_owner");
      await screen.findByText("无法复制任务 ID");
    } finally {
      if (originalCopy) Object.defineProperty(document, "execCommand", originalCopy);
      else Reflect.deleteProperty(document, "execCommand");
    }
  });

  it("ignores a folder ID that arrives after navigating to another task", async () => {
    const previous = deferred<TaskSessionDetailViewV1>();
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async ({ task_session_id }) => task_session_id === ID
      ? previous.promise
      : { ...detail(), conversation: [], task_session_id, display_title: "下一项任务", output_owner_task_id: "task_next_workspace" });
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      taskSession: { get, subscribe: () => () => undefined },
    } as unknown as OnePixApi;
    const route = (id: typeof ID | typeof NEXT_ID) => (
      <LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async value => value }} systemLanguages={["zh-CN"]}>
        <TaskSessionRoute api={api} taskSessionId={id} utilityReady />
      </LocaleProvider>
    );
    const view = render(route(ID));
    await waitFor(() => expect(get).toHaveBeenCalledWith(expect.objectContaining({ task_session_id: ID })));
    view.rerender(route(NEXT_ID));
    await screen.findByText("task_next_workspace");
    await act(async () => { previous.resolve({ ...detail(), output_owner_task_id: "task_previous_workspace" }); });
    expect(screen.queryByText("task_previous_workspace")).toBeNull();
    expect(screen.getByText("task_next_workspace")).toBeDefined();
  });

  it("opens the original detail selected from the episode versions", async () => {
    const episode = {
      ...detail(),
      conversation: [],
      kind: "manual" as const,
      series_episode_versions: [{ task_session_id: NEXT_ID }, { task_session_id: ID }],
    };
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async ({ task_session_id }) => ({
      ...episode, task_session_id, display_title: task_session_id === ID ? "分集当前详情" : "分集历史详情",
    }));
    const api = {
      agent: availableAgentApi(), taskResources: taskResourceApi(),
      taskSession: { get, subscribe: vi.fn(() => () => undefined) },
    } as unknown as OnePixApi;
    function EpisodeRoute() {
      const [id, open] = useState<string>(ID);
      return <TaskSessionRoute api={api} taskSessionId={id} utilityReady onOpenTaskSession={open} />;
    }
    render(
      <LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async value => value }} systemLanguages={["zh-CN"]}>
        <EpisodeRoute />
      </LocaleProvider>,
    );
    const versions = await screen.findByRole<HTMLSelectElement>("combobox", { name: "分集版本" });
    expect(screen.queryByText("分集版本")).toBeNull();
    expect(versions.value).toBe(ID);
    expect(within(versions).getAllByRole("option").map(option => option.textContent)).toEqual(["版本 2", "版本 1"]);
    await userEvent.selectOptions(versions, NEXT_ID);
    await screen.findByRole("heading", { name: "分集历史详情" });
    const historical = screen.getByRole<HTMLSelectElement>("combobox", { name: "分集版本" });
    expect(historical.value).toBe(NEXT_ID);
    await userEvent.selectOptions(historical, ID);
    await screen.findByRole("heading", { name: "分集当前详情" });
  });

  it("opens an editable one-version episode directly in its own conversation", async () => {
    const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
    const original = roughCutWaiting();
    original.kind = "manual";
    original.phase = "idle";
    original.creation_document = creationFixture();
    original.creation_capabilities = ["short-drama"];
    original.creation = {
      ...original.creation!, document_revision: 0, current_stage: "final", current_mode: "direct",
      phase: "completed", pending_review: undefined, recoverable_status: { code: "completed", label: "Creation completed" },
    };
    original.runs = [{ ...original.runs[0]!, status: "completed", artifact_available: true }];
    original.series_episode_versions = [{ task_session_id: ID }];
    const route = renderRoute(vi.fn(), original);

    const composer = await screen.findByRole("textbox", { name: "对话消息" });
    expect(screen.queryByText("对话消息")).toBeNull();
    expect(composer.getAttribute("aria-placeholder")).toBeTruthy();
    expect(within(screen.getByRole("log")).getByText("做一条兔子视频")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^(继续编辑|对话编辑)$/u })).toBeNull();
    expect(screen.queryByText("此任务可在右侧预览或保存生成结果。")).toBeNull();
    expect(route.creationNewIntent).not.toHaveBeenCalled();

    await pasteDraft(composer, "调整本集字幕");
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(route.creationNewIntent).toHaveBeenCalledWith(expect.objectContaining({
      task_session_id: ID, message: "调整本集字幕",
    })));
  });

  it("updates an episode delivery through human acceptance alone", async () => {
    const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
    const candidate = {
      task_id: "task_episode_candidate",
      episode_id: "episode_one",
      episode_title: "兔子短片",
      parent_task_session_id: NEXT_ID,
      subject_digest: "b".repeat(64),
      status: "available" as const,
    };
    const assessment = {
      current: true, subject_digest: candidate.subject_digest,
      assessment: { quality: { id: "episode_quality" }, deterministic: { status: "pass" },
        perceptual: { status: "not-assessed" }, human: { status: "not-assessed" } },
    } as NonNullable<TaskSessionDetailViewV1["creation_assessment"]>;
    const original: TaskSessionDetailViewV1 = {
      ...roughCutWaiting(), kind: "manual", phase: "idle", creation_document: creationFixture(),
      creation: { ...roughCutWaiting().creation!, document_revision: 0, current_stage: "final", phase: "completed", pending_review: undefined },
      runs: [{ ...roughCutWaiting().runs[0]!, task_id: candidate.task_id, ordinal: 2, status: "completed", artifact_available: true }],
      series_episode_versions: [{ task_session_id: ID }],
      creation_assessment: assessment,
      series_episode_adoption: { kind: "episode", parent_task_session_id: NEXT_ID },
    };
    const accept = vi.fn<(request: TaskSessionCreationAssessmentRequestV1) => Promise<TaskSessionDetailViewV1>>()
      .mockResolvedValue({ ...original, series_episode_adoption: { kind: "episode", candidate: { ...candidate, status: "adopted" } } });
    const open = vi.fn();
    renderAdoptionRoute(original, open, accept);

    await userEvent.click(await screen.findByRole("button", { name: "打开父任务" }));
    expect(open).toHaveBeenCalledWith(NEXT_ID);
    expect(screen.queryByRole("button", { name: "采用此分集版本" })).toBeNull();
    expect(screen.queryByRole("button", { name: "确认采用" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^查看当前作品/u }));
    await userEvent.click(await screen.findByRole("button", { name: "人工验收通过" }));
    expect(accept).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ schema_version: 1, task_session_id: ID,
      expected_revision: 7, document_revision: 0, report_id: "episode_quality", subject_digest: candidate.subject_digest, verdict: "pass" }));
    expect(await screen.findByText("已纳入整季交付")).toBeDefined();
    expect(screen.getByText("版本 2")).toBeDefined();
  });

  it("removes the manual adoption queue from series tasks with saved requests", async () => {
    const projectId = `project_${"p".repeat(26)}` as const;
    const candidate = {
      proposal_id: "first_proposal", episode_id: "episode_one", episode_title: "第一集",
      task_id: "task_first_candidate", child_task_session_id: NEXT_ID, submitted_at: "2026-09-02T00:00:00.000Z", output_ordinal: 2,
    };
    const original: TaskSessionDetailViewV1 = {
      ...roughCutWaiting(), phase: "idle", project_id: projectId, output_policy: "project",
      creation: { ...roughCutWaiting().creation!, document_revision: 0, current_stage: "final", phase: "completed", pending_review: undefined },
      creation_document: seriesCreationDocumentSchema.parse({ schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
        brief: { title: "兔子剧集", objective: "两集", language: "zh" }, artifacts: [], resource_bindings: [], series: {} }),
      series_episode_adoption: { kind: "series", pending: [candidate] },
    };
    renderAdoptionRoute(original, vi.fn());

    await screen.findByRole("heading", { name: original.display_title });
    expect(screen.queryByRole("heading", { name: "待采用的分集版本" })).toBeNull();
    expect(screen.queryByRole("button", { name: "确认采用" })).toBeNull();
  });

  function renderAdoptionRoute(
    original: TaskSessionDetailViewV1,
    onOpenTaskSession: NonNullable<React.ComponentProps<typeof TaskSessionRoute>["onOpenTaskSession"]>,
    creationAssessment?: (request: TaskSessionCreationAssessmentRequestV1) => Promise<TaskSessionDetailViewV1>,
  ) {
    const api = { agent: availableAgentApi(), project: { list: async () => [] }, taskResources: taskResourceApi(), taskSession: {
      get: async () => original, subscribe: () => () => undefined, creationAssessment,
    } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async value => value }} systemLanguages={["zh-CN"]}>
      <TaskSessionRoute api={api} taskSessionId={ID} utilityReady onOpenTaskSession={onOpenTaskSession} />
    </LocaleProvider>);
  }

  it("shows persisted user send times below messages and a frozen reply duration without avatar space", async () => {
    vi.useFakeTimers({toFake:["Date","setInterval","clearInterval"]});
    vi.setSystemTime(new Date("2026-09-02T00:01:00.000Z"));
    renderRoute();
    const reply=await screen.findByText("你希望画风偏卡通还是写实？");
    const log=screen.getByRole("log"),user=within(log).getByText("做一条兔子视频").closest("article")!;
    const sentAt=user.querySelector("time");
    expect(sentAt?.dateTime).toBe("2026-09-02T00:00:00.000Z");
    expect(sentAt?.textContent).toContain("今天");
    expect(user.querySelector(".agent-message-bubble")?.nextElementSibling).toBe(sentAt);
    expect(reply.closest("article")?.textContent).toContain("用时 2s");
    expect(log.querySelector(".agent-message-avatar")).toBeNull();
    act(()=>vi.advanceTimersByTime(60_000));
    expect(reply.closest("article")?.textContent).toContain("用时 2s");
  });

  it("updates the latest processing duration while keeping historical replies frozen", async () => {
    vi.useFakeTimers({toFake:["Date","setInterval","clearInterval"]});
    vi.setSystemTime(new Date("2026-09-02T00:01:10.000Z"));
    const current=detail();
    current.phase="running";
    current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"e".repeat(26)}`,sequence:3,timestamp:"2026-09-02T00:01:00.000Z",payload:{type:"user.message",message:"继续制作"}},
      {...current.conversation[1]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:4,timestamp:"2026-09-02T00:01:01.000Z",payload:{type:"process.activity",kind:"decision",status:"running",item_count:0}});
    renderRoute(undefined,current);
    await screen.findByText("继续制作");
    expect(screen.getByText("处理中 10s")).toBeDefined();
    expect(screen.getByText("用时 2s")).toBeDefined();
    act(()=>vi.advanceTimersByTime(1000));
    expect(screen.getByText("处理中 11s")).toBeDefined();
    expect(screen.getByText("用时 2s")).toBeDefined();
    expect(screen.getByRole("log").querySelectorAll("time")).toHaveLength(2);
  });

  it("waits for the complete conversation before presenting a total reply duration", async () => {
    const initial=detail(),tail=Promise.withResolvers<TaskSessionDetailViewV1>();
    const get=vi.fn<OnePixApi["taskSession"]["get"]>().mockResolvedValueOnce({...initial,conversation:initial.conversation.slice(0,2),conversation_next_cursor:1}).mockImplementationOnce(()=>tail.promise);
    const api={agent:availableAgentApi(),taskResources:taskResourceApi(),taskSession:{get,subscribe:()=>()=>undefined}} as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TaskSessionRoute api={api} taskSessionId={ID} utilityReady/></LocaleProvider>);
    try {
      await screen.findByText("做一条兔子视频");
      expect(screen.getByRole("log").querySelector("time")?.dateTime).toBe(initial.conversation[0]!.timestamp);
      expect(screen.queryByRole("timer")).toBeNull();
    } finally {
      await act(async()=>tail.resolve({...initial,conversation:initial.conversation.slice(2)}));
    }
    expect(await screen.findByText("用时 2s")).toBeDefined();
  });

  it.each(["conversing","running"] as const)("opens the first task page while blocking %s actions and external authority until remaining history loads", async phase => {
    let resolve!: (value: TaskSessionDetailViewV1) => void;
    const tail = new Promise<TaskSessionDetailViewV1>(done => { resolve = done; });
    const initial = { ...detail(), phase };
    const get = vi.fn<OnePixApi["taskSession"]["get"]>().mockResolvedValueOnce({ ...initial, conversation: initial.conversation.slice(0, 1), conversation_next_cursor: 0 }).mockImplementationOnce(() => tail);
    const send = vi.fn(async () => detail(2)), cancel = vi.fn(async () => detail(2)), changed = vi.fn(), publish = vi.fn();
    const api = { agent: availableAgentApi(), taskResources: taskResourceApi(), taskSession: { get, send, cancel, subscribe: () => () => undefined } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{get: async () => ({ui_language:"zh-CN"}), update: async value => value}} systemLanguages={["zh-CN"]}>
      <TaskSessionRoute api={api} taskSessionId={ID} utilityReady onChanged={changed} onDetailChange={publish}/>
    </LocaleProvider>);
    try {
      expect(await screen.findByRole("heading", {name:"兔子短片"})).toBeDefined();
      expect(screen.getByText("做一条兔子视频")).toBeDefined();
      expect((await screen.findByRole("textbox", {name:"对话消息"}, { timeout: 10_000 })).hasAttribute("aria-disabled")).toBe(true);
      const start = screen.getByRole("button", {name:phase === "running" ? "取消任务" : "开始"});
      expect(start.hasAttribute("disabled")).toBe(true);
      fireEvent.click(start);
      expect(send).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(publish.mock.calls.every(([, value]) => value === undefined)).toBe(true);
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => resolve({ ...initial, conversation: initial.conversation.slice(1) }));
    }
    expect(await screen.findByText("你希望画风偏卡通还是写实？")).toBeDefined();
    await waitFor(() => expect(screen.getByRole("textbox", {name:"对话消息"}).hasAttribute("aria-disabled")).toBe(phase === "running"));
    expect(publish).toHaveBeenLastCalledWith(ID, expect.objectContaining({conversation: initial.conversation}));
  });
  it.each(["stage review","run-only conversation editing"] as const)("keeps first-page %s controls disabled until hydration completes", async mode => {
    const {currentRoughCutDetailFixture}=await import("../../../../tests/support/current-roughcut-detail-fixture.js");
    const initial=mode==="stage review"?await currentRoughCutDetailFixture():roughCutWaiting(),tail=Promise.withResolvers<TaskSessionDetailViewV1>();
    if(mode==="run-only conversation editing"){
      initial.kind="manual";initial.phase="idle";
      initial.creation={...initial.creation!,phase:"completed",pending_review:undefined,current_stage:"final"};
      initial.runs=initial.runs.map(run=>({...run,status:"completed"}));
    }
    const get=vi.fn<OnePixApi["taskSession"]["get"]>().mockResolvedValueOnce({...initial,conversation:initial.conversation.slice(0,1),conversation_next_cursor:0}).mockImplementationOnce(()=>tail.promise);
    const effect=vi.fn(async()=>initial);
    const api={agent:availableAgentApi(),taskResources:taskResourceApi(),taskSession:{get,creationConfirmReview:effect,creationUndo:effect,creationRedo:effect,creationContinue:effect,subscribe:()=>()=>undefined}} as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TaskSessionRoute api={api} taskSessionId={initial.task_session_id} utilityReady/></LocaleProvider>);
    try {
      expect(await screen.findByRole("heading",{name:initial.display_title})).toBeDefined();
      for(const name of mode==="run-only conversation editing"?["对话编辑"]:["确认此版本并继续","撤销","重做","继续制作"]){
        const button=screen.getByRole("button",{name});
        expect(button).toHaveProperty("disabled",true);
        fireEvent.click(button);
      }
      expect(effect).not.toHaveBeenCalled();
    } finally {
      await act(async()=>tail.resolve({...initial,conversation:initial.conversation.slice(1)}));
    }
  });
  it("hides the old first page before publishing a newly selected task identity", async () => {
    const oldTail=Promise.withResolvers<TaskSessionDetailViewV1>(),nextPage=Promise.withResolvers<TaskSessionDetailViewV1>(),initial=detail();
    const get=vi.fn<OnePixApi["taskSession"]["get"]>().mockResolvedValueOnce({...initial,conversation:initial.conversation.slice(0,1),conversation_next_cursor:0}).mockImplementationOnce(()=>oldTail.promise).mockImplementationOnce(()=>nextPage.promise);
    const api={agent:availableAgentApi(),taskResources:taskResourceApi(),taskSession:{get,subscribe:()=>()=>undefined}} as unknown as OnePixApi;
    const staleHeadings:boolean[]=[];
    const publish=(id:string)=>{if(id===NEXT_ID)staleHeadings.push(screen.queryByRole("heading",{name:"兔子短片"})!==null);};
    const view=(id:typeof ID|typeof NEXT_ID)=><LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TaskSessionRoute api={api} taskSessionId={id} utilityReady onDetailChange={publish}/></LocaleProvider>;
    const rendered=render(view(ID));
    try {
      expect(await screen.findByRole("heading",{name:"兔子短片"})).toBeDefined();
      rendered.rerender(view(NEXT_ID));
      expect(staleHeadings).toEqual([false]);
      expect(screen.queryByRole("heading",{name:"兔子短片"})).toBeNull();
    } finally {
      await act(async()=>{oldTail.resolve({...initial,conversation:initial.conversation.slice(1)});nextPage.resolve({...detail(2),task_session_id:NEXT_ID,display_title:"新的任务"});});
    }
    expect(await screen.findByRole("heading",{name:"新的任务"})).toBeDefined();
    expect(get).toHaveBeenCalledTimes(3);
  });
  it("opens completed run-only manual work in conversation without changing its original source authority",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const original=roughCutWaiting();original.kind="manual";original.phase="idle";original.conversation=[];
    original.creation_document=creationFixture();original.creation_capabilities=["standard"];
    original.creation={...original.creation!,document_revision:0,current_stage:"final",current_mode:"direct",phase:"completed",pending_review:undefined,recoverable_status:{code:"completed",label:"Creation completed"}};
    original.runs=[{...original.runs[0]!,status:"completed",artifact_available:true}];
    const preserved=structuredClone({document:original.creation_document,runs:original.runs,kind:original.kind,capabilities:original.creation_capabilities});
    const h=renderRoute(vi.fn(),original);
    expect(await screen.findByText("此任务可在右侧预览或保存生成结果。")).toBeDefined();expect(screen.queryByRole("textbox",{name:"对话消息"})).toBeNull();
    await userEvent.click(await screen.findByRole("button",{name:"对话编辑"}));
    const composer=await screen.findByRole("textbox",{name:"对话消息"});
    expect(composer.closest(".task-session-route")?.classList.contains("task-session-route--agent")).toBe(true);
    expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.update).not.toHaveBeenCalled();
    expect({document:original.creation_document,runs:original.runs,kind:original.kind,capabilities:original.creation_capabilities}).toEqual(preserved);
    await waitFor(()=>expect(composer.hasAttribute("aria-disabled")).toBe(false));
    expect(screen.queryByRole("combobox",{name:"创作方式"})).toBeNull();
    await pasteDraft(composer,"分阶段审阅，保留原素材和音轨，修改当前字幕");await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
    expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({task_session_id:ID,expected_revision:7,document_revision:0,expected_metadata_revision:original.revision,message:"分阶段审阅，保留原素材和音轨，修改当前字幕",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{execution_policy:{mode:"interactive"},capabilities:["standard","creation.compose","asset.analysis"],assets:{read_project_ids:[]}}});
    expect({document:original.creation_document,runs:original.runs,kind:original.kind,capabilities:original.creation_capabilities}).toEqual(preserved);
    const accepted=await h.creationNewIntent.mock.results[0]!.value;expect(accepted.kind).toBe("agent");
    cleanup();
    const reloaded={...accepted,phase:"running" as const,creation:{...accepted.creation!,phase:"working" as const}},pending=renderRoute(vi.fn(),reloaded);
    expect(await screen.findByRole("textbox",{name:"对话消息"})).toBeDefined();expect(screen.queryByRole("button",{name:/^(继续编辑|对话编辑)$/u})).toBeNull();
    await userEvent.click(screen.getByRole("button",{name:"取消任务"}));await waitFor(()=>expect(pending.cancel).toHaveBeenCalledOnce());expect(pending.creationNewIntent).not.toHaveBeenCalled();
    expect(reloaded.creation_document).toEqual(preserved.document);expect(reloaded.runs).toEqual(preserved.runs);
  });
  it("continues completed agent work through its existing composer with fresh composition authority",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const original=roughCutWaiting();original.phase="idle";original.conversation=[];
    original.creation_document=creationFixture();original.creation_capabilities=["standard"];
    original.creation={...original.creation!,document_revision:0,current_stage:"final",current_mode:"plan_review",phase:"completed",pending_review:undefined,recoverable_status:{code:"completed",label:"Creation completed"}};
    original.runs=[{...original.runs[0]!,status:"completed",artifact_available:true}];
    const preserved=structuredClone({document:original.creation_document,runs:original.runs,kind:original.kind,capabilities:original.creation_capabilities});
    const preservedMetadata=structuredClone(original);
    const h=renderRoute(vi.fn(),original),composer=await screen.findByRole("textbox",{name:"对话消息"});
    h.api.taskSession.creationContinue=vi.fn(async()=>original);
    const resume=screen.getByRole("button",{name:"继续制作"});
    expect(resume).toHaveProperty("disabled",true);
    await userEvent.click(resume);
    expect(h.api.taskSession.creationContinue).not.toHaveBeenCalled();
    expect(screen.queryByRole("button",{name:/^(继续编辑|对话编辑)$/u})).toBeNull();
    expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.update).not.toHaveBeenCalled();
    expect(original).toEqual(preservedMetadata);
    await waitFor(()=>expect(composer.hasAttribute("aria-disabled")).toBe(false));
    expect(screen.queryByRole("combobox",{name:"创作方式"})).toBeNull();
    await pasteDraft(composer,"分阶段审阅，保留原素材和音轨，修改字幕与镜头顺序");await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
    expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({task_session_id:ID,expected_revision:7,document_revision:0,expected_metadata_revision:original.revision,message:"分阶段审阅，保留原素材和音轨，修改字幕与镜头顺序",creation_authorization:{execution_policy:{mode:"interactive"},capabilities:["standard","creation.compose","asset.analysis"],assets:{read_project_ids:[]}}});
    expect({document:original.creation_document,runs:original.runs,kind:original.kind,capabilities:original.creation_capabilities}).toEqual(preserved);
    expect(original).toEqual(preservedMetadata);
    expect(h.api.taskSession.update).not.toHaveBeenCalled();
  });
  it("keeps a fresh Agent without existing work on its ordinary explicit send path",async()=>{
    const original={...detail(),creation_capabilities:["standard" as const]};
    const preserved=structuredClone(original),h=renderRoute(vi.fn(),original);
    const composer=await screen.findByRole("textbox",{name:"对话消息"});
    expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.update).not.toHaveBeenCalled();
    await pasteDraft(composer,"制作新的短片");await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
    expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.update).not.toHaveBeenCalled();
    expect(original).toEqual(preserved);
  });
  it.each(["running","planning"] as const)("keeps run-only conversation editing disabled during %s",async phase=>{
    const original=roughCutWaiting();original.kind="manual";original.phase=phase;original.conversation=[];
    const h=renderRoute(vi.fn(),original),button=await screen.findByRole("button",{name:"对话编辑"});
    expect(button.hasAttribute("disabled")).toBe(true);await userEvent.click(button);
    expect(screen.queryByRole("textbox",{name:"对话消息"})).toBeNull();expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
  });
  it("leaves an unowned manual task without a continuation entry",async()=>{
    const original={...detail(),kind:"manual" as const,phase:"idle" as const,conversation:[]};
    renderRoute(vi.fn(),original);await screen.findByText("手动任务");expect(screen.queryByRole("button",{name:/^(继续编辑|对话编辑)$/u})).toBeNull();
  });
  it("saves dropped files and project directories in a single existing task update", async () => {
    const h=renderRoute(vi.fn(),detail(),taskResourceApi(),vi.fn());
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    const files=[new File(["notes"],"notes.md"),new File([],"assets")];
    const refs=files.map((file,i)=>({schema_version:1,id:"agent_file_"+String(i).repeat(32),digest:String(i).repeat(64),
      display_name:file.name,kind:i?"directory":"text",scope:{kind:"global"}}));
    const captureAttachment=vi.fn().mockResolvedValueOnce({status:"ready",reference:refs[0]}).mockResolvedValueOnce({status:"ready",reference:refs[1]});
    Object.assign(h.api.project!,{captureAttachment});
    const dataTransfer={items:files.map((file,i)=>({kind:"file",getAsFile:()=>file,webkitGetAsEntry:()=>({isDirectory:i===1})})),files,types:["Files"]};
    fireEvent.drop(input,{dataTransfer});
    await waitFor(()=>expect(h.api.taskSession.update).toHaveBeenCalledOnce());
    expect(captureAttachment).toHaveBeenLastCalledWith({kind:"global"},files[1],ID);
    expect(h.api.taskSession.update).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,agent_composition:expect.objectContaining({file_references:refs})}));
    expect(await screen.findByText("assets")).toBeDefined();
  });

  it("persists an existing Agent file reference and preserves it while changing resource selections", async () => {
    const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text" as const,scope:{kind:"global" as const}};
    let target:import("../../src/renderer/src/features/tasks/task-file-reference.js").TaskFileReferenceTarget|undefined;
    const skill=resourceDescriptor();
    const h=renderRoute(vi.fn(),detail(),taskResourceApi([skill]),next=>{target=next;});
    await waitFor(()=>expect(target?.kind).toBe("creation"));
    if(target?.kind!=="creation")throw Error("Missing live reference receiver");
    const receiver=target;
    await import("@testing-library/react").then(({act})=>act(async()=>{await receiver.receive(reference);}));
    const attachments=await screen.findByRole("group",{name:"已添加的内容"});
    expect(within(attachments).getByText("剧本.md")).toBeDefined();
    expect(attachments.closest(".agent-composer-toolbar")).toBeNull();
    expect(h.api.taskSession.update).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,agent_composition:expect.objectContaining({file_references:[reference]})}));
    await userEvent.click(screen.getByRole("button",{name:"添加内容"}));
    await userEvent.click(screen.getByRole("button",{name:"添加技能"}));
    await userEvent.click(await screen.findByRole("checkbox",{name:/Brand tone/}));
    await userEvent.keyboard("{Escape}");
    await waitFor(()=>expect(h.api.taskSession.update).toHaveBeenLastCalledWith(expect.objectContaining({agent_composition:expect.objectContaining({file_references:[reference],source_selections:{knowledge:[],skills:[skill.ref]}})})));
    await userEvent.click(screen.getByRole("button",{name:"移除引用 剧本.md"}));
    await waitFor(()=>expect(screen.queryByText("剧本.md")).toBeNull());
    expect(h.api.taskSession.update).toHaveBeenLastCalledWith(expect.objectContaining({agent_composition:expect.objectContaining({file_references:[]})}));
  });
  function report(sequence:number, progress:Partial<CollaborationProgress>): TaskConversationEventV1 {
    return {...detail().conversation[0]!, sequence, event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,
      creation:{event_id:`child.${sequence}`,stage:"brief",document_revision:1,action_event_id:"panel.1",request_event_id:"r.1"},
      payload:{type:"creation.stage", review:false, label:"Collaboration progress",
        status:progress.status==="succeeded"?"completed":"running",
        collaboration:{role:"director",round:1,status:"running",task:"检查开场",tools:["read_brief"],...progress}}};
  }
  it("folds live collaboration into one replayable card and keeps the two rounds and sources distinct",async()=>{
    const initial=detail();
    initial.phase="running";
    initial.conversation=initial.conversation.slice(0,1);
    const {api}=renderRoute(vi.fn(),initial);
    const log=await screen.findByRole("log");
    const listen=vi.mocked(api.taskSession.subscribe).mock.calls[0]![1];
    const rows=[report(1,{}),report(2,{role:"editor",status:"queued"}),
      report(3,{status:"succeeded",advice:"保留全景",elapsed_ms:235,input_tokens:170,output_tokens:15,sources:["shot-12"]}),
      report(4,{role:"editor",status:"failed",advice:"素材不足"}),
      report(5,{round:2,peers:["editor"],status:"succeeded",advice:"缩短片头"})];
    const publish=(progress:TaskConversationEventV1)=>act(async()=>listen({
      schema_version:1,task_session_id:ID,progress,sequence:progress.sequence,timestamp:progress.timestamp,
    }));
    await publish(rows[0]!);
    expect(log.textContent).toContain("导演 · 分析 · 进行中");
    await publish(rows[1]!);
    expect(log.textContent).toContain("剪辑师 · 分析 · 排队中");
    for (const row of rows.slice(2)) await publish(row);
    expect(log.textContent).not.toContain("导演 · 分析 · 进行中");
    expect(log.textContent).toContain("剪辑师 · 分析 · 失败");
    expect(log.textContent).toContain("导演 · 交叉评审 · 已完成");
    await act(async()=>listen(subscriptionDetail({...initial,phase:"conversing",conversation:[...initial.conversation,...rows]},6)));
    expect(within(log).getAllByText(/多 Agent 协作/)).toHaveLength(1);
    fireEvent.click(within(log).getByText(/导演 · 分析 · 已完成/));
    for(const text of ["保留全景","shot-12","235 ms","170","15","read_brief"]) expect(log.textContent).toContain(text);
    fireEvent.click(within(log).getByText(/导演 · 交叉评审 · 已完成/));
    expect(log.textContent).toContain("缩短片头");
    expect(log.textContent).toContain("参考意见 · 剪辑师");
  });
  it("routes a collaboration follow-up through the existing draft and explicit send without overwriting text",async()=>{
    const initial=detail();
    initial.conversation.push(report(3,{status:"succeeded",advice:"保留全景"}));
    const {send}=renderRoute(vi.fn(),initial);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    fireEvent.click(screen.getByText(/导演 · 分析 · 已完成/));
    await pasteDraft(input,"长镜头合适吗？");
    fireEvent.click(screen.getByRole("button",{name:"追问导演"}));
    await waitFor(()=>expect(input.textContent).toBe("@director#panel.1 长镜头合适吗？"));
    expect(send).not.toHaveBeenCalled();
    await pasteDraft(input,"{Enter}");
    await waitFor(()=>expect(send).toHaveBeenCalledWith(expect.objectContaining({message:"@director#panel.1 长镜头合适吗？"})));
  });
  it.each(["completed","awaiting_review"] as const)("sends a collaboration question in %s without granting a new intent, review, plan or budget",async phase=>{
    const initial=roughCutWaiting();
    if (phase==="completed") {
      initial.phase="idle";
      initial.runs=[];
      const cost_policy={kind:"unknown_allowed" as const};
      initial.creation_budget={max_calls:23,cost_policy};
      initial.creation_parent_allowance={schema_version:1,owner_id:"a".repeat(64),version:2,max_calls:23,max_cost_microunits:0,cost_policy};
      initial.creation={...initial.creation!,current_stage:"final",current_mode:"plan_review",phase,pending_review:undefined,
        recoverable_status:{code:"completed",label:"Creation completed"}};
    }
    initial.conversation.push(report(3,{status:"succeeded",advice:"保留全景"}));
    const h=renderRoute(vi.fn(),initial);
    h.api.taskSession.creationBudgetExpand=vi.fn(async()=>initial);
    h.api.taskSession.approve=vi.fn(async()=>initial);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    const question="@director#panel.1 为什么不直接制作？";
    await pasteDraft(input,question+"{Enter}");
    await waitFor(()=>expect(h.send).toHaveBeenCalledWith(expect.objectContaining({
      message:question,task_session_id:ID,expected_revision:initial.revision,
    })));
    expect(h.api.taskSession.creationBudgetExpand).not.toHaveBeenCalled();
    expect(h.api.taskSession.approve).not.toHaveBeenCalled();
    expect(h.creationNewIntent).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
  });
  it("blocks collaboration routing that would require a new creation intent",async()=>{
    const initial=roughCutWaiting();
    initial.phase="idle";
    initial.creation_intent_required=true;
    initial.conversation.push(report(3,{status:"succeeded",advice:"保留全景"}));
    const h=renderRoute(vi.fn(),initial);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    await pasteDraft(input,"@director#panel.1 还能再短吗？{Enter}");
    expect(screen.getByText(/当前无法追问角色/)).toBeDefined();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.creationNewIntent).not.toHaveBeenCalled();
  });
  it("keeps a blank collaboration follow-up unsent until the user adds a question after the mention",async()=>{
    const initial=detail();
    initial.conversation.push(report(3,{status:"succeeded",advice:"保留全景"}));
    const {send}=renderRoute(vi.fn(),initial);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    fireEvent.click(screen.getByText(/导演 · 分析 · 已完成/));
    fireEvent.click(screen.getByRole("button",{name:"追问导演"}));
    await waitFor(()=>expect(input.textContent).toBe("@director#panel.1 "));
    await pasteDraft(input,"{Enter}");
    expect(send).not.toHaveBeenCalled();
    await pasteDraft(input,"为什么？{Enter}");
    await waitFor(()=>expect(send).toHaveBeenCalledWith(expect.objectContaining({message:"@director#panel.1 为什么？"})));
  });
  it("uses existing cancellation and keeps a live collaboration correction as an unsent draft",async()=>{
    const initial=detail();
    initial.phase="running";
    initial.conversation=[initial.conversation[0]!,report(1,{})];
    const {send,cancel}=renderRoute(vi.fn(),initial);
    const log=await screen.findByRole("log");
    fireEvent.click(within(log).getByText(/导演 · 分析 · 进行中/));
    expect(within(log).queryByRole("button",{name:"追问导演"})).toBeNull();
    fireEvent.click(within(log).getByRole("button",{name:"给主 Agent 反馈"}));
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(within(log).getByRole("button",{name:"取消任务"}));
    await waitFor(()=>expect(cancel).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,expected_revision:initial.revision})));
    expect(screen.getByRole("textbox",{name:"对话消息"}).textContent).toMatch(/导演.*检查开场/);
    expect(send).not.toHaveBeenCalled();
  });
  it("settles interrupted collaboration without inventing a result and offers feedback to the main agent",async()=>{
    const initial=detail();
    initial.conversation.push(report(3,{}));
    const {send}=renderRoute(vi.fn(),initial);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    fireEvent.click(screen.getByText(/导演 · 分析 · 已中断/));
    expect(screen.queryByRole("button",{name:"追问导演"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"给主 Agent 反馈"}));
    await waitFor(()=>expect(input.textContent).toMatch(/导演.*检查开场/));
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps confirmed collaboration results while cancelling unfinished roles under a stopped parent",async()=>{
    const initial=detail();
    const stopped=report(5,{});
    stopped.payload={type:"creation.stage",label:"Creation cancelled",status:"cancelled",review:false};
    initial.conversation.push(report(3,{status:"succeeded"}),report(4,{role:"editor"}),stopped);
    renderRoute(vi.fn(),initial);
    const log=await screen.findByRole("log");
    expect(log.textContent).toContain("导演 · 分析 · 已完成");
    expect(log.textContent).toContain("剪辑师 · 分析 · 已取消");
    fireEvent.click(within(log).getByText(/导演 · 分析 · 已完成/));
    expect(within(log).queryByRole("button",{name:"追问导演"})).toBeNull();
  });
  it("shows only the addressed role's collaboration history inside a follow-up",async()=>{
    const initial=detail();
    const follow=report(5,{task:"复查时长",status:"succeeded",advice:"控制在十秒",reply_to:"panel.1"});
    follow.creation={...follow.creation!,action_event_id:"panel.2"};
    initial.conversation.push(report(3,{status:"succeeded",advice:"保留全景"}),
      report(4,{role:"editor",status:"succeeded",advice:"其他角色的意见"}),follow);
    renderRoute(vi.fn(),initial);
    const log=await screen.findByRole("log");
    fireEvent.click(within(log).getAllByText(/导演 · 分析 · 已完成/).at(-1)!);
    fireEvent.click(within(log).getByText(/导演的历史/));
    const thread=within(log).getByRole("region",{name:"导演的历史"});
    expect(thread.textContent).toContain("检查开场");
    expect(thread.textContent).toContain("保留全景");
    expect(thread.textContent).not.toContain("其他角色的意见");
  });
  it("uses Enter to send a conversation reply and Shift+Enter for a line break", async () => {
    const { send } = renderRoute();
    const input = await screen.findByRole("textbox", { name: "对话消息" });
    const user = userEvent.setup();
    expect(screen.queryByRole("combobox", { name: "发送快捷键" })).toBeNull();
    await pasteDraft(input, "保留背景");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await pasteDraft(input, "继续修改");
    expect(send).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: "保留背景\n继续修改", task_session_id: ID })));
  });

  function roughCutWaiting(): TaskSessionDetailViewV1 {
    return {...detail(), phase:"running", agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},
      runs:[{task_id:"task_original_phase",ordinal:1,selected:true,status:"awaiting_review",artifact_available:false,updated_at:"2026-09-02T00:00:02.000Z"}],
      creation:{schema_version:2,task_session_id:ID,creation_id:"work_original",aggregate_revision:7,document_revision:3,current_stage:"rough_cut",current_mode:"interactive",phase:"awaiting_review",recoverable_status:{code:"awaiting_stage_review",label:"Stage review required"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0},pending_review:{id:"original_phase",stage:"rough_cut",document_revision:3,artifacts:{items:[],offset:0,total_count:0}}}};
  }
  it("permits ordinary maintenance at the original rough-cut review without generating or confirming",async()=>{
    const current=roughCutWaiting(), h=renderRoute(vi.fn(),current);
    h.api.taskSession.approve=vi.fn(async()=>current);
    let release!:()=>void;h.send.mockImplementation(async()=>{await new Promise<void>(resolve=>{release=resolve;});return current;});
    const input=await screen.findByRole("textbox",{name:"对话消息"});await waitFor(()=>expect(input.hasAttribute("aria-disabled")).toBe(false));
    await pasteDraft(input,"Read the original source without revising or confirming this review");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());expect(input.hasAttribute("aria-disabled")).toBe(true);
    expect(h.send.mock.calls[0]?.[0]).toMatchObject({task_session_id:ID,expected_revision:current.revision,message:"Read the original source without revising or confirming this review"});
    expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.approve).not.toHaveBeenCalled();
    release();await waitFor(()=>expect(input.hasAttribute("aria-disabled")).toBe(false));expect(current.creation?.pending_review?.id).toBe("original_phase");
  });
  it("accepts maintenance through a current closed rough-cut unit detail and conversation activities",async()=>{
    const {currentRoughCutDetailFixture}=await import("../../../../tests/support/current-roughcut-detail-fixture.js");
    const current=await currentRoughCutDetailFixture();
    const h=renderRoute(vi.fn(),current);h.send.mockResolvedValue(current);
    expect(current.conversation).toHaveLength(27);expect(current.conversation.filter(event=>event.payload.type==="process.activity")).toHaveLength(0);
    expect(current.conversation.at(-1)?.payload).toMatchObject({type:"creation.stage",status:"running",label:"Action running"});
    const input=await screen.findByRole("textbox",{name:"对话消息"});await waitFor(()=>expect(input.hasAttribute("aria-disabled")).toBe(false));
    await pasteDraft(input,"Read the source while preserving this exact review");await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());expect(h.send.mock.calls[0]?.[0]).toMatchObject({task_session_id:current.task_session_id,expected_revision:1});expect(h.generate).not.toHaveBeenCalled();
  });
  it("confirms the exact original rough-cut review once while composition and document edits stay locked",async()=>{
    const {currentRoughCutDetailFixture}=await import("../../../../tests/support/current-roughcut-detail-fixture.js");
    const current=await currentRoughCutDetailFixture();
    const h=renderRoute(vi.fn(),current);
    let release!:()=>void;
    h.api.taskSession.creationConfirmReview=vi.fn(async()=>{await new Promise<void>(resolve=>{release=resolve;});return current;});
    h.api.taskSession.creationEdit=vi.fn(async()=>current);
    h.api.taskSession.creationPolicy=vi.fn(async()=>current);
    const rowConfirm=await screen.findByRole("button",{name:"确认此版本并继续"});expect(rowConfirm).toHaveProperty("disabled",false);
    for(const name of ["撤销","重做","继续制作"])expect(screen.getByRole("button",{name})).toHaveProperty("disabled",true);
    expect(screen.queryByRole("dialog")).toBeNull();
    let confirm=await creationControl("确认此版本并继续");
    expect(confirm.hasAttribute("disabled")).toBe(false);
    expect(screen.getByLabelText("推进方式").hasAttribute("disabled")).toBe(true);
    expect(screen.getByLabelText("镜头 1 字幕").hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("选区修改意见"),{target:{value:"Preserve the source and review this shot"}});
    await userEvent.click(screen.getByRole("button",{name:"将选区意见带入对话"}));
    expect(screen.getByRole("textbox",{name:"对话消息"}).textContent).toContain("Preserve the source and review this shot");
    confirm=await creationControl("确认此版本并继续"); await userEvent.click(confirm);
    await waitFor(()=>expect(h.api.taskSession.creationConfirmReview).toHaveBeenCalledOnce());
    expect(h.api.taskSession.creationConfirmReview).toHaveBeenCalledWith({schema_version:1,task_session_id:current.task_session_id,expected_revision:current.creation!.aggregate_revision,document_revision:current.creation_document!.revision,review_id:current.creation!.pending_review!.id,stage:current.creation!.pending_review!.stage,operation_id:expect.stringMatching(/^task_session_operation_/)});
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button",{name:"将选区意见带入对话"}).hasAttribute("disabled")).toBe(true);
    await userEvent.click(confirm);expect(h.api.taskSession.creationConfirmReview).toHaveBeenCalledOnce();
    expect(h.api.taskSession.creationEdit).not.toHaveBeenCalled();expect(h.api.taskSession.creationPolicy).not.toHaveBeenCalled();expect(h.generate).not.toHaveBeenCalled();
    release();await waitFor(()=>expect(confirm.hasAttribute("disabled")).toBe(false));
  });
  it.each(["foreign","stale","document","stage","unselected","running","queued","activity"] as const)("locks actual review confirmation and feedback for %s authority",async kind=>{
    const {currentRoughCutDetailFixture}=await import("../../../../tests/support/current-roughcut-detail-fixture.js");
    const current=await currentRoughCutDetailFixture();
    if(kind==="foreign")current.creation={...current.creation!,task_session_id:NEXT_ID};
    if(kind==="stale")current.creation={...current.creation!,document_revision:current.creation!.document_revision+1};
    if(kind==="document")current.creation_document={...current.creation_document!,revision:current.creation_document!.revision+1};
    if(kind==="stage")current.creation={...current.creation!,current_stage:"final"};
    if(kind==="unselected")current.runs=current.runs.map(run=>({...run,selected:false}));
    if(kind==="running"||kind==="queued")current.runs=current.runs.map(run=>({...run,status:kind}));
    if(kind==="activity")current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"z".repeat(26)}`,sequence:27,payload:{type:"process.activity",kind:"knowledge",status:"running",item_count:1}});
    const h=renderRoute(vi.fn(),current);h.api.taskSession.creationConfirmReview=vi.fn(async()=>current);
    const rowConfirm=await screen.findByRole("button",{name:"确认此版本并继续"});expect(rowConfirm).toHaveProperty("disabled",true);
    await userEvent.click(rowConfirm);expect(h.api.taskSession.creationConfirmReview).not.toHaveBeenCalled();expect(screen.queryByRole("dialog")).toBeNull();
    const confirm=await creationControl("确认此版本并继续");expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("选区修改意见"),{target:{value:"source feedback"}});
    expect(screen.getByRole("button",{name:"将选区意见带入对话"}).hasAttribute("disabled")).toBe(true);
    await userEvent.click(confirm);expect(h.api.taskSession.creationConfirmReview).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
  });
  it.each(["foreign","stale","no-review","running","activity"] as const)("keeps the rough-cut composer locked for %s state",async kind=>{
    const current=roughCutWaiting();
    if(kind==="foreign")current.creation={...current.creation!,task_session_id:NEXT_ID};
    if(kind==="stale")current.creation={...current.creation!,document_revision:4};
    if(kind==="no-review"){const {pending_review:_review,...creation}=current.creation!;current.creation=creation;}
    if(kind==="running")current.runs=[{...current.runs[0]!,status:"running"}];
    if(kind==="activity")current.conversation.push({...current.conversation[1]!,event_id:`task_session_event_${"z".repeat(26)}`,sequence:3,payload:{type:"process.activity",kind:"knowledge",status:"running",item_count:1}});
    const h=renderRoute(vi.fn(),current);expect((await screen.findByRole("textbox")).hasAttribute("aria-disabled")).toBe(true);expect(h.send).not.toHaveBeenCalled();
  });

  it("routes Continue through a fresh intent when reloaded settings differ from the original work authority",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const current=roughCutWaiting();current.phase="conversing";current.runs=[];current.conversation=[];
    current.creation_intent_required=true;current.agent_composition={schema_version:3,source_selections:{knowledge:[],skills:[]}};
    current.creation={...current.creation!,phase:"working",current_stage:"brief",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},pending_review:undefined};
    current.creation_document={...creationFixture(),revision:current.creation!.document_revision};
    const h=renderRoute(vi.fn(),current);h.api.taskSession.creationContinue=vi.fn(async()=>current);
    const button=await screen.findByRole("button",{name:"继续制作"});
    await waitFor(()=>expect(button.hasAttribute("disabled")).toBe(false));
    await userEvent.click(button);
    await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
    expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({message:"继续制作",expected_metadata_revision:current.revision,agent_composition:current.agent_composition});
    expect(h.api.taskSession.creationContinue).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("preserves ordinary Continue when the selected context already belongs to the work",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const current=roughCutWaiting();current.phase="conversing";current.runs=[];current.conversation=[];current.creation_intent_required=false;
    current.creation={...current.creation!,phase:"working",current_stage:"brief",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},pending_review:undefined};
    current.creation_document={...creationFixture(),revision:current.creation!.document_revision};
    const h=renderRoute(vi.fn(),current);h.api.taskSession.creationContinue=vi.fn(async()=>current);
    await userEvent.click(await screen.findByRole("button",{name:"继续制作"}));
    await waitFor(()=>expect(h.api.taskSession.creationContinue).toHaveBeenCalledOnce());
    expect(h.creationNewIntent).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
    expect(h.api.taskSession.creationContinue).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,expected_revision:7,document_revision:3}));expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("shows the unresolved execution notice without a pending settings change",async()=>{
    const current=roughCutWaiting();current.phase="idle";current.last_outcome="failed";current.runs=[];current.conversation=[];
    current.creation={...current.creation!,phase:"working",pending_review:undefined,recoverable_status:{code:"execution_result_unknown",label:"Execution result unknown"}};
    current.creation_intent_required=false;
    renderRoute(vi.fn(),current);
    expect(await screen.findByText(/上一轮操作的结果尚未确认/u)).toBeTruthy();
    expect(screen.getByText("等待核对原操作回执")).toBeTruthy();
    expect(screen.queryByText("可继续",{exact:true})).toBeNull();
  });
  it("checks the original unresolved image without sending a fresh Agent turn",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const current=roughCutWaiting();current.phase="idle";current.last_outcome="failed";current.conversation=[];
    current.runs=current.runs.map(run=>({...run,status:"failed"}));
    current.creation={...current.creation!,phase:"working",current_stage:"brief",pending_review:undefined,recoverable_status:{code:"execution_result_unknown",label:"Execution result unknown"}};
    current.creation_document={...creationFixture(),revision:current.creation!.document_revision};
    current.creation_intent_required=false;
    current.creation_image_outcome={schema_version:1,code:"IMAGE_RESULT_UNCONFIRMED",task_id:current.runs[0]!.task_id,asset:{name:"小兔子",angle:"front"}};
    const h=renderRoute(vi.fn(),current);h.api.taskSession.creationContinue=vi.fn(async()=>current);
    expect(await screen.findByText(/小兔子.*正面/u)).toBeTruthy();
    await userEvent.click(screen.getByRole("button",{name:"核对图片结果"}));
    expect(await screen.findByText("已核对，原图片请求的结果仍未确认。")).toBeTruthy();
    expect(h.api.taskSession.creationContinue).toHaveBeenCalledOnce();
    expect(h.api.taskSession.creationContinue).toHaveBeenCalledWith(expect.objectContaining({check_image_task_id:current.runs[0]!.task_id}));
    expect(h.send).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
  });
  it("sends a captured frame once, then shows a real clickable history image after reopening", async () => {
    const {makeVideoFeedbackImage}=await import("../../src/renderer/src/features/tasks/MessageImages.js");
    const {taskAgentFileReferenceSchema,artifactRefSchema}=await import("@onepix/domain");
    const reference=taskAgentFileReferenceSchema.parse({schema_version:1,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"截图 57.000s.png",kind:"image",scope:{kind:"global"}});
    const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"b".repeat(26)}`,kind:"video",task_id:"task_fixture_render",digest:"b".repeat(64)});
    const frame=makeVideoFeedbackImage("截图 57.000s",{blob:new Blob(["pixels"],{type:"image/png"}),timestampMs:57000,timestampSource:"presented-frame",width:1920,height:1080,frameIndex:1710,fps:{numerator:30,denominator:1}},{artifact,documentRevision:11});
    let current=detail();
    const importMessageImage=vi.fn(async()=>reference);
    const previewMessageImage=vi.fn(async()=>({media_type:"image/png",base64:"cGl4ZWxz"}));
    const send=vi.fn<OnePixApi["taskSession"]["send"]>(async request=>{
      current=appendUserMessage(current,3,request.message,current.revision+1);
      current.conversation[3]!.payload={type:"user.message",message:request.message,images:request.images};
      return current;
    });
    const api={agent:availableAgentApi(),project:{importMessageImage,previewMessageImage},taskResources:taskResourceApi(),
      taskSession:{get:async()=>current,subscribe:()=>()=>undefined,send}} as unknown as OnePixApi;
    const accepted=vi.fn();
    const locale={get:async()=>({ui_language:"zh-CN"}),update:async()=>({})};
    vi.stubGlobal("IntersectionObserver",undefined);
    try {
      const view=render(<LocaleProvider settings={locale}><TaskSessionRoute api={api} utilityReady taskSessionId={ID} incomingVideoFeedback={frame} onVideoFeedbackAccepted={accepted}/></LocaleProvider>);
      const tray=await screen.findByRole("group",{name:"本次消息图片"});
      const input=screen.getByRole("textbox",{name:"对话消息"});
      expect(tray.compareDocumentPosition(input)&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      expect(accepted).toHaveBeenCalledOnce();
      const removeFile=new File(["extra"],"第二张.png",{type:"image/png"});
      fireEvent.paste(input,{clipboardData:{items:[{kind:"file",getAsFile:()=>removeFile}],files:[removeFile]}});
      expect(within(tray).getByText("第二张.png")).toBeTruthy();
      const remove=Array.from(tray.querySelectorAll("button")).find(button=>button.getAttribute("aria-label")?.includes("第二张.png")&&button.classList.contains("icon-button"));
      fireEvent.click(remove!);
      expect(within(tray).queryByText("第二张.png")).toBeNull();
      await pasteDraft(input, "修正这一处对白");
      await waitFor(()=>expect(screen.getByRole("button",{name:"开始"}).hasAttribute("disabled")).toBe(false));
      fireEvent.click(screen.getByRole("button",{name:"开始"}));
      await waitFor(()=>expect(screen.queryByRole("group",{name:"本次消息图片"})).toBeNull());
      expect(importMessageImage).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]![0].images).toEqual([{reference,media_type:"image/png",frame:frame.frame}]);
      view.unmount();
      renderTaskRoute(api);
      const thumbnail=await screen.findByRole("img",{name:reference.display_name});
      expect(thumbnail.getAttribute("src")).toBe("data:image/png;base64,cGl4ZWxz");
      fireEvent.click(screen.getByRole("button",{name:`预览 ${reference.display_name}`}));
      const dialog=await screen.findByRole("dialog",{name:reference.display_name});
      expect(await within(dialog).findByRole("img",{name:reference.display_name})).toBeTruthy();
      expect(previewMessageImage).toHaveBeenCalledWith(ID,reference);
      fireEvent.click(within(dialog).getByRole("button",{name:"关闭图片预览"}));
      expect(screen.queryByRole("dialog",{name:reference.display_name})).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
  it("routes a plain ‘继续’ message to the current adopted work without a fresh model intent",async()=>{
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const current=roughCutWaiting();current.phase="conversing";current.runs=[];current.conversation=[];current.creation_intent_required=false;
    current.creation={...current.creation!,phase:"working",current_stage:"brief",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},pending_review:undefined};
    current.creation_document={...creationFixture(),revision:current.creation.document_revision};
    const h=renderRoute(vi.fn(),current);h.api.taskSession.creationContinue=vi.fn(async()=>current);
    const input=await screen.findByRole("textbox",{name:"对话消息"});
    await pasteDraft(input, "继续");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.api.taskSession.creationContinue).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,document_revision:3,expected_revision:7})));
    await waitFor(()=>expect(input.textContent).toBe(""));
    expect(h.creationNewIntent).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("shows original incomplete resource readiness while permitting an ordinary maintenance send only",async()=>{
    const current=detail();current.creation_readiness={schema_version:1,status:"resource_preparation_pending",issues:["style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue"]};
    const h=renderRoute(vi.fn(),current);h.api.taskSession.approve=vi.fn(async()=>current);
    await screen.findByText("原样式准备尚未完成。可以继续对话和维护资源；依赖该样式的生成暂不可用。");
    await pasteDraft(screen.getByRole("textbox"),"读取我的来源资料并回复，不生成视频");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());expect(h.generate).not.toHaveBeenCalled();expect(h.api.taskSession.approve).not.toHaveBeenCalled();
  });
  it("acknowledges explicit plan revision then plans only after the concrete subsequent message",async()=>{
    const initial={...detail(),agent_composition:{schema_version:2 as const,source_selections:{knowledge:[],skills:[]}},phase:"awaiting_approval" as const,plan:agentPlanSummarySchema.parse({approval_points:[],budget:{max_approval_points:3,max_cost_microunits:5000000,max_time_ms:300000,max_tool_calls:3},bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),plan_id:`pln_${"a".repeat(32)}`,capability_selections:[],capability_requirements:[],citations:[],estimates:{approval_points:0,cost_microunits:0,time_ms:1,tool_calls:1},output_kinds:["video"],pipeline:{id:"standard",version:"1.0.0"},skill:{id:"script-to-video",version:"1.0.0"},steps:[{description:"Original visible plan",id:"render",stage:"finalize",tools:[{id:"media.render",version:"1.0.0"}]}],warnings:[]})};
    const h=renderRoute(vi.fn(),initial);
    await screen.findByRole("button",{name:"查看计划审阅"});
    await userEvent.click(screen.getByRole("button",{name:"修改"}));
    await waitFor(()=>expect(h.reject).toHaveBeenCalledOnce());
    expect(h.reject).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,expected_revision:1,idempotency_key:expect.stringMatching(/^task_session_operation_/)}));expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("请说明计划需要怎样修改，然后开始生成新计划。");
    expect(h.generate).not.toHaveBeenCalled();expect(h.send).not.toHaveBeenCalled();
    await pasteDraft(screen.getByRole("textbox"),"改为纪录片并保留来源事实");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,message:"改为纪录片并保留来源事实",expected_revision:2}));
    expect(h.generate).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,expected_revision:3}));
    expect(vi.mocked(h.api.taskSession.generate).mock.calls[0]![0].idempotency_key).not.toBe(vi.mocked(h.api.taskSession.send).mock.calls[0]![0].idempotency_key);
  });
  it("offers a new explicit grant for a completed approved work without a transcript", async () => {
    const current = detail();
    current.conversation = [];
    current.runs = [{ task_id: `task_${"a".repeat(26)}`, ordinal: 1, selected: true, artifact_available: true, status: "completed", updated_at: current.updated_at }];
    current.creation = { schema_version: 2, task_session_id: ID, creation_id: "work_completed", aggregate_revision: 7, document_revision: 1, current_stage: "final", current_mode: "plan_review", phase: "completed", recoverable_status: { code: "completed", label: "Creation completed" }, artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } };
    current.creation_document = { id: "work_completed", schema_version: 2, work_kind: "video", revision: 1, shots: [], audio_tracks: [], artifacts: [], timeline: { clips: [] }, resource_bindings: [], brief: { title: "Completed", objective: "Completed", language: "zh-CN", output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 1, duration_tolerance_frames: 0 } } };
    renderRoute(vi.fn(), current);
    await screen.findByRole("textbox", {name:"对话消息"});
    expect(screen.queryByText("继续修改", {exact:true})).toBeNull();
    expect(await screen.findAllByRole("button", {name:"模型设置"})).toHaveLength(1);
    expect(screen.queryByText("做一条兔子视频")).toBeNull();
  });

  it("keeps completed-work resource maintenance in the existing conversation without restarting generation", async () => {
    const current = detail();
    current.agent_composition = {schema_version:3,source_selections:{knowledge:[],skills:[]}};
    current.creation = { schema_version: 2, task_session_id: ID, creation_id: "work_completed", aggregate_revision: 7, document_revision: 1, current_stage: "final", current_mode: "plan_review", phase: "completed", recoverable_status: { code: "completed", label: "Creation completed" }, artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } };
    const h=renderRoute(vi.fn(),current);
    await pasteDraft(await screen.findByRole("textbox",{name:"对话消息"}),"把脚本总结保存为知识");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
    expect(h.creationNewIntent).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("restores manual material tags and removes a reference on the next conversation intent", async () => {
    const current = roughCutWaiting();
    current.phase = "conversing";
    current.runs = [];
    current.creation = {...current.creation!, phase:"working",current_stage:"brief",
      recoverable_status:{code:"ready_to_continue",label:"Ready to continue"}};
    current.agent_composition = {schema_version:3,source_selections:{knowledge:[],skills:[]}};
    const version = {scope:{kind:"global" as const},asset_id:"sun",revision:1,digest:"a".repeat(64)};
    current.creation_assets = {publish_global:true,references:[version]};
    const h = renderRoute(vi.fn(),current);
    const chip = (await screen.findByText("sun")).closest('[data-kind="material"]')!;
    await userEvent.click(screen.getByRole("button",{name:"添加内容"}));
    expect(screen.getByRole("button",{name:"引用素材"})).toBeDefined();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(chip.querySelector("button")!);
    expect(screen.queryByText("sun")).toBeNull();
    expect(h.api.taskSession.update).not.toHaveBeenCalled();
    await pasteDraft(screen.getByRole("textbox",{name:"对话消息"}),"用新素材重新规划");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
    expect(h.creationNewIntent.mock.calls[0]![0].creation_authorization.assets)
      .toEqual({publish_global:true,read_project_ids:[],references:[]});
    expect(h.send).not.toHaveBeenCalled();
  });

  it("uses the one existing model control and sends its saved choice as a new creation intent",async()=>{
    const current={...detail(),agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation:{schema_version:2 as const,task_session_id:ID,creation_id:"work_current",aggregate_revision:7,document_revision:1,current_stage:"brief" as const,current_mode:"interactive" as const,phase:"working" as const,recoverable_status:{code:"ready_to_continue" as const,label:"Ready to continue" as const},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}};
    const h=renderRoute(vi.fn(),current);
    await userEvent.click(await screen.findByRole("button",{name:"模型设置"}));
    const planning=screen.getByRole("combobox",{name:"规划"}) as HTMLSelectElement;
    const explicit=[...planning.options].find(option=>option.value!=="__automatic__"&&!option.disabled)!;
    await userEvent.selectOptions(planning,explicit.value);
    await waitFor(()=>expect(h.api.taskSession.update).toHaveBeenCalledOnce());
    await pasteDraft(screen.getByRole("textbox",{name:"对话消息"}),"用选中的模型继续");
    await userEvent.click(screen.getByRole("button",{name:"开始"}));
    await waitFor(()=>expect(h.creationNewIntent).toHaveBeenCalledOnce());
    expect(h.creationNewIntent.mock.calls[0]![0]).toMatchObject({expected_revision:7,document_revision:1,expected_metadata_revision:2,message:"用选中的模型继续",agent_composition:vi.mocked(h.api.taskSession.update).mock.calls[0]![0].agent_composition});
    expect(h.send).not.toHaveBeenCalled();expect(screen.queryByText("继续修改",{exact:true})).toBeNull();expect(screen.getAllByRole("button",{name:"模型设置"})).toHaveLength(1);
  });

  it.each(["conversation", "new intent"] as const)(
    "falls back to Automatic and keeps an exact surviving execution model for an inactive %s",
    async (path) => {
      const current = detail();
      current.agent_composition = {
        schema_version: 3,
        source_selections: { knowledge: [], skills: [] },
        model_overrides: { schema_version: 2, planning: removedModel, execution: { text: planningModel } },
      };
      if (path === "new intent") {
        current.creation = {
          schema_version: 2, task_session_id: ID, creation_id: "work_current",
          aggregate_revision: 7, document_revision: 1, current_stage: "brief",
          current_mode: "interactive", phase: "working",
          recoverable_status: { code: "ready_to_continue", label: "Ready to continue" },
          artifact_previews: { items: [], offset: 0, total_count: 0 },
          confirmations: { items: [], offset: 0, total_count: 0 },
        };
      }
      const { api, send, creationNewIntent } = renderRoute(vi.fn(), current);

      await userEvent.click(await screen.findByRole("button", { name: "模型设置" }));
      const planning = screen.getByRole<HTMLSelectElement>("combobox", { name: /^规划/u });
      expect(planning.selectedOptions[0]?.textContent).toBe("自动");
      expect(within(planning).getByRole<HTMLOptionElement>("option", { name: "Planning model" }).selected).toBe(false);
      expect(within(planning).queryByRole("option", { name: "不可用的模型选择" })).toBeNull();
      expect(api.taskSession.update).not.toHaveBeenCalled();

      await pasteDraft(screen.getByRole("textbox", { name: "对话消息" }), "继续制作新的短片");
      await userEvent.click(screen.getByRole("button", { name: "开始" }));
      const reconciled = {
        schema_version: 3,
        source_selections: { knowledge: [], skills: [] },
        model_overrides: { schema_version: 2, planning: null, execution: { text: planningModel } },
      };
      if (path === "conversation") {
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        expect(api.taskSession.update).toHaveBeenCalledWith(expect.objectContaining({
          agent_composition: reconciled, expected_revision: 1,
        }));
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ expected_revision: 2 }));
      } else {
        await waitFor(() => expect(creationNewIntent).toHaveBeenCalledOnce());
        expect(creationNewIntent).toHaveBeenCalledWith(expect.objectContaining({ agent_composition: reconciled }));
        expect(api.taskSession.update).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      }
    },
  );

  it("shows the pinned model of a running task even when it is absent from current settings", async () => {
    const current = detail();
    current.phase = "running";
    current.agent_composition = {
      schema_version: 3,
      source_selections: { knowledge: [], skills: [] },
      model_overrides: { schema_version: 2, planning: removedModel },
    };
    const { api, send } = renderRoute(vi.fn(), current);

    await userEvent.click(await screen.findByRole("button", { name: "模型设置" }));
    const planning = screen.getByRole<HTMLSelectElement>("combobox", { name: /^规划/u });
    expect(planning.selectedOptions[0]?.textContent).toBe(removedModel.model_id);
    expect(planning.disabled).toBe(true);
    expect(api.taskSession.update).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("recovers preserved old selection with exact refs and waits for persistence before sending; failed saves restore prior selection",async()=>{
    const original={...detail(),agent_composition:{context_documents:[{document_id:"old-file",display_label:"old.md"}],selected_skills:[]}};
    const h=renderRoute(vi.fn(),original,taskResourceApi([resourceDescriptor()]));
    await screen.findByText("旧上下文已保留。请重新选择或导入知识与技能参考后继续。");
    const user=userEvent.setup();const textbox=screen.getByRole("textbox");await pasteDraft(textbox,"继续制作");
    const start=screen.getByRole("button",{name:"开始"});expect(start).toHaveProperty("disabled",true);
    let complete!:(value:TaskSessionDetailViewV1)=>void;
    vi.mocked(h.api.taskSession.update).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    await user.click(screen.getByRole("button",{name:"添加内容"}));
    await user.click(screen.getByRole("button",{name:"添加技能"}));await user.click(await screen.findByRole("checkbox",{name:/Brand tone/}));
    await waitFor(()=>expect(h.api.taskSession.update).toHaveBeenCalledTimes(1));
    expect(start).toHaveProperty("disabled",true);expect(h.send).not.toHaveBeenCalled();
    const saved=vi.mocked(h.api.taskSession.update).mock.calls[0]![0].agent_composition!;
    expect(saved).toEqual({schema_version:3,source_selections:{knowledge:[],skills:[resourceDescriptor().ref]}});
    complete({...original,agent_composition:saved,revision:2});
    await waitFor(()=>expect(start).toHaveProperty("disabled",false));
    vi.mocked(h.api.taskSession.update).mockRejectedValueOnce(Error("save failed"));
    await user.click(document.querySelector<HTMLButtonElement>(".agent-skill-tags button")!);
    await waitFor(()=>expect(screen.getByText("Brand tone", { selector: ".agent-skill-tag > span" })).toBeDefined());
    await user.click(start);await waitFor(()=>expect(h.send).toHaveBeenCalledTimes(1));
    expect(original.agent_composition.context_documents).toEqual([{document_id:"old-file",display_label:"old.md"}]);
  });

  it("does not publish the previous task detail under a newly selected task id", async () => {
    const pending = deferred<TaskSessionDetailViewV1>();
    const onDetailChange = vi.fn();
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async ({ task_session_id: taskSessionId }) =>
          taskSessionId === ID ? detail() : pending.promise
        ),
        subscribe: vi.fn(() => () => undefined),
      },
    } as unknown as OnePixApi;
    const route = (taskSessionId: typeof ID | typeof NEXT_ID) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskSessionRoute
          api={api}
          onDetailChange={onDetailChange}
          taskSessionId={taskSessionId}
          utilityReady
        />
      </LocaleProvider>
    );
    const rendered = render(route(ID));
    await waitFor(() => expect(onDetailChange).toHaveBeenCalledWith(ID, detail()));
    onDetailChange.mockClear();

    rendered.rerender(route(NEXT_ID));

    await waitFor(() => expect(onDetailChange).toHaveBeenCalled());
    const nextTaskCalls = onDetailChange.mock.calls.filter(([taskSessionId]) =>
      taskSessionId === NEXT_ID
    );
    expect(nextTaskCalls[0]?.[1]).toBeUndefined();
  });

  it("opens a durable Agent conversation at its latest message", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);

    renderRoute();

    const conversation = await screen.findByRole("log");
    await waitFor(() => expect(conversation.scrollTop).toBe(900));
  });

  it("follows new durable messages only while the reader remains near the bottom", async () => {
    let current = detail();
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async () => current),
        subscribe: vi.fn((_taskSessionId, nextListener) => {
          listener = nextListener;
          return () => undefined;
        }),
      },
    } as unknown as OnePixApi;
    renderTaskRoute(api);
    const conversation = await screen.findByRole("log");
    Object.defineProperty(conversation, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, value: 900 });

    conversation.scrollTop = 200;
    fireEvent.scroll(conversation);
    current = appendUserMessage(current, 3, "读者向上滚动后的新消息", 2);
    listener?.(subscriptionDetail(current, 1));
    expect(await screen.findByText("读者向上滚动后的新消息")).toBeDefined();
    expect(conversation.scrollTop).toBe(200);

    conversation.scrollTop = 598;
    fireEvent.scroll(conversation);
    current = appendUserMessage(current, 4, "回到底部后的新消息", 3);
    listener?.(subscriptionDetail(current, 2));
    expect(await screen.findByText("回到底部后的新消息")).toBeDefined();
    await waitFor(() => expect(conversation.scrollTop).toBe(900));
  });

  it("keeps live Batch progress visible after the durable task route opens", async () => {
    const batchDetail: TaskSessionDetailViewV1 = {
      ...detail(),
      conversation: [],
      kind: "manual",
      manual_draft: {
        kind: "batch",
        max_prompt_words: 60,
        min_prompt_words: 30,
        n_scenes: 5,
        narration_max_words: 24,
        narration_min_words: 8,
        title_prefix: "",
        topics: "Alpha\nBeta",
      },
      phase: "running",
      runs: [{
        artifact_available: false,
        ordinal: 1,
        selected: true,
        status: "running",
        task_id: "task_batch",
        updated_at: "2026-09-02T00:00:02.000Z",
      }],
    };
    const subscribe = vi.fn((_batchId, listener) => {
      listener({
        active_index: null,
        batch_id: "task_batch",
        completed: 2,
        items: [
          { index: 0, status: "succeeded", task_id: "task_alpha" },
          { index: 1, status: "failed", task_id: "task_beta", error: {
            code: "WORKFLOW_FAILED",
            message: "Task execution failed",
            retryable: false,
          } },
        ],
        phase: "completed",
        schema_version: 1,
        total: 2,
      });
      return () => undefined;
    });
    const cancel = vi.fn(async () => ({ batch_id: "task_batch" }));
    const api = {
      batch: { cancel, subscribe },
      taskSession: {
        get: vi.fn(async () => batchDetail),
        subscribe: vi.fn(() => () => undefined),
      },
    } as unknown as OnePixApi;
    const onDetailChange = vi.fn();

    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <TaskSessionRoute
          api={api}
          onDetailChange={onDetailChange}
          taskSessionId={ID}
          utilityReady
        />
      </LocaleProvider>,
    );

    await waitFor(() => expect(onDetailChange).toHaveBeenCalledWith(ID, batchDetail));
    expect(screen.queryByRole("heading", { name: "2 of 2 complete" })).toBeNull();
    expect(subscribe).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel task" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("task_batch"));
  });

  it("reports Batch cancellation failures through the durable task operation", async () => {
    const batchDetail: TaskSessionDetailViewV1 = {
      ...detail(),
      conversation: [],
      kind: "manual",
      manual_draft: {
        kind: "batch",
        max_prompt_words: 60,
        min_prompt_words: 30,
        n_scenes: 5,
        narration_max_words: 24,
        narration_min_words: 8,
        title_prefix: "",
        topics: "Alpha\nBeta",
      },
      phase: "running",
      runs: [{
        artifact_available: false,
        ordinal: 1,
        selected: true,
        status: "running",
        task_id: "task_batch",
        updated_at: "2026-09-02T00:00:02.000Z",
      }],
    };
    const cancel = vi.fn(async () => {
      throw Object.assign(new Error("unavailable"), { code: "unavailable", retryable: true });
    });
    const api = {
      batch: { cancel, subscribe: vi.fn(() => () => undefined) },
      taskSession: {
        get: vi.fn(async () => batchDetail),
        subscribe: vi.fn(() => () => undefined),
      },
    } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <TaskSessionRoute
          api={api}
          taskSessionId={ID}
          utilityReady
        />
      </LocaleProvider>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Cancel task" }));
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel task" }).disabled)
      .toBe(false);
  });

  it("does not fabricate complete Batch progress when reopened without live activity", async () => {
    const batchDetail: TaskSessionDetailViewV1 = {
      ...detail(),
      conversation: [],
      kind: "manual",
      last_outcome: "failed",
      manual_draft: {
        kind: "batch",
        max_prompt_words: 60,
        min_prompt_words: 30,
        n_scenes: 5,
        narration_max_words: 24,
        narration_min_words: 8,
        title_prefix: "",
        topics: "Alpha\nBeta",
      },
      phase: "idle",
      runs: [{
        artifact_available: false,
        ordinal: 1,
        selected: true,
        status: "failed",
        task_id: "task_batch",
        updated_at: "2026-09-02T00:00:02.000Z",
      }],
    };
    const api = {
      batch: { subscribe: vi.fn(() => { throw new Error("not live"); }) },
      taskSession: {
        get: vi.fn(async () => batchDetail),
        subscribe: vi.fn(() => () => undefined),
      },
    } as unknown as OnePixApi;
    const onDetailChange = vi.fn();
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <TaskSessionRoute
          api={api}
          onDetailChange={onDetailChange}
          taskSessionId={ID}
          utilityReady
        />
      </LocaleProvider>,
    );

    await waitFor(() => expect(onDetailChange).toHaveBeenCalledWith(ID, batchDetail));
    expect(screen.queryByText("Run details are temporarily unavailable.")).toBeNull();
    expect(screen.queryByRole("heading", { name: "2 of 2 complete" })).toBeNull();
  });

  it.each(["agent", "manual"] as const)("omits the saved %s metadata row from the composer", async kind => {
    const original = kind === "manual"
      ? { ...roughCutWaiting(), kind, phase: "idle" as const, conversation: [] }
      : detail();
    renderRoute(vi.fn(), original);
    if (kind === "manual") await userEvent.click(await screen.findByRole("button", { name: "对话编辑" }));

    const composer = await screen.findByRole("group", { name: "Agent 创作区" });
    expect(within(composer).getByRole("textbox", { name: "对话消息" })).toBeDefined();
    expect(within(composer).queryByRole("group", { name: "任务设置" })).toBeNull();
  });

  it("restores persisted turns, folds process details in the reply, and uses one Start control", async () => {
    const { generate, onChanged, send } = renderRoute();
    expect(await screen.findByText("你希望画风偏卡通还是写实？")).toBeDefined();
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(1));
    const log = screen.getByRole("log");
    const shell = log.closest("[data-conversation-content]");
    expect(shell?.getAttribute("data-conversation-session")).toBe(ID);
    expect(shell?.querySelector("[data-composer-seat] [role=group]")).not.toBeNull();
    expect(log.querySelectorAll("[data-row-key]")).toHaveLength(1);
    expect(log.querySelector("[data-text-interaction-source]")?.textContent).toContain("你希望画风偏卡通还是写实？");
    const disclosure = screen.getByRole("button", {name: "任务过程 · 1 步"});
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(disclosure.hasAttribute("data-disclosure-row")).toBe(true);
    const process = disclosure.closest<HTMLElement>(".task-session-process");
    await userEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(within(process!).getByText("已召回知识")).toBeDefined();
    expect(within(process!).getByText("2")).toBeDefined();
    expect(process?.closest(".agent-message-bubble")?.textContent)
      .toContain("你希望画风偏卡通还是写实？");

    const composer = screen.getByRole("textbox", { name: "对话消息" });
    await pasteDraft(composer, "卡通风格");
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    expect(screen.queryByRole("button", { name: "生成方案" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      message: "卡通风格",
      task_session_id: ID,
    })));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(2));
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps a series message in the composer until the queue acknowledges it", async () => {
    const initial = detail();
    const pending = Promise.withResolvers<TaskSessionDetailViewV1>();
    const { send } = renderRoute(vi.fn(), initial);
    send.mockImplementationOnce(() => pending.promise);
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "对话消息" });
    const message = "给反超这一集加背景音乐";
    await pasteDraft(input, message);
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(input.textContent).toBe(message);

    const operationId = send.mock.calls[0]![0].idempotency_key;
    const accepted = {
      ...initial, revision: 2,
      creation_series_queue: [{ operation_id: operationId, user_event_id: operationId, status: "queued" as const,
        message, timestamp: initial.updated_at }],
    };
    await act(async () => pending.resolve(accepted));
    const timeline = screen.getByRole("log");
    expect(await within(timeline).findByText(message)).toBeDefined();
    expect(within(timeline).getByText("已发送，等待当前任务处理")).toBeDefined();
    expect(input.textContent).toBe("");
  });

  it("keeps a failed queued message on its original page when continuing a long conversation", async () => {
    const initial = detail();
    const operationId = `task_session_operation_${"q".repeat(26)}`;
    const message = "已切换模型供应商，继续任务。";
    const current = { ...initial.conversation[0]!, event_id: `task_session_event_${"n".repeat(26)}`, sequence: 1616,
      timestamp:"2026-12-30T01:46:00.000Z", payload: {type:"user.message" as const, message:"继续任务。"} };
    const { api } = renderRoute(vi.fn(), { ...initial, conversation_previous_cursor: current.sequence, conversation:[current],
      creation_series_queue:[{ operation_id:operationId, user_event_id:operationId, status:"failed", message, timestamp:"2026-12-28T15:07:59.037Z" }] });
    const log = within(await screen.findByRole("log"));
    expect(log.getByText("继续任务。")).toBeDefined();
    expect(log.queryByText(message)).toBeNull();
    expect(log.queryByText(/这条消息未能处理/u)).toBeNull();
    vi.mocked(api.taskSession.get).mockResolvedValueOnce({...initial, conversation:[{
      ...initial.conversation[0]!, sequence:794, timestamp:"2026-12-28T15:08:21.628Z",
      creation:{event_id:operationId,document_revision:14,stage:"brief"},payload:{type:"user.message",message},
    }]});
    await userEvent.click(log.getByRole("button",{name:"加载更早的消息"}));
    const original = await log.findByText(message);
    expect(log.getAllByText(message)).toHaveLength(1);
    expect(log.getAllByText(/这条消息未能处理/u)).toHaveLength(1);
    expect(original.compareDocumentPosition(log.getByText("继续任务。")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("interleaves unmatched queue history without shifting the latest turn or losing cancellation", async () => {
    const initial = detail();
    const entry = (key:string,status:"failed"|"cancelled"|"queued",timestamp:string) => {
      const operation_id = `task_session_operation_${key.repeat(26)}`;
      return { operation_id, user_event_id:operation_id, status, message:"queue-"+key, timestamp };
    };
    renderRoute(vi.fn(), {...initial, conversation:[...initial.conversation, {
      ...initial.conversation[0]!, event_id:`task_session_event_${"n".repeat(26)}`, sequence:3,
      timestamp:"2026-09-02T00:05:00Z", payload:{type:"user.message",message:"新的创作要求"},
    }],creation_series_queue:[
      entry("q","queued","2026-09-02T00:06:00Z"),
      entry("f","failed","2026-09-02T00:04:00Z"),
      entry("c","cancelled","2026-09-02T08:03:00+08:00"),
    ]});
    const timeline=await screen.findByRole("log");
    expect(Array.from(timeline.querySelectorAll(".agent-message--user .agent-message-bubble"),row=>row.textContent))
      .toEqual(["做一条兔子视频","queue-c","queue-f","新的创作要求","queue-q"]);
    expect(within(timeline).getAllByRole("button",{name:"取消这条消息"})).toHaveLength(1);
  });

  it("explains cancelled creation without blaming context or model processing", async () => {
    const initial = detail();
    renderRoute(vi.fn(), {...initial,conversation:[...initial.conversation,{
      ...initial.conversation[1]!, event_id:`task_session_event_${"v".repeat(26)}`, sequence:3,
      payload:{type:"system.notice",notice:"process_unavailable",code:"creation_cancelled_requires_new_intent"},
    }]});
    const log=within(await screen.findByRole("log"));
    expect(log.queryByText(/上下文或模型处理失败/u)).toBeNull();
    expect(log.getByText("本次创作已取消。如需继续，请发送新的创作要求。")).toBeDefined();
  });

  it("cancels the exact queue entry before its user message enters the conversation", async () => {
    const initial = detail();
    initial.phase = "running";
    const operationId = `task_session_operation_${"q".repeat(26)}`;
    const message = "给反超这一集加背景音乐";
    const queued = { operation_id: operationId, user_event_id: operationId, status: "queued" as const, message, timestamp: initial.updated_at };
    const { cancel } = renderRoute(vi.fn(), { ...initial, creation_series_queue: [queued] });
    const cancelled = { ...initial, revision: 2, creation_series_queue: [{ ...queued, status: "cancelled" as const }] };
    cancel.mockResolvedValueOnce(cancelled);

    const timeline = await screen.findByRole("log");
    const cancelMessage = await within(timeline).findByRole("button", { name: "取消这条消息" });
    expect(within(timeline).getAllByText(message)).toHaveLength(1);
    await userEvent.click(cancelMessage);
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ task_session_id: ID, queued_message_id: operationId })));
    expect(await within(timeline).findByText("已取消这条排队消息")).toBeDefined();
    expect(within(timeline).queryByRole("button", { name: "取消这条消息" })).toBeNull();
  });

  it("shows one user turn and removes queue cancellation once its journal message appears", async () => {
    const initial = detail();
    const operationId = `task_session_operation_${"q".repeat(26)}`;
    const message = "给反超这一集加背景音乐";
    const queued = { ...initial, creation_series_queue: [{ operation_id: operationId, user_event_id: operationId,
      status: "queued" as const, message, timestamp: initial.updated_at }] };
    const { api } = renderRoute(vi.fn(), queued);
    const timeline = await screen.findByRole("log");
    expect(within(timeline).getByRole("button", { name: "取消这条消息" })).toBeDefined();

    const dispatched: TaskSessionDetailViewV1 = { ...queued, conversation: [...initial.conversation, {
      ...initial.conversation[0]!, event_id: `task_session_event_${"q".repeat(26)}`,
      creation: { event_id: operationId, document_revision: 0, stage: "brief" }, sequence: 3,
      payload: { type: "user.message", message },
    }] };
    const listener = vi.mocked(api.taskSession.subscribe).mock.calls[0]![1];
    await act(async () => listener(subscriptionDetail(dispatched, 1)));

    expect(within(timeline).getAllByText(message)).toHaveLength(1);
    expect(within(timeline).queryByRole("button", { name: "取消这条消息" })).toBeNull();
    expect(within(timeline).queryByText("已发送，等待当前任务处理")).toBeNull();
  });

  it("does not let an older assistant failure hide a new message admission error", async () => {
    const initial = detail();
    initial.conversation.push({ ...initial.conversation[2]!, event_id: `task_session_event_${"f".repeat(26)}`, sequence: 3,
      payload: { type: "assistant.failure", code: "WORKFLOW_FAILED", stage: "conversation", retryable: true } });
    const { send } = renderRoute(vi.fn(), initial);
    send.mockRejectedValueOnce({ code: "unavailable", retryable: true });
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "对话消息" });
    const message = "重新提交修改";
    await pasteDraft(input, message);
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    expect(await screen.findByText(/操作失败.*unavailable/u)).toBeDefined();
    expect(input.textContent).toBe(message);
  });

  it("defers a ready planning claim until the queued series message begins execution", async () => {
    const initial = detail();
    initial.creation = { schema_version: 2, task_session_id: ID, creation_id: "work_queued", aggregate_revision: 1,
      document_revision: 0, current_stage: "brief", current_mode: "plan_review", phase: "working",
      recoverable_status: { code: "awaiting_plan_approval", label: "Plan approval required" },
      artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } };
    const oldReady = { reply_sequence: 2, user_event_id: "earlier_message",
      request: { schema_version: 1 as const, task_session_id: ID, expected_revision: 1, idempotency_key: `task_session_operation_${"p".repeat(26)}` } };
    const operationId = `task_session_operation_${"q".repeat(26)}`;
    const queued = { ...initial, creation_planning_ready: oldReady, creation_series_queue: [{ operation_id: operationId, user_event_id: operationId,
      status: "queued" as const, message: "用新要求继续制作", timestamp: initial.updated_at }] };
    const generated = { ...initial, revision: 2, creation_planning_ready: {
      reply_sequence: 4, user_event_id: operationId,
      request: { ...oldReady.request, expected_revision: 2, idempotency_key: `task_session_operation_${"r".repeat(26)}` },
    }, creation_series_queue: [] };
    let publish: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const generate = vi.fn<OnePixApi["taskSession"]["generate"]>(async () => generated);
    const api = { agent: availableAgentApi(), taskResources: taskResourceApi(), taskSession: {
      get: async () => queued, generate,
      subscribe: (_id: string, listener: (event: TaskSessionSubscriptionEventV1) => void) => { publish = listener; return () => undefined; },
    } } as unknown as OnePixApi;
    renderTaskRoute(api);
    await screen.findByText("你希望画风偏卡通还是写实？");
    expect(generate).not.toHaveBeenCalled();
    await act(async () => publish?.(subscriptionDetail(generated, 2)));
    await waitFor(() => expect(generate).toHaveBeenCalledExactlyOnceWith(generated.creation_planning_ready.request));
  });

  it("renders persisted assistant Markdown as readable blocks inside the existing reply bubble", async () => {
    const initial = detail();
    initial.conversation[2] = {
      ...initial.conversation[2]!,
      payload: {
        decision: "continue",
        message: [
          "## 创作建议",
          "",
          "保留 **重点**，补充 *节奏*，使用 `shot_id`。",
          "",
          "3. 确认主题",
          "4. 制作分镜",
          "",
          "- 保留来源",
          "- 检查画面",
          "",
          "> 请先查看预览。",
          "",
          "```json",
          '{"shot_id":"shot_1"}',
          "```",
          "",
          "| 阶段 | 结果 |",
          "| --- | --- |",
          "| 分镜 | 待查看 |",
        ].join("\n"),
        rolling_summary: "创作建议",
        rolling_summary_revision: 1,
        type: "assistant.reply",
      },
    };
    renderRoute(vi.fn(), initial);

    const heading = await screen.findByRole("heading", { name: "创作建议", level: 2 });
    const bubble = heading.closest<HTMLElement>(".task-session-assistant-bubble")!;
    expect(within(bubble).getByText("重点").tagName).toBe("STRONG");
    expect(within(bubble).getByText("节奏").tagName).toBe("EM");
    expect(within(bubble).getByText("shot_id").tagName).toBe("CODE");
    const lists = within(heading.parentElement!).getAllByRole("list");
    expect(lists.map(list => list.tagName)).toEqual(["OL", "UL"]);
    expect(lists[0]?.getAttribute("start")).toBe("3");
    expect(within(lists[0]!).getAllByRole("listitem").map(item => item.textContent))
      .toEqual(["确认主题", "制作分镜"]);
    expect(within(bubble).getByText("请先查看预览。").closest("blockquote")).not.toBeNull();
    const codeBlock = within(bubble).getByText('{"shot_id":"shot_1"}').closest("pre")!;
    const table = within(bubble).getByRole("table");
    expect(codeBlock).not.toBeNull();
    expect(table.textContent).toContain("待查看");
    expect(document.querySelector(".agent-message--user .agent-message-bubble")?.textContent).toBe("做一条兔子视频");

    const { readFile } = await import("node:fs/promises");
    const style = document.createElement("style");
    style.textContent = await readFile("apps/desktop/src/renderer/src/app.css", "utf8");
    document.head.append(style);
    try {
      expect(getComputedStyle(codeBlock).overflowX).toBe("auto");
      expect(getComputedStyle(codeBlock).whiteSpace).toBe("pre");
      expect(getComputedStyle(table.parentElement!).overflowX).toBe("auto");
      expect(Number.parseFloat(getComputedStyle(heading.parentElement!).minWidth)).toBe(0);
    } finally {
      style.remove();
    }
  });

  it("keeps assistant HTML, remote images and unsafe link destinations inert", async () => {
    const initial = detail();
    initial.conversation[2] = {
      ...initial.conversation[2]!,
      payload: {
        decision: "continue",
        message: [
          "[资料](https://example.com/source?q=onePix) [网站](http://example.org)",
          "",
          "[脚本](javascript:alert%281%29) [数据](data:text/html,unsafe)",
          "[文件](file:///tmp/private.txt) [相对地址](/settings) [协议地址](//example.com)",
          "",
          '<script>alert("unsafe")</script><iframe src="https://example.com"></iframe>',
          '<img src="https://example.com/tracker.png" onerror="alert(1)">',
          "",
          "![参考图片](https://example.com/reference.png)",
        ].join("\n"),
        rolling_summary: "资料",
        rolling_summary_revision: 1,
        type: "assistant.reply",
      },
    };
    renderRoute(vi.fn(), initial);

    const source = await screen.findByText("https://example.com/source?q=onePix");
    const bubble = source.closest<HTMLElement>(".task-session-assistant-bubble")!;
    expect(source.parentElement?.textContent).toBe("资料 (https://example.com/source?q=onePix)");
    expect(within(bubble).getByText("http://example.org")).toBeDefined();
    expect(within(bubble).queryAllByRole("link")).toHaveLength(0);
    for (const label of ["脚本", "数据", "文件", "相对地址", "协议地址", "参考图片"]) {
      expect(within(bubble).getByText(label).closest("a")).toBeNull();
    }
    expect(bubble.querySelector("script, iframe, img")).toBeNull();
  });

  it.each([
    ["provider_timeout", "模型请求超时。", "可以重试此操作。"],
    ["model_output_schema_mismatch", "创作模型返回的数据不符合所需格式。", "重试或选择其他兼容的创作模型。"],
  ])("renders a readable %s failure and recovery action inside the owning assistant bubble", async (reason, message, action) => {
    const failed = {
      ...detail(),
      conversation: [
        ...detail().conversation.slice(0, 1),
        {
          event_id: `task_session_event_${"f".repeat(26)}`,
          payload: {
            code: "PROVIDER_TRANSIENT" as const,
            reason,
            retryable: true,
            stage: "conversation" as const,
            type: "assistant.failure" as const,
          },
          schema_version: 1 as const,
          sequence: 1,
          task_session_id: ID,
          timestamp: "2026-09-02T00:00:01.000Z",
        },
      ],
    };
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async () => failed),
        subscribe: vi.fn(() => () => undefined),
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
        <TaskSessionRoute api={api} taskSessionId={ID} utilityReady />
      </LocaleProvider>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.closest(".agent-message-bubble")?.textContent).toContain("PROVIDER_TRANSIENT");
    expect(within(alert).getByText(message)).toBeDefined();
    expect(within(alert).getByText(action)).toBeDefined();
    expect(alert.textContent).not.toContain(reason);
    expect(document.querySelector(".task-session-route > .inline-error")).toBeNull();
  });

  it("renders reply deltas immediately and replaces them with the durable assistant reply", async () => {
    let current = detail();
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const release = deferred<void>();
    const streamedUser = {
      event_id: `task_session_event_${"e".repeat(26)}`,
      payload: { message: "开始生成", type: "user.message" as const },
      schema_version: 1 as const,
      sequence: 3,
      task_session_id: ID,
      timestamp: "2026-09-02T00:00:03.000Z",
    };
    const send = vi.fn<OnePixApi["taskSession"]["send"]>(async (request) => {
      current = { ...current, conversation: [...current.conversation, streamedUser] };
      listener?.(subscriptionDetail(current, 1));
      listener?.({
        delta_sequence: 0,
        operation_id: request.idempotency_key,
        schema_version: 1,
        sequence: 2,
        task_session_id: ID,
        text: "**正在生成回复……**",
        timestamp: "2026-09-02T00:00:04.000Z",
        turn_sequence: 3,
        type: "reply.delta",
      });
      listener?.({
        delta_sequence: 0,
        operation_id: request.idempotency_key,
        schema_version: 1,
        sequence: 3,
        task_session_id: ID,
        text: "重复内容",
        timestamp: "2026-09-02T00:00:04.000Z",
        turn_sequence: 3,
        type: "reply.delta",
      });
      listener?.({
        delta_sequence: 2,
        operation_id: request.idempotency_key,
        schema_version: 1,
        sequence: 4,
        task_session_id: ID,
        text: "乱序内容",
        timestamp: "2026-09-02T00:00:04.000Z",
        turn_sequence: 3,
        type: "reply.delta",
      });
      await release.promise;
      current = {
        ...current,
        conversation: [
          ...current.conversation,
          {
            event_id: `task_session_event_${"f".repeat(26)}`,
            payload: {
              decision: "continue",
              message: "完整回复已经生成。",
              rolling_summary: "已完成回复。",
              rolling_summary_revision: 2,
              type: "assistant.reply",
            },
            schema_version: 1,
            sequence: 4,
            task_session_id: ID,
            timestamp: "2026-09-02T00:00:05.000Z",
          },
        ],
      };
      listener?.(subscriptionDetail(current, 5));
      return current;
    });
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async () => current),
        send,
        subscribe: vi.fn((_taskSessionId, nextListener) => {
          listener = nextListener;
          return () => undefined;
        }),
      },
    } as unknown as OnePixApi;
    renderTaskRoute(api);

    const composer = await screen.findByRole("textbox", { name: "对话消息" });
    await pasteDraft(composer, "开始生成");
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    const transient = await screen.findByText("正在生成回复……");
    expect(transient.tagName).toBe("STRONG");
    expect(transient.closest(".agent-message-bubble")?.textContent).toContain("正在生成回复……");
    expect(screen.queryByText(/重复内容|乱序内容/u)).toBeNull();

    release.resolve();
    expect(await screen.findByText("完整回复已经生成。")).toBeDefined();
    await waitFor(() => expect(screen.queryByText("正在生成回复……")).toBeNull());
  });

  it.each(["creation_no_progress", "process_unavailable"] as const)("explains exhausted recovery in a %s notice and preserves the diagnostic code", async notice => {
    const task = detail();
    const { send, generate } = renderRoute(undefined, { ...task, conversation: [
      task.conversation[0]!,
      { ...task.conversation[1]!, payload: { type: "creation.stage", status: "yielded", review: false, label: "Automatic recovery paused after no progress" } },
      { ...task.conversation[2]!, payload: { type: "system.notice", notice, code: "recovery_exhausted" } },
    ] });
    const log = await screen.findByRole("log", {}, { timeout: 8000 });
    const alert = within(log).getByRole("alert");
    expect(alert.textContent).toContain("自动恢复次数已用完");
    expect(alert.textContent).toContain("打开「轨迹」");
    expect(alert.textContent).not.toMatch(/上下文或模型处理失败|重复调用虽然成功/u);
    expect(within(alert).getByText("recovery_exhausted")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  function recoveryEvents(task: TaskSessionDetailViewV1) {
    return (sequence: number, payload: TaskConversationEventV1["payload"]): TaskConversationEventV1 => ({
      ...task.conversation[0]!, sequence, event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,
      creation:{stage:"brief",document_revision:14,event_id:`receipt:${sequence}`}, payload,
    });
  }

  it.each([
    ["recovery_not_allowed", "process_unavailable", "请先打开「轨迹」核对原操作", "创作已暂停，请先处理原操作的问题"],
    ["repeated_success_no_progress", "creation_no_progress", "重复调用虽然成功", "重复操作未推进创作"],
  ] as const)("shows %s guidance only while the corresponding pause remains current", async (code,notice,guidance,label)=>{
    const task = detail();
    const row = recoveryEvents(task);
    const pause = {type:"system.notice",notice,code} as const;
    renderRoute(undefined, {...task, conversation: [
      task.conversation[0]!, row(101,pause),
      row(102,{type:"creation.stage",status:"running",review:false,label:"Creation continued"}),
      row(104,pause),
    ]});
    const log = await screen.findByRole("log", {}, {timeout:8000});
    const alert = within(log).getByRole("alert");
    expect(alert.textContent).toContain(guidance);
    expect(alert.textContent).toContain(code);
    expect(log.textContent).not.toContain("上下文或模型处理失败");
    await userEvent.click(screen.getByRole("button",{name:"轨迹"}));
    const dialog=within(await screen.findByRole("dialog",{name:"调用轨迹"}));
    fireEvent.change(dialog.getByRole("searchbox"),{target:{value:code}});
    expect(dialog.getByRole("region",{name:"记录详情"}).textContent).toContain(label);
  });

  it.each(["running","resumed","paused-again"] as const)("retires an exhausted recovery notice after Continue in the same turn (%s)",async mode=>{
    const task = detail();
    const row = recoveryEvents(task);
    const paused = {type:"creation.stage",status:"yielded",review:false,label:"Automatic recovery paused after no progress"} as const;
    const exhausted = {type:"system.notice",notice:"creation_no_progress",code:"recovery_exhausted"} as const;
    const {send,generate}=renderRoute(undefined,{...task,...(mode==="running" && {phase:"running" as const}), conversation:[
      task.conversation[0]!,row(881,paused),row(882,exhausted),
      ...(mode==="running" ? [] : [
        row(884,{type:"creation.stage",status:"running",review:false,label:"Creation continued"}),
        row(911,task.conversation[2]!.payload),
      ]),
      ...(mode==="paused-again" ? [row(920,paused),row(921,{...exhausted,notice:"process_unavailable"})] : []),
    ]});
    const log=await screen.findByRole("log", {}, {timeout:8000});
    expect(within(log).queryAllByRole("alert")).toHaveLength(mode==="paused-again"?1:0);
    expect(within(log).queryAllByText("recovery_exhausted")).toHaveLength(mode==="paused-again"?1:0);
    if(mode==="running") expect(log.textContent).toContain("Agent 正在处理");
    if(mode==="resumed") expect(log.textContent).toContain("已继续创作");
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    {code:"workspace_time_binding_mismatch",title:"工作区执行时间策略不匹配"},
    {code:"history_offset_not_utf8_boundary",title:"历史记录的起始位置不在字符边界。请使用上一页返回的下一页位置。"},
    {code:"history_offset_out_of_range",title:"起始位置超出了历史记录的范围。请使用上一页返回的下一页位置。"},
    {code:"history_offset_not_utf8_boundary",title:"历史记录的起始位置不在字符边界。请使用上一页返回的下一页位置。",
      legacyReason:"The encoded data was not valid for encoding utf-8"},
  ] as const)("shows $code once, preserves its code in Trace and omits the synthetic reply when copying (%#)", async entry=>{
    const {code,title}=entry;
    const reason="legacyReason" in entry ? entry.legacyReason : code;
    const task=detail();
    const row = recoveryEvents(task);
    const reply=(text:string)=>({type:"assistant.reply",decision:"continue",message:text,rolling_summary:text,rolling_summary_revision:1} as const);
    const tool=code==="workspace_time_binding_mismatch" ? "workspace.read" : "creation.history.read";
    const diagnostic=code==="workspace_time_binding_mismatch" ? {workspace_failure:code} : {history_failure:code};
    renderRoute(undefined,{...task,conversation:[
      task.conversation[0]!,
      row(901,{type:"creation.stage",label:"Action failed",status:"failed",review:false,
        ...diagnostic,summary:{operation:"command",tool,facts:[{kind:"elapsed_ms",value:41876}]}}),
      row(902,reply(`Action failed: ${JSON.stringify({reason})}`)),
      row(911,reply("已取回任务日志。")),
    ]});
    const log=await screen.findByRole("log", {}, {timeout:8000});
    expect(within(log).getAllByText(title)).toHaveLength(1);
    expect(log.textContent).toContain(tool);
    expect(log.textContent).not.toContain("Action failed");
    expect(log.textContent).not.toContain(reason);
    await userEvent.click(within(log).getByRole("button",{name:"复制回复"}));
    expect(await navigator.clipboard.readText()).toBe("已取回任务日志。");
    await userEvent.click(screen.getByRole("button",{name:"轨迹"}));
    const dialog=within(await screen.findByRole("dialog",{name:"调用轨迹"}));
    fireEvent.change(dialog.getByRole("searchbox"),{target:{value:code}});
    expect(dialog.getByRole("region",{name:"记录详情"}).textContent).toContain(title);
    await userEvent.click(dialog.getByRole("button",{name:"复制轨迹"}));
    expect(JSON.parse(await navigator.clipboard.readText()).events).toMatchObject([{sequence:901,...diagnostic}]);
  });

  it("keeps ordinary replies that include diagnostic text without a matching operation",async()=>{
    const task=detail(),message='Action failed: {"reason":"workspace_operation_outcome_unknown"}';
    renderRoute(undefined,{...task,conversation:[task.conversation[0]!,{...task.conversation[2]!,payload:{
      type:"assistant.reply",decision:"continue",message,rolling_summary:message,rolling_summary_revision:1,
    }}]});
    expect((await screen.findByRole("log")).textContent).toContain(message);
  });

  it("shows a live planning model rate limit delay outside collapsed work steps",async()=>{
    const task=detail();
    task.phase="running";
    task.conversation=task.conversation.slice(0,1);
    const {api}=renderRoute(undefined,task);
    const log=await screen.findByRole("log");
    const listen=vi.mocked(api.taskSession.subscribe).mock.calls[0]![1];
    for(const sequence of [1,2]){
      const progress:TaskConversationEventV1={
        ...task.conversation[0]!,sequence,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,
        creation:{event_id:`event:${sequence}`,stage:"brief",document_revision:1,request_event_id:"req.1"},
        payload:sequence===1?{type:"creation.stage",label:"Model request started",status:"running",review:false}
          :{type:"creation.stage",label:"Model request retried",status:"running",review:false,
            rate_limit:{schema_version:1,attempt:1,reason:"unknown",outcome:"retrying",delay_ms:15000,retry_at:"2026-09-02T00:00:15Z"}},
      };
      await act(async()=>listen({schema_version:1,task_session_id:ID,sequence,timestamp:progress.timestamp,progress}));
    }
    expect(log.textContent).toContain("等待 15 秒后自动重试");
    expect(log.textContent).not.toMatch(/已重新请求模型|HTTP 429/);
    expect(within(log).queryByRole("alert")).toBeNull();
  });

  it("explains a paused planning model rate limit once with the provider's retry time and safe request reference",async()=>{
    const task = detail();
    const rate_limit = {schema_version:1, http_status:429, reason:"tokens", model_id:"provider/text-model", attempt:3,
      request_id_hash:"1234567890ab", outcome:"paused", retry_at:"2026-09-03T10:01:02Z"} as const;
    const row = (sequence:number,payload:TaskConversationEventV1["payload"]):TaskConversationEventV1=>({
      ...task.conversation[0]!,sequence,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,payload,
      creation:{event_id:`event:${sequence}`,stage:"brief",document_revision:1,...(sequence<=2&&{request_event_id:"request:3"})},
    });
    const {send,generate} = renderRoute(undefined,{...task,conversation:[
      task.conversation[0]!,
      row(1,{type:"creation.stage",label:"Model request started",status:"running",review:false}),
      row(2,{type:"assistant.failure",code:"PROVIDER_RATE_LIMITED",reason:"provider_rate_limited",retryable:true,stage:"conversation",rate_limit}),
      row(3,{type:"creation.stage",label:"Creation paused",status:"yielded",review:false}),
      row(4,{type:"system.notice",notice:"process_unavailable",code:"model_request_failed",rate_limit}),
    ]});
    const log = await screen.findByRole("log", {}, {timeout:8000});
    const alert = within(log).getByRole("alert");
    for(const text of ["规划模型限流","已暂停","provider/text-model","HTTP 429","Token","已重试 2 次","1234567890ab",
      new Date(rate_limit.retry_at).toLocaleString("zh-CN",{hourCycle:"h23"})]) expect(alert.textContent).toContain(text);
    expect(log.textContent).not.toMatch(/上下文或模型处理失败|model_request_failed|自动恢复次数已用完/);
    expect(log.textContent?.match(/创作已暂停/g)).toHaveLength(1);
    await userEvent.click(screen.getByRole("button",{name:"轨迹"}));
    const inspector=within(await screen.findByRole("dialog",{name:"调用轨迹"})).getByRole("region",{name:"记录详情"});
    expect(inspector.textContent).toContain("规划模型限流");
    expect(inspector.textContent).toContain("1234567890ab");
    expect(inspector.textContent).not.toContain("上下文或模型处理失败");
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("distinguishes a compaction rate limit from a planning failure with a single pause and a linked trace",async()=>{
    const task=detail();
    const rate_limit={schema_version:1,http_status:429,reason:"tokens",attempt:1,outcome:"paused",model_id:"text-1",request_id_hash:"0123456789ab"} as const;
    const row=(sequence:number,payload:TaskConversationEventV1["payload"]):TaskConversationEventV1=>({
      ...task.conversation[0]!,sequence,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,payload,
      creation:{event_id:`event:${sequence}`,stage:"brief",document_revision:1,...(sequence<=2&&{request_event_id:"context:1"})},
    });
    renderRoute(undefined,{...task,conversation:[
      task.conversation[0]!,
      row(1,{type:"creation.stage",label:"Context compaction started",status:"running",review:false,summary:{operation:"compaction",facts:[]}}),
      row(2,{type:"creation.stage",label:"Context compaction failed",status:"failed",review:false,summary:{operation:"compaction",facts:[]},rate_limit}),
      row(3,{type:"creation.stage",label:"Creation paused",status:"yielded",review:false}),
      row(4,{type:"system.notice",notice:"process_unavailable",code:"context_compaction_failed",rate_limit}),
    ]});
    const log=await screen.findByRole("log",{}, {timeout:8000});
    const alert=within(log).getByRole("alert");
    for(const text of ["上下文压缩","模型限流","text-1","HTTP 429","0123456789ab"]) expect(alert.textContent).toContain(text);
    expect(log.textContent?.match(/模型限流/g)).toHaveLength(1);
    expect(log.textContent).not.toMatch(/规划模型限流|上下文或模型处理失败|上下文压缩失败/);
    await userEvent.click(screen.getByRole("button",{name:"轨迹"}));
    const dialog=within(await screen.findByRole("dialog",{name:"调用轨迹"}));
    const inspector=dialog.getByRole("region",{name:"记录详情"});
    expect(inspector.textContent).toContain("上下文压缩");
    fireEvent.change(dialog.getByRole("searchbox"),{target:{value:"context:1"}});
    expect(inspector.textContent).toContain("上下文压缩");
    expect(inspector.textContent).toContain("0123456789ab");
  });

  it("explains a local lease interruption once in the affected turn and in the trace without suggesting a duplicate send",async()=>{
    const task=detail();
    const operationId=`task_session_operation_${"q".repeat(26)}`;
    const {send,generate}=renderRoute(undefined,{...task,creation_series_queue:[{
      operation_id:operationId,user_event_id:operationId,status:"failed",message:"继续制作",timestamp:task.updated_at,
    }],conversation:[
      {...task.conversation[0]!,creation:{event_id:operationId,stage:"brief",document_revision:14}},
      {...task.conversation[1]!,creation:{event_id:"local:1",stage:"brief",document_revision:14},
        payload:{type:"creation.stage",label:"Creation interrupted",status:"yielded",review:false,
          interruption:{schema_version:1,reason:"execution_lease_lost",model_id:"planning-1",request_status:"not_dispatched",
            lease_reason:"keepalive",heartbeat_gap_ms:2400}}},
    ]});
    const log=await screen.findByRole("log");
    const alert=within(log).getByRole("alert");
    for(const text of ["执行锁","简述","版本 14","规划模型","planning-1","未发出","继续制作"])expect(alert.textContent).toContain(text);
    expect(log.textContent).not.toMatch(/已取消创作|可以重新发送|限流|HTTP 429/);
    await userEvent.click(screen.getByRole("button",{name:"轨迹"}));
    const inspector=within(await screen.findByRole("dialog",{name:"调用轨迹"})).getByRole("region",{name:"记录详情"});
    for(const text of ["执行锁","planning-1","未发出","心跳","2,400 ms"])expect(inspector.textContent).toContain(text);
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps an interruption in history without asking to retry after the same turn has recovered",async()=>{
    const task=detail();
    const {send}=renderRoute(undefined,{...task,conversation:[
      task.conversation[0]!,
      {...task.conversation[1]!,creation:{event_id:"local:1",stage:"brief",document_revision:14},
        payload:{type:"creation.stage",label:"Creation interrupted",status:"yielded",review:false,
          interruption:{schema_version:1,reason:"execution_lease_lost",request_status:"not_dispatched"}}},
      {...task.conversation[2]!,creation:{event_id:"local:2",stage:"brief",document_revision:14},
        payload:{type:"creation.stage",label:"Creation continued",status:"running",review:false}},
    ]});
    const log=await screen.findByRole("log");
    expect(log.textContent).toContain("执行锁");
    expect(log.textContent).toContain("已继续创作");
    expect(log.textContent).not.toContain("点击「继续制作」");
    expect(within(log).queryByRole("alert")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("directs an exhausted quota rate limit to quota recovery without promising a scheduled retry",async()=>{
    const task=detail();
    renderRoute(undefined,{...task,conversation:[task.conversation[0]!,{...task.conversation[1]!,payload:{
      type:"assistant.failure",code:"PROVIDER_RATE_LIMITED",reason:"provider_quota_exceeded",retryable:false,stage:"conversation",
      rate_limit:{schema_version:1,http_status:429,reason:"quota",outcome:"paused",attempt:1},
    }}]});
    const alert=await screen.findByRole("alert");
    expect(alert.textContent).toContain("服务商额度已耗尽");
    expect(alert.textContent).toContain("额度恢复后可从已保存的进度继续");
    expect(alert.textContent).toContain("规划模型");
    expect(alert.textContent).toContain("继续制作");
    expect(alert.textContent).not.toMatch(/稍后重试|自动重试|已重试/);
  });

  it("identifies an older rate limit pause without inventing an HTTP status, retry date or model", async()=>{
    const task=detail();
    renderRoute(undefined,{...task,conversation:[task.conversation[0]!,{...task.conversation[1]!,payload:{
      type:"creation.stage",label:"Automatic recovery paused after no progress",status:"yielded",review:false,
    }},{...task.conversation[2]!,payload:{
      type:"system.notice",notice:"creation_no_progress",code:"recovery_exhausted",
      rate_limit:{schema_version:1,reason:"unknown",outcome:"paused",attempt:3},
    }}]});
    const alert=await screen.findByRole("alert");
    expect(alert.textContent).toContain("规划模型限流");
    expect(alert.textContent).toContain("已重试 2 次");
    expect(alert.textContent).toContain("稍后");
    expect(screen.getByRole("log").textContent).not.toContain("自动恢复未取得进展");
    expect(alert.textContent).not.toMatch(/自动恢复次数已用完|上下文或模型处理失败|429|请求 ID|建议重试时间/);
  });

  it("shows one precise model failure after a pause and retains standalone or unrelated notices", async () => {
    const task = detail();
    const row = (sequence: number, payload: TaskConversationEventV1["payload"]): TaskConversationEventV1 => ({
      ...task.conversation[0]!, event_id: `task_session_event_${String(sequence).padStart(26, "0")}`, sequence, payload,
    });
    const unavailable = { type: "system.notice", notice: "process_unavailable", code: "model_request_failed" } as const;
    const {send, generate} = renderRoute(undefined, { ...task, conversation: [
      task.conversation[0]!,
      row(1, { type: "assistant.failure", code: "CONFIG_INVALID", reason: "provider_endpoint_rejected", stage: "conversation", retryable: false }),
      row(2, { type: "creation.stage", status: "yielded", label: "Creation paused", review: false }),
      row(3, unavailable),
      row(4, { ...unavailable, code: "text_model" }),
      row(5, { type: "user.message", message: "检查另一次对话" }),
      row(6, unavailable),
    ] });
    const log = await screen.findByRole("log", {}, { timeout: 8000 });
    const turns = log.querySelectorAll<HTMLElement>(".task-session-turn");
    const first = within(turns[0]!);
    expect(first.getByText("服务地址或代理未通过本地连接策略校验。")).toBeTruthy();
    expect(first.queryByText("model_request_failed")).toBeNull();
    expect(first.getByText("text_model")).toBeTruthy();
    expect(within(turns[1]!).getByText("model_request_failed")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps a partial streamed reply beside its durable failure in the assistant bubble", async () => {
    let current = detail();
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const streamedUser = {
      event_id: `task_session_event_${"7".repeat(26)}`,
      payload: { message: "生成失败场景", type: "user.message" as const },
      schema_version: 1 as const,
      sequence: 3,
      task_session_id: ID,
      timestamp: "2026-09-02T00:00:03.000Z",
    };
    const send = vi.fn<OnePixApi["taskSession"]["send"]>(async (request) => {
      current = { ...current, conversation: [...current.conversation, streamedUser] };
      listener?.(subscriptionDetail(current, 1));
      listener?.({
        delta_sequence: 0,
        operation_id: request.idempotency_key,
        schema_version: 1,
        sequence: 2,
        task_session_id: ID,
        text: "已完成一部分，",
        timestamp: "2026-09-02T00:00:04.000Z",
        turn_sequence: 3,
        type: "reply.delta",
      });
      current = {
        ...current,
        conversation: [
          ...current.conversation,
          {
            event_id: `task_session_event_${"8".repeat(26)}`,
            payload: {
              code: "PROVIDER_TRANSIENT",
              reason: "provider_timeout",
              retryable: true,
              stage: "planning",
              type: "assistant.failure",
            },
            schema_version: 1,
            sequence: 4,
            task_session_id: ID,
            timestamp: "2026-09-02T00:00:05.000Z",
          },
        ],
      };
      listener?.(subscriptionDetail(current, 3));
      listener?.({
        delta_sequence: 1,
        operation_id: request.idempotency_key,
        schema_version: 1,
        sequence: 4,
        task_session_id: ID,
        text: "迟到内容",
        timestamp: "2026-09-02T00:00:06.000Z",
        turn_sequence: 3,
        type: "reply.delta",
      });
      throw Object.assign(new Error("provider_timeout"), {
        code: "internal_error",
        retryable: true,
      });
    });
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async () => current),
        send,
        subscribe: vi.fn((_taskSessionId, nextListener) => {
          listener = nextListener;
          return () => undefined;
        }),
      },
    } as unknown as OnePixApi;
    renderTaskRoute(api);

    const composer = await screen.findByRole("textbox", { name: "对话消息" });
    await pasteDraft(composer, "生成失败场景");
    await userEvent.click(screen.getByRole("button", { name: "开始" }));

    const alert = await screen.findByRole("alert");
    const bubble = alert.closest(".agent-message-bubble");
    expect(bubble?.textContent).toContain("已完成一部分，");
    expect(bubble?.textContent).toContain("未完成的回复");
    expect(bubble?.textContent).toContain("PROVIDER_TRANSIENT");
    expect(bubble?.textContent).not.toContain("迟到内容");
    expect(document.querySelector(".task-session-route > .inline-error")).toBeNull();
  });

  it("does not let a stale equal-revision read overwrite a newer conversation event", async () => {
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const stale = deferred<TaskSessionDetailViewV1>();
    const newer = {
      ...detail(),
      conversation: [
        ...detail().conversation,
        {
          event_id: `task_session_event_${"9".repeat(26)}`,
          payload: { message: "较新的对话", type: "user.message" as const },
          schema_version: 1 as const,
          sequence: 3,
          task_session_id: ID,
          timestamp: "2026-09-02T00:00:03.000Z",
        },
      ],
    };
    const api = {
      agent: availableAgentApi(),

      taskResources:taskResourceApi(),
      taskSession: {
        get: vi.fn(async () => stale.promise),
        subscribe: vi.fn((_taskSessionId, nextListener) => {
          listener = nextListener;
          return () => undefined;
        }),
      },
    } as unknown as OnePixApi;
    renderTaskRoute(api);
    await waitFor(() => expect(listener).toBeDefined());
    listener?.(subscriptionDetail(newer, 1));
    expect(await screen.findByText("较新的对话")).toBeDefined();

    stale.resolve({ ...detail(), display_title: "过期标题" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("较新的对话")).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "过期标题" })).toBeNull();
  });

  it("can supersede a pending send with cancellation from the same run control", async () => {
    let resolveSend!: (value: TaskSessionDetailViewV1) => void;
    const pendingSend = new Promise<TaskSessionDetailViewV1>((resolve) => {
      resolveSend = resolve;
    });
    const { cancel, send } = renderRoute();
    send.mockImplementationOnce(async () => pendingSend);
    const composer = await screen.findByRole("textbox", { name: "对话消息" });
    await pasteDraft(composer, "开始生成");
    await userEvent.click(screen.getByRole("button", { name: "开始" }));
    await userEvent.click(await screen.findByRole("button", { name: "取消任务" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    resolveSend(detail(2));
  });

  it("restores the cancel control from a persisted planning phase", async () => {
    const { cancel } = renderRoute(vi.fn(), { ...detail(), phase: "planning" });

    await userEvent.click(await screen.findByRole("button", { name: "取消任务" }));

    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  });

  it("restores cancellation for a background creation continuation before plan approval", async () => {
    const current = roughCutWaiting();
    current.phase = "running";
    current.runs = [];
    current.creation = {...current.creation!,phase:"working",current_mode:"plan_review",recoverable_status:{code:"awaiting_plan_approval",label:"Plan approval required"}};
    delete current.creation.pending_review;
    const {cancel} = renderRoute(vi.fn(),current);
    await userEvent.click(await screen.findByRole("button",{name:"取消任务"}));
    await waitFor(()=>expect(cancel).toHaveBeenCalledOnce());
    expect(cancel.mock.calls[0]?.[0]).toMatchObject({task_session_id:ID,expected_revision:current.revision});
  });

  it("restores every persisted conversation page", async () => {
    const events = Array.from({ length: 101 }, (_, sequence) => ({
      event_id: `task_session_event_${sequence.toString(36).padStart(26, "0")}`,
      payload: { message: `消息 ${sequence}`, type: "user.message" as const },
      schema_version: 1 as const,
      sequence,
      task_session_id: ID,
      timestamp: "2026-09-02T00:00:00.000Z",
    }));
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async (request) => ({
      ...detail(),
      conversation: request.conversation_after_sequence === undefined
        ? events.slice(0, 100)
        : events.slice(100),
      ...(request.conversation_after_sequence === undefined
        ? { conversation_next_cursor: 99 }
        : {}),
    }));
    const api = {
      agent: availableAgentApi(),
      history: {},

      taskResources:taskResourceApi(),
      taskSession: {
        get,
        subscribe: vi.fn(() => () => undefined),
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
        <TaskSessionRoute api={api} taskSessionId={ID} utilityReady />
      </LocaleProvider>,
    );
    expect(await screen.findByText("消息 100")).toBeDefined();
    expect(get).toHaveBeenCalledWith(expect.objectContaining({
      conversation_after_sequence: 99,
    }));
  });
});

function availableAgentApi(): OnePixApi["agent"] {
  const profileId = `provider_profile_${"a".repeat(26)}`;
  return {
    current: vi.fn(async () => ({
      availability: {
        available: true,
        capability_catalog: [{
          alias: "Studio",
          capabilities: ["text"],
          planning_capability: "supported",
          supports_structured_json: true,
          model_display_name: "Planning model",
          model_id: "planning-model",
          profile_id: profileId,
          provider_display_name: "Studio",
          provider_id: "studio",
        }],
        capability_defaults: {},
        planning_default: {
          model_id: "planning-model",
          profile_id: profileId,
          provider_id: "studio",
        },
      },
      schema_version: 1,
    })),
    importDocument: vi.fn(),
    removeDocument: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
  } as unknown as OnePixApi["agent"];
}



function subscriptionDetail(
  value: TaskSessionDetailViewV1,
  sequence: number,
): TaskSessionSubscriptionEventV1 {
  return {
    detail: value,
    schema_version: 1,
    sequence,
    task_session_id: ID,
    timestamp: "2026-09-02T00:00:05.000Z",
  };
}

function appendUserMessage(
  current: TaskSessionDetailViewV1,
  sequence: number,
  message: string,
  revision: number,
): TaskSessionDetailViewV1 {
  return {
    ...current,
    conversation: [
      ...current.conversation,
      {
        event_id: `task_session_event_${sequence.toString(36).padStart(26, "0")}`,
        payload: { message, type: "user.message" },
        schema_version: 1,
        sequence,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:06.000Z",
      },
    ],
    revision,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function renderTaskRoute(api: OnePixApi, onLocateOutput?: NonNullable<React.ComponentProps<typeof TaskSessionRoute>["onLocateOutput"]>): void {
  render(
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <TaskSessionRoute api={api} taskSessionId={ID} utilityReady onLocateOutput={onLocateOutput} />
    </LocaleProvider>,
  );
}

it("keeps multiple durable replies and stage cards in journal order",async()=>{
 const current=detail();
 current.conversation.push({...current.conversation[2]!,event_id:`task_session_event_${"e".repeat(26)}`,sequence:3,payload:{type:"creation.stage",label:"素材完成",status:"completed",review:false},creation:{event_id:"stage_1",document_revision:1,stage:"assets"}}, {...current.conversation[2]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:4,payload:{type:"assistant.reply",decision:"continue",message:"第二段回复",rolling_summary:"",rolling_summary_revision:1}});
 renderRoute(vi.fn(),current);
 await screen.findByText("第二段回复");
 expect(screen.getByText("你希望画风偏卡通还是写实？")).toBeDefined();
 expect(screen.getByText("素材完成")).toBeDefined();
 const text=screen.getByRole("log").textContent!;
 expect(text.indexOf("你希望画风")).toBeLessThan(text.indexOf("素材完成"));
 expect(text.indexOf("素材完成")).toBeLessThan(text.indexOf("第二段回复"));
});

it("shows compact tool summaries inline while keeping unknown results distinct and leaving replies in place",async()=>{
 const current=detail();
 current.conversation.push({...current.conversation[2]!,event_id:`task_session_event_${"e".repeat(26)}`,sequence:3,payload:{type:"creation.stage",label:"Action result unknown",status:"unknown",review:false,summary:{operation:"command",tool:"assets.adopt",facts:[{kind:"error",value:"recovery_required"},{kind:"elapsed_ms",value:1200}]}},creation:{event_id:"action_result",document_revision:1,stage:"assets"}});
 renderRoute(vi.fn(),current);
 const summary=await screen.findByLabelText("操作摘要");
 expect(summary.textContent).toContain("assets.adopt");expect(summary.textContent).toContain("需核对原操作");expect(summary.textContent).toContain("1.2 秒");
 expect(screen.getByText("等待核对原操作回执").closest("section")?.getAttribute("data-stage-status")).toBe("unknown");
 expect(screen.getByText("你希望画风偏卡通还是写实？")).toBeDefined();
 expect(within(summary).queryByRole("button")).toBeNull();
});

it("offers read-only recovery after a saved send cannot refresh its paged state", async () => {
 const { api, send } = renderRoute();
 await screen.findByText("你希望画风偏卡通还是写实？");
 const latest = detail(2);
 send.mockResolvedValueOnce({ ...latest, conversation_next_cursor: 2 });
 vi.mocked(api.taskSession.get).mockRejectedValueOnce(new Error("read disconnected")).mockResolvedValue(latest);
 await pasteDraft(screen.getByRole("textbox", { name: "对话消息" }), "卡通风格");
 await userEvent.click(screen.getByRole("button", { name: "开始" }));
 const retry = await screen.findByRole("button", { name: "重新读取状态" });
 expect(screen.getByRole("alert").textContent).toContain("已保存的操作不会重复执行");
 await userEvent.click(retry);
 await waitFor(() => expect(screen.queryByRole("button", { name: "重新读取状态" })).toBeNull());
 expect(send).toHaveBeenCalledTimes(1);
});

it.each(["ready","failed","unknown"] as const)("uses the completed saved conversation pages for a %s planning handoff",async outcome=>{
 const initial=detail();initial.agent_composition={schema_version:3,source_selections:{knowledge:[],skills:[]}};
 initial.creation={schema_version:2,task_session_id:ID,creation_id:"work_paged",aggregate_revision:1,document_revision:0,current_stage:"brief",current_mode:"plan_review",phase:"working",recoverable_status:{code:"awaiting_plan_approval",label:"Plan approval required"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}};
 const h=renderRoute(vi.fn(),initial);const input=await screen.findByRole("textbox",{name:"对话消息"});await waitFor(()=>expect(input.hasAttribute("aria-disabled")).toBe(false));
 const user=initial.conversation[0]!,reply=initial.conversation[2]!;
 const latest={...initial,revision:2,creation:{...initial.creation,aggregate_revision:2},conversation:[...initial.conversation,...Array.from({length:57},(_,index)=>({...user,event_id:`task_session_event_${(index+3).toString(36).padStart(26,"0")}`,sequence:index+3,payload:{type:"creation.stage" as const,label:"Research progress",status:"completed" as const,review:false}})),{...user,event_id:`task_session_event_${"g".repeat(26)}`,sequence:60,payload:{type:"user.message" as const,message:"继续制作"}},{...reply,event_id:`task_session_event_${"h".repeat(26)}`,sequence:61,payload:{type:"assistant.reply" as const,decision:"plan" as const,message:"已完成新的创作要求",rolling_summary:"Ready",rolling_summary_revision:2}}]};
 if(outcome!=="ready")latest.conversation.push({...user,event_id:`task_session_event_${"i".repeat(26)}`,sequence:62,payload:{type:"creation.stage",label:"Later operation",status:outcome,review:false}});
 const first={...latest,conversation:latest.conversation.slice(0,50),conversation_next_cursor:49};
 h.send.mockResolvedValueOnce(first);h.generate.mockResolvedValueOnce(latest);
 vi.mocked(h.api.taskSession.get).mockImplementation(async request=>request.conversation_after_sequence===undefined?first:{...latest,conversation:latest.conversation.slice(50)});
 await pasteDraft(input,"继续制作");await userEvent.click(screen.getByRole("button",{name:"开始"}));
 await screen.findByText("已完成新的创作要求");
 if(outcome==="ready"){await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());expect(h.generate).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,expected_revision:2}));}
 else{await waitFor(()=>expect(screen.queryByRole("button",{name:"取消任务"})).toBeNull());expect(h.generate).not.toHaveBeenCalled();}
 expect(h.send).toHaveBeenCalledOnce();
});

it("accepts ordinary clarification beside a historical failure without inserting a canned Agent reply",async()=>{
 const current=detail();current.agent_composition={schema_version:3,source_selections:{knowledge:[],skills:[]}};current.agent_attempt_ids=[`agt_${"c".repeat(32)}`];
 current.planning_failure={schema_version:1,agent_session_id:current.agent_attempt_ids[0]!,original_request:{schema_version:1,task_session_id:ID,expected_revision:0,idempotency_key:`task_session_operation_${"d".repeat(26)}`},error:{code:"internal_error",retryable:true,diagnostic:{schema_version:1,stage:"context_assembly",reason:"unexpected_internal_failure"}}};
 current.conversation.push({...current.conversation[0]!,event_id:`task_session_event_${"f".repeat(26)}`,sequence:3,payload:{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:true}});
 const h=renderRoute(vi.fn(),current);
 expect(within(await screen.findByRole("log")).queryByText(/上次规划未完成/)).toBeNull();
 expect(screen.queryByRole("button",{name:"重新规划"})).toBeNull();expect(h.generate).not.toHaveBeenCalled();
 const input=screen.getByRole("textbox",{name:"对话消息"});await waitFor(()=>expect(input.hasAttribute("aria-disabled")).toBe(false));
 await pasteDraft(input,"继续，保持原来的角色和镜头");await userEvent.click(screen.getByRole("button",{name:"开始"}));
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());
 expect(h.send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:ID,message:"继续，保持原来的角色和镜头"}));
 expect(h.generate).not.toHaveBeenCalled();expect(h.creationNewIntent).not.toHaveBeenCalled();
});


it("recovers an orphaned original planning operation with its saved request instead of creating a new claim",async()=>{
 const current=detail(4);current.phase="planning";current.planning_status="recovery_required";
 current.planning_request={schema_version:1,task_session_id:ID,expected_revision:2,idempotency_key:`task_session_operation_${"p".repeat(26)}`};
 const h=renderRoute(vi.fn(),current);h.generate.mockRejectedValueOnce({code:"internal_error",retryable:true});
 const input=await screen.findByRole("textbox",{name:"对话消息"});expect(input.hasAttribute("aria-disabled")).toBe(false);expect(screen.queryByRole("button",{name:"取消任务"})).toBeNull();
 expect(screen.queryByRole("button",{name:"恢复原规划"})).toBeNull();expect(screen.queryByRole("button",{name:"重试原操作"})).toBeNull();
 await pasteDraft(input,"继续");await userEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce());expect(h.generate).toHaveBeenLastCalledWith(current.planning_request);
 await waitFor(()=>expect(input.textContent).toBe("继续"));await userEvent.click(screen.getByRole("button",{name:"开始"}));await waitFor(()=>expect(h.generate).toHaveBeenCalledTimes(2));expect(h.generate.mock.calls[1]![0]).toEqual(current.planning_request);
 await waitFor(()=>expect(h.send).toHaveBeenCalledOnce());expect(h.send).toHaveBeenCalledWith(expect.objectContaining({message:"继续",recovery_control:{original_operation_id:current.planning_request.idempotency_key,after_sequence:current.conversation.at(-1)!.sequence,sent_at:expect.any(String)}}));expect(h.creationNewIntent).not.toHaveBeenCalled();
});

it("keeps a genuinely owned planning operation cancellable without offering recovery",async()=>{
 const current=detail(4);current.phase="planning";current.planning_status="running";current.planning_request={schema_version:1,task_session_id:ID,expected_revision:2,idempotency_key:`task_session_operation_${"p".repeat(26)}`};
 const h=renderRoute(vi.fn(),current);await screen.findByRole("button",{name:"取消任务"});expect(screen.queryByRole("button",{name:"恢复原规划"})).toBeNull();expect(h.generate).not.toHaveBeenCalled();
});

it("shows one localized search card with its original attempts when a late receipt resolves the operation",async()=>{
 const current=detail(),base=current.conversation[2]!;
 for(const [index,status] of (["running","unknown","failed"] as const).entries()){
  const sequence=3+index;
  current.conversation.push({...base,sequence,event_id:`task_session_event_${String(sequence).repeat(26)}`,creation:{event_id:`original_${sequence}`,document_revision:1,stage:"research",action_event_id:"search_start"},
   payload:{type:"creation.stage",review:false,status,label:"Action "+status,summary:{operation:"command",tool:"web.search",facts:[],...(status==="failed"?{disposition:"search_result_unavailable"}:status==="unknown"?{disposition:"check_original"}:{})}}});
 }
 renderRoute(vi.fn(),current);
 const title=await screen.findByText("未能取回本次搜索结果");
 expect(title.closest("[data-disclosure-row]")?.querySelector("[data-state=error]")).toBeTruthy();
 const card=title.closest("section")!;
 expect(card.dataset.stageStatus).toBe("failed");
 expect(document.querySelectorAll(".creation-process-card")).toHaveLength(1);
 const history = within(card).getByRole("button",{name:"操作记录（3）"});
 expect(history.getAttribute("aria-expanded")).toBe("false");
 await userEvent.click(history);
 expect(history.getAttribute("aria-expanded")).toBe("true");
 expect(card.querySelectorAll(".creation-operation-attempts li")).toHaveLength(3);
 expect(card.textContent).not.toContain("Action failed");
});

it("keeps image and link syntax inert inside the embedded conversation", async () => {
 const current=detail();
 const original=current.conversation[2]!;
 if(original.payload.type!=="assistant.reply")throw Error("Missing fixture reply");
 current.conversation[2]={...original,payload:{...original.payload,message:"![外部图片](https://example.com/ref.png) [外部链接](https://example.com) <img src='https://example.com/tracker'>"}};
 renderRoute(vi.fn(), current);
 await waitFor(()=>expect(document.querySelector(".task-session-assistant-reply")?.textContent).toContain("外部图片"));
 const reply = document.querySelector(".task-session-assistant-reply")!;
 expect(reply.textContent).toContain("外部链接");
 expect(reply.querySelector("a,img,script,iframe")).toBeNull();
});

it("shows the confirmed quota failure and how to resume from saved progress",async()=>{
 const current=detail(),base=current.conversation[2]!;
 current.conversation.push({...base,sequence:3,event_id:`task_session_event_${"3".repeat(26)}`,creation:{event_id:"episode_refused",document_revision:1,stage:"assets",action_event_id:"episode_start"},
  payload:{type:"creation.stage",review:false,status:"failed",label:"Action failed",summary:{operation:"command",tool:"pipeline.execute",facts:[],disposition:"provider_quota_exceeded"}}});
 renderRoute(vi.fn(),current);
 const card=(await screen.findByText(/供应商额度.*不足/)).closest("section")!;
 expect(card.textContent).toMatch(/已保存.*额度恢复后.*继续/);
 expect(card.textContent).toMatch(/更换供应商.*授权/);
});
