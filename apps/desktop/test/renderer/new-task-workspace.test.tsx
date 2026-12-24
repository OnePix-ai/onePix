// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application/canonical-creation-value";
import { schemaPlanningSelectionFixture } from "../../../../tests/support/configuration-cleanup-planning-fixtures.js";

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { agentCurrentSessionValueSchema, agentDocumentViewSchema, agentSessionViewSchema } from "@onepix/contracts";
import type {
  AgentCurrentSessionValueV1,
  AgentPlanRequestIpcV1,
  AgentDocumentViewV1,
  AgentSessionViewV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
  TaskSessionDetailViewV1,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  resourceRefSchema,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { useProjectFileActions } from "../../src/renderer/src/features/projects/useProjectFileActions.js";
import {
  NewTaskWorkspace,
  scopedOnePixApi,
} from "../../src/renderer/src/features/tasks/NewTaskWorkspace.js";
import type { TaskFileReferenceTarget } from
  "../../src/renderer/src/features/tasks/task-file-reference.js";
import {
  initialWorkspaceState,
  reduceWorkspaceState,
} from "../../src/renderer/src/features/workspace/workspace-state.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const PROJECT_A = `project_${"a".repeat(26)}`;
const PROJECT_B = `project_${"b".repeat(26)}`;
const AGENT_CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
  planning_capability: "supported",
  supports_structured_json: true,
  model_display_name: "Planning model",
  model_id: "planning-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_display_name: "Planning provider",
  provider_id: "planning-provider",
}] as const;
const AGENT_PLANNING_DEFAULT = {
  model_id: "planning-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "planning-provider",
} as const;

// Pure typed UI protocol fixture: no native owner, persisted receipt or generation permission.
const PLANNING_OWNER = { owner_id: "controlled_schema_owner", owner_token: "a".repeat(64) };
const AWAITING_NEW_TASK = agentSessionViewSchema.parse({
  agent_session_id: `agt_${"a".repeat(32)}`, owner_token: `agt_owner_${"a".repeat(64)}`,
  created_at: "2026-08-27T12:00:00.000Z", updated_at: "2026-08-27T12:01:00.000Z",
  schema_version: 1, revision: 1, status: "awaiting_approval",
  plan: {
    approval_points: [{ checkpoint_id: "approve-output", description: "Review output", stage: "produce_assets" }],
    budget: { max_approval_points: 1, max_cost_microunits: 50000, max_time_ms: 60000, max_tool_calls: 8 },
    bundle_digest: "d".repeat(64), context_digest: "f".repeat(64),
    capability_selections: [{ ...AGENT_PLANNING_DEFAULT, purpose: "text" }],
    capability_requirements: ["content.generate"], citations: [],
    estimates: { approval_points: 1, cost_microunits: 25000, time_ms: 20000, tool_calls: 2 },
    output_kinds: ["video"], pipeline: { id: "standard", version: "1.0.0" },
    plan_id: `pln_${"a".repeat(32)}`, skill: { id: "script-to-video", version: "1.0.0" },
    steps: [{ description: "Generate script", id: "generate-script", stage: "generate_content", tools: [{ id: "content.generate", version: "1.0.0" }] }],
    warnings: [],
  },
});

function failedAgentSession(goal: string, seed: string): AgentSessionViewV1 {
  return agentSessionViewSchema.parse({
    agent_session_id: `agt_${seed.repeat(32)}`,
    created_at: "2026-08-27T12:00:00.000Z",
    error: { code: "internal_error", retryable: true },
    goal,
    owner_token: `agt_owner_${seed.repeat(64)}`,
    revision: 2,
    schema_version: 1,
    status: "failed",
    updated_at: "2026-08-27T12:01:00.000Z",
  });
}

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
  const imports: NonNullable<AgentCurrentSessionValueV1["planning_recovery"]>["imports"] = [];
  const plans: NonNullable<AgentCurrentSessionValueV1["planning_recovery"]>["plans"] = [];
  const states: NonNullable<AgentCurrentSessionValueV1["planning_states"]> = [];
  let latestPlanOperation: string | undefined;
  let currentSession: AgentSessionViewV1 | undefined;
  const currentValue = (overrides: Pick<AgentCurrentSessionValueV1, "availability" | "session">): AgentCurrentSessionValueV1 =>
    agentCurrentSessionValueSchema.parse({
      ...overrides,
      session: latestPlanOperation === undefined ? overrides.session : currentSession ?? overrides.session,
      planning_recovery: { owner: PLANNING_OWNER, imports, plans }, planning_states: states,
    });
  const committedDocument = (original: AgentDocumentViewV1): AgentDocumentViewV1 => {
    if (original.attachment !== undefined) throw Error("controlled_ui_original_attachment_required");
    const operationId = `controlled_ui_import_${imports.length + 1}`;
    const receiptDigest = createHash("sha256").update(canonicalCreationValue({ owner: PLANNING_OWNER, original, operationId })).digest("hex");
    const document = agentDocumentViewSchema.parse({ ...original, attachment: {
      owner: PLANNING_OWNER, operation_id: operationId, receipt_digest: receiptDigest,
    } });
    imports.push({ operation_id: operationId, status: "committed", kind: "project_file", receipt_digest: receiptDigest, document });
    return document;
  };
  const taskStart = vi.fn<OnePixApi["task"]["start"]>(async (taskId) => ({ task_id: taskId }));
  const batchStart = vi.fn<OnePixApi["batch"]["start"]>(async () => ({ batch_id: "batch_workspace" }));
  const agentPlan = vi.fn<OnePixApi["agent"]["plan"]>(async () => {
    throw new Error("not needed for adapter assertion");
  });
  const controlledPlan: OnePixApi["agent"]["plan"] = async request => {
    // The direct adapter-only negative still reaches its original deliberate refusal.
    if (!request.planning) return agentPlan(request);
    const planning = request.planning;
    if (planning.owner === undefined || canonicalCreationValue(planning.owner) !== canonicalCreationValue(PLANNING_OWNER)) throw Error("controlled_ui_planning_owner_required");
    const base = schemaPlanningSelectionFixture({ schema_version: 1, kind: "agent_plan",
      plan_operation_id: planning.plan_operation_id, request: request.request, workspace: request.workspace,
      ...(request.task_session_id ? { task_session_id: request.task_session_id } : {}),
    });
    const { selection_digest: _digest, ...unsigned } = { ...base, owner_id: planning.owner.owner_id, receipts: planning.receipts };
    const selection = { ...unsigned, selection_digest: createHash("sha256").update(canonicalCreationValue(unsigned)).digest("hex") };
    plans.push({ plan_operation_id: planning.plan_operation_id, status: "admitted", selection });
    states.push({ owner_id: planning.owner.owner_id, plan_operation_id: planning.plan_operation_id, status: "unknown" });
    latestPlanOperation = planning.plan_operation_id;
    const session = await agentPlan(request); // Rejection keeps the exact original operation UNKNOWN.
    const index = states.findIndex(item => item.plan_operation_id === planning.plan_operation_id);
    states[index] = { owner_id: planning.owner.owner_id, plan_operation_id: planning.plan_operation_id, status: "available", session };
    if (latestPlanOperation === planning.plan_operation_id) currentSession = session;
    return session;
  };
  const api = {
    agent: {
      approveAndStart: vi.fn(),
      cancel: vi.fn(),
      current: vi.fn<OnePixApi["agent"]["current"]>(async () => currentValue({
        availability: { available: false, reason: "provider_unavailable" },
        session: null,
      })),
      importDocument: vi.fn(),
      plan: controlledPlan,
      reject: vi.fn(),
      removeDocument: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    },
    batch: {
      cancel: vi.fn(),
      start: batchStart,
      subscribe: vi.fn(() => () => undefined),
    },
    library: {
      list: vi.fn(async () => ({ items: [], schema_version: 1, total: 0 })),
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
  return { agentPlan, api, batchStart, taskStart, currentValue, committedDocument };
}

function renderWorkspace(
  selection: Omit<React.ComponentProps<typeof NewTaskWorkspace>["selection"], "draftRevision"> & {
    readonly draftRevision?: number;
  },
  overrides: Partial<React.ComponentProps<typeof NewTaskWorkspace>> = {},
) {
  const harness = apiHarness();
  const workspaceSelection = { draftRevision: 0, ...selection };
  const props: React.ComponentProps<typeof NewTaskWorkspace> = {
    api: harness.api,
    onActiveChange: vi.fn(),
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

async function switchToManualParameters(): Promise<HTMLButtonElement> {
  const manual = await screen.findByRole("switch", { name: "手动参数" });
  await waitFor(() => expect((manual as HTMLButtonElement).disabled).toBe(false));
  if (manual.getAttribute("aria-checked") !== "true") {
    await userEvent.setup().click(manual);
  }
  return manual as HTMLButtonElement;
}

afterEach(() => cleanup());

describe("manifest workspace", () => {
  const selection = { display_title: "首集", locked: false, project_id: PROJECT_A };
  const file = {
    displayName: "A.mp4", mediaType: "video/mp4",
    resource: resourceRefSchema.parse({
      schema_version: 1, task_id: "task_" + "a".repeat(26), id: "res_" + "a".repeat(26), digest: "a".repeat(64),
    }),
  };
  const json = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "制作清单 JSON" });
  async function openManifest() {
    const harness = apiHarness();
    const submit = vi.fn<NonNullable<OnePixApi["task"]["productionManifest"]>>();
    const task_id = "task_" + "b".repeat(26);
    const prepare = vi.fn(async () => ({ task_id }));
    Object.assign(harness.api.task, { productionManifest: submit, prepare });
    let target: TaskFileReferenceTarget | undefined;
    const ui = renderWorkspace(selection, {
      api: harness.api, projects: PROJECTS.map(project => ({ ...project, availability: "available" })),
      initialCreationSurface: "direct",
      onFileReferenceTargetChange: value => { target = value; },
    });
    fireEvent.click(await screen.findByRole("button", { name: "清单" }));
    await waitFor(() => expect(target?.kind === "direct" && target.importPurpose?.("video/mp4")).toBe("compose"));
    if (target?.kind !== "direct") throw Error("Missing direct receiver");
    prepare.mockClear();
    return { ...ui, target, currentTarget: () => target, submit, prepare, task_id };
  }

  it("checks a fresh manifest after five minutes and waits for confirmation without replacing locked sources", async () => {
    const { target, submit, prepare, task_id, props } = await openManifest();
    await act(async () => target.receive(file));
    const fresh = "task_" + "c".repeat(26);
    prepare.mockResolvedValueOnce({ task_id }).mockResolvedValueOnce({ task_id: fresh });
    submit.mockResolvedValueOnce({ status: "ready", ready: true, task_id, render_frames: 24 })
      .mockResolvedValueOnce({ status: "ready", ready: true, task_id: fresh, render_frames: 48 })
      .mockRejectedValueOnce(Error("start receipt lost"));
    const time = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(time);
    try {
      const start = screen.getByRole("button", { name: "开始制作" });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "预检清单" })));
      expect(screen.getByText("预计输出 24 帧")).toBeDefined();
      clock.mockReturnValue(time + 5 * 60_000);
      await act(async () => fireEvent.click(start));
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "preflight", task_id: fresh }));
      expect(screen.getByText("预计输出 48 帧")).toBeDefined();
      expect(screen.getByText(/上次预检已过期/)).toBeDefined();
      expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
      expect(screen.getByRole("combobox", { name: "项目" })).toHaveProperty("disabled", false);
      await act(async () => fireEvent.click(start));
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
        action: "start", task_id: fresh, input: JSON.parse(json().value),
      }));
      expect(JSON.parse(json().value).clips[0].video).toEqual(file.resource);
      expect(props.onWorkspaceLocked).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(time + 10 * 60_000);
      await act(async () => fireEvent.click(start));
      expect(start).toHaveProperty("disabled", true);
      expect(submit).toHaveBeenCalledTimes(3);
    } finally { clock.mockRestore(); }
  });

  it("uses the renewed episode digest and ID together only after the user confirms", async () => {
    const { currentTarget, prepare, submit, task_id } = await openManifest();
    fireEvent.change(screen.getByRole("combobox", { name: "制作方式" }), { target: { value: "short-drama" } });
    const target = currentTarget();
    if (target?.kind !== "direct") throw Error("Missing direct receiver");
    await act(async () => target.receive(file));
    const fresh = "task_" + "c".repeat(26);
    const digest = "d".repeat(64);
    prepare.mockResolvedValueOnce({ task_id }).mockResolvedValueOnce({ task_id: fresh });
    submit.mockResolvedValueOnce({ status: "ready", ready: true, task_id, preflight_digest: "b".repeat(64) })
      .mockResolvedValueOnce({ status: "ready", ready: true, task_id: fresh, preflight_digest: digest })
      .mockResolvedValueOnce({ status: "pending", task_id: fresh });
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const start = screen.getByRole("button", { name: "开始制作" });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "预检清单" })));
      clock.mockReturnValue(400_000);
      await act(async () => fireEvent.click(start));
      expect(submit.mock.calls.map(([request]) => request.action)).toEqual(["preflight", "preflight"]);
      await act(async () => fireEvent.click(start));
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "start", task_id: fresh,
        input: expect.objectContaining({ preflight_digest: digest }),
      }));
    } finally { clock.mockRestore(); }
  });

  it("does not start after a one-click preflight itself exceeds the prepared lifetime", async () => {
    const { target, submit, prepare, task_id, props } = await openManifest();
    await act(async () => target.receive(file));
    const fresh = "task_" + "c".repeat(26);
    prepare.mockResolvedValueOnce({ task_id }).mockResolvedValueOnce({ task_id: fresh });
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      submit.mockImplementationOnce(async () => {
        clock.mockReturnValue(400_000);
        return { status: "ready", ready: true, task_id };
      }).mockResolvedValueOnce({ status: "ready", ready: true, task_id: fresh });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "开始制作" })));
      expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "preflight", task_id: fresh }));
      expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });

  it("prepares a new import for each selected file even when the previous receipt is discarded", async () => {
    const { target, prepare } = await openManifest();
    const first = "task_" + "c".repeat(26);
    prepare.mockResolvedValueOnce({ task_id: first }).mockResolvedValueOnce({ task_id: file.resource.task_id });
    const pending = deferred<Awaited<ReturnType<OnePixApi["project"]["referenceFile"]>>>();
    const referenceFile = vi.fn<OnePixApi["project"]["referenceFile"]>().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ display_name: file.displayName, resource: file.resource });
    const api = { referenceFile, previewFile: vi.fn(), referenceFileForAgent: vi.fn() };
    const scope = { kind: "project" as const, project_id: PROJECT_A };
    const actions = renderHook((name: string) => useProjectFileActions({
      api, referenceTarget: target, available: true, revision: "1", scope,
      node: { node_id: name, schema_version: 1, relative_path: name, label: name, media_type: "video/mp4",
        expandable: false, kind: "file", size: 32 },
    }), { initialProps: "old.mp4" });
    await act(async () => actions.result.current.reference());
    actions.rerender(file.displayName);
    await act(async () => actions.result.current.reference());
    await act(async () => pending.resolve({ display_name: "old.mp4", resource: { ...file.resource, task_id: first } }));
    expect(referenceFile).toHaveBeenNthCalledWith(1, scope, "old.mp4", first, "compose");
    expect(referenceFile).toHaveBeenNthCalledWith(2, scope, file.displayName, file.resource.task_id, "compose");
    expect(JSON.parse(json().value).clips.map((v: { video: ResourceRef }) => v.video)).toEqual([file.resource]);
  });

  it("drops late file references after changing the production mode or editing its draft", async () => {
    const { target, currentTarget } = await openManifest();
    fireEvent.change(screen.getByRole("combobox", { name: "制作方式" }), { target: { value: "short-drama" } });
    await act(async () => target.receive(file));
    expect(JSON.parse(json().value).episodes[0].shots).toEqual([]);
    const forOriginal = currentTarget();
    if (forOriginal?.kind !== "direct") throw Error("Missing direct receiver");
    const revised = json().value.replace('"series"', '"new"');
    fireEvent.change(json(), { target: { value: revised } });
    await act(async () => forOriginal.receive(file));
    expect(json().value).toBe(revised);
    expect(screen.queryByText(file.displayName)).toBeNull();
  });

  it("restores a manifest after switching to script or Agent, without carrying its review into another draft", async () => {
    const { target, submit, task_id, rerenderSelection } = await openManifest();
    await act(async () => target.receive(file));
    const edited = json().value.replace('"duration_frames": 24', '"duration_frames": 42');
    fireEvent.change(json(), { target: { value: edited } });
    submit.mockResolvedValueOnce({ status: "ready", ready: true, task_id, render_frames: 42 });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "预检清单" })));
    expect(screen.getByText("预计输出 42 帧")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "文案" }));
    fireEvent.click(screen.getByRole("button", { name: "清单" }));
    expect(json().value).toBe(edited);
    expect(screen.getAllByText(file.displayName)).toHaveLength(1);
    expect(screen.queryByText("预计输出 42 帧")).toBeNull();
    const mode = screen.getByRole("switch", { name: "手动参数" });
    await act(async () => fireEvent.click(mode));
    expect(screen.queryByRole("textbox", { name: "制作清单 JSON" })).toBeNull();
    await act(async () => fireEvent.click(mode));
    expect(json().value).toBe(edited);
    expect(screen.getAllByText(file.displayName)).toHaveLength(1);
    submit.mockResolvedValueOnce({ status: "failed", ready: false, task_id });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "开始制作" })));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "preflight" }));
    rerenderSelection({ ...selection, draftRevision: 1 });
    fireEvent.click(screen.getByRole("button", { name: "清单" }));
    expect(JSON.parse(json().value).clips).toEqual([]);
    expect(screen.queryByText(file.displayName)).toBeNull();
  });

  it("isolates project and global drafts and ignores a late file from the old target", async () => {
    const { target, rerenderSelection } = await openManifest();
    await act(async () => target.receive(file));
    expect(JSON.parse(json().value).clips).toHaveLength(1);
    const edited = json().value.replace('"duration_frames": 24', '"duration_frames": 42');
    fireEvent.change(json(), { target: { value: edited } });
    rerenderSelection({ ...selection, project_id: PROJECT_B });
    expect(screen.queryByText(file.displayName)).toBeNull();
    expect(JSON.parse(json().value).clips).toEqual([]);
    await act(async () => target.receive({ ...file, displayName: "late.mp4" }));
    expect(screen.queryByText("late.mp4")).toBeNull();
    fireEvent.change(json(), { target: { value: "B draft" } });
    rerenderSelection({ display_title: "首集", locked: false });
    expect(JSON.parse(json().value).clips).toEqual([]);
    expect(screen.queryByText(file.displayName)).toBeNull();
    rerenderSelection(selection);
    expect(json().value).toBe(edited);
    expect(screen.getAllByText(file.displayName)).toHaveLength(1);
    rerenderSelection({ ...selection, project_id: PROJECT_B });
    expect(json().value).toBe("B draft");
  });

  it("temporarily disables selection while querying without locking a draft", async () => {
    const { submit, props } = await openManifest();
    const pending = deferred<{ status: "ready" }>();
    submit.mockReturnValueOnce(pending.promise);
    fireEvent.change(screen.getByRole("combobox", { name: "制作方式" }), { target: { value: "episode-status" } });
    fireEvent.click(screen.getByRole("button", { name: "查询进度" }));
    await waitFor(() => expect(props.onActiveChange).toHaveBeenLastCalledWith(true));
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: "项目" })).toHaveProperty("disabled", true);
    await act(async () => pending.resolve({ status: "ready" }));
    expect(screen.getByRole("combobox", { name: "项目" })).toHaveProperty("disabled", false);
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
    expect(props.onActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("locks only when a validated production is actually submitted", async () => {
    const { submit, target, props, task_id } = await openManifest();
    await act(async () => target.receive(file));
    const pending = deferred<{ status: "ready"; ready: true; task_id: string }>();
    submit.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "预检清单" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ status: "ready", ready: true, task_id }));
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
    submit.mockResolvedValueOnce({ status: "pending" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "开始制作" })); });
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "start", task_id }));
    expect(props.onWorkspaceLocked).toHaveBeenCalledTimes(1);
  });

  it("rechecks a renamed workspace and discards its old preflight before sending", async () => {
    const { submit, target, props, task_id, rerenderSelection } = await openManifest();
    await act(async () => target.receive(file));
    submit.mockResolvedValueOnce({ status: "ready", ready: true, task_id, render_frames: 24 });
    fireEvent.click(screen.getByRole("button", { name: "预检清单" }));
    await screen.findByText("预计输出 24 帧");
    rerenderSelection({ ...selection, display_title: "首集新版" });
    expect(screen.queryByText("预计输出 24 帧")).toBeNull();
    submit.mockResolvedValueOnce({ status: "failed", ready: false, task_id });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "开始制作" })); });
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
      action: "preflight", workspace: expect.objectContaining({ display_title: "首集新版" }),
    }));
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
  });

  it("does not lock a replacement draft when an authorized start resumes after navigation", async () => {
    const { submit, target, props, task_id, rerenderSelection } = await openManifest();
    await act(async () => target.receive(file));
    const pending = deferred<{ status: "ready"; ready: true; task_id: string }>();
    submit.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ status: "pending" });
    fireEvent.click(screen.getByRole("button", { name: "开始制作" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    rerenderSelection({ ...selection, draftRevision: 2 });
    await act(async () => pending.resolve({ status: "ready", ready: true, task_id }));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "start", task_id }));
    expect(props.onWorkspaceLocked).not.toHaveBeenCalled();
  });
});

describe("NewTaskWorkspace", () => {
  it("publishes the visible durable composer receiver and displays the captured file there",async()=>{
    const harness=apiHarness();
    Object.assign(harness.api,{project:{captureFileForCreation:vi.fn()}});
    let target:TaskFileReferenceTarget|undefined;
    renderWorkspace({display_title:"新任务",locked:false},{api:harness.api,onTaskSessionCreated:vi.fn(),onFileReferenceTargetChange:next=>{target=next;}});
    await waitFor(()=>expect(target?.kind).toBe("creation"));
    if(target?.kind!=="creation")throw Error("Missing visible receiver");
    const receiver=target;
    await act(async()=>receiver.receive({schema_version:1,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text",scope:{kind:"global"}}));
    const composer=screen.getByRole("group",{name:"Agent 创作区"});
    const attachments=within(composer).getByRole("group",{name:"已添加的内容"});
    expect(within(attachments).getByText("剧本.md")).toBeTruthy();
    expect(within(attachments).getByRole("button",{name:"移除引用 剧本.md"})).toBeTruthy();
  });
  it("does not offer the legacy Agent reference receiver when the durable conversation owns the composer", async () => {
    const onFileReferenceTargetChange=vi.fn();
    renderWorkspace({display_title:"新任务",locked:false},{onTaskSessionCreated:vi.fn(),onFileReferenceTargetChange});
    await screen.findByRole("textbox",{name:"描述你想创作的内容"});
    await waitFor(()=>expect(onFileReferenceTargetChange).toHaveBeenCalled());
    expect(onFileReferenceTargetChange.mock.calls.at(-1)?.[0]).toBeUndefined();
  });
  it("reopens a persisted manual task in the full form with its current draft", async () => {
    const preset: TaskCreationPresetV1 = {
      configuration: {
        kind: "motion",
        parameters: { duration: 5 },
        selection: {
          model_id: "motion-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "motion-provider",
        },
      },
      draft: { kind: "motion", prompt: "旧运行草稿" },
      kind: "motion",
      schema_version: 1,
      source_task_id: "task_manual_previous",
      source_display_title: "手动兔子短片",
      warnings: ["images_omitted"],
    };
    const existing = {
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "手动兔子短片",
      kind: "manual",
      manual_draft: { kind: "motion", prompt: "持久化草稿" },
      output_policy: "global",
      phase: "idle",
      revision: 4,
      runs: [],
      schema_version: 1,
      task_session_id: `task_session_${"m".repeat(26)}`,
      updated_at: "2026-09-02T00:03:00.000Z",
    } as TaskSessionDetailViewV1;
    renderWorkspace({
      display_title: existing.display_title,
      locked: false,
    }, {
      creationPreset: preset,
      existingManualSession: existing,
      onTaskSessionCreated: vi.fn(),
    });

    expect((await screen.findByRole("button", { name: "图生视频" }))
      .getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("textbox", { name: "动作提示词" }) as HTMLTextAreaElement).value)
      .toBe("持久化草稿");
    expect(screen.queryByRole("group", { name: "任务设置" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "名称" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "项目" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "产出" })).toBeNull();
  });

  it("opens the matching direct form from a resource-free history preset", async () => {
    const preset: TaskCreationPresetV1 = {
      configuration: {
        kind: "motion",
        parameters: { duration: 5 },
        selection: {
          model_id: "motion-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "motion-provider",
        },
      },
      draft: { kind: "motion", prompt: "缓慢推近并轻微环绕" },
      kind: "motion",
      project_id: PROJECT_A,
      schema_version: 1,
      source_task_id: "task_history_motion",
      source_display_title: "历史图生视频",
      warnings: ["images_omitted"],
    };
    renderWorkspace({
      display_title: "历史图生视频 · 新任务",
      locked: false,
      project_id: PROJECT_A,
    }, { creationPreset: preset });

    expect((await screen.findByRole("button", { name: "图生视频" }))
      .getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("textbox", { name: "动作提示词" }) as HTMLTextAreaElement).value)
      .toBe("缓慢推近并轻微环绕");
    expect(screen.getByText("尚未选择图片").isConnected).toBe(true);
    expect(await screen.findByText(
      "来源任务的部分能力已不可用，已忽略；创建前请重新选择当前能力。",
    )).toBeDefined();
  });

  it("publishes only the current Agent/direct file target and writes explicit references into visible inputs", async () => {
    let target: TaskFileReferenceTarget | undefined;
    const onFileReferenceTargetChange = vi.fn((next: TaskFileReferenceTarget | undefined) => {
      target = next;
    });
    const { harness } = renderWorkspace({
      display_title: "新任务",
      locked: false,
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
      target.receive(harness.committedDocument(document));
    });
    expect(screen.getByRole("button", { name: "移除 项目创作说明.md" })).toBeDefined();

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
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: null,
    }));
    harness.agentPlan.mockReturnValue(planned.promise);
    renderWorkspace({
      display_title: "新任务",
      locked: false,
    }, {
      api: harness.api,
      onFileReferenceTargetChange: (next) => {
        target = next;
      },
    });
    const user = userEvent.setup();
    await waitFor(() => expect(target?.kind).toBe("agent"));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "描述你想创作的内容" }),
      "制作一支春季新品短片",
    );
    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(target).toBeUndefined());

    await act(async () => planned.resolve(AWAITING_NEW_TASK));
    await waitFor(() => expect(target).toBeUndefined());
  });

  it("passes selected project and deduplicated global document scopes into Agent planning", async () => {
    let target: TaskFileReferenceTarget | undefined;
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: null,
    }));
    renderWorkspace({
      display_title: "新任务",
      locked: false,
      project_id: PROJECT_A,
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
        target.receive(harness.committedDocument(reference));
      });
      await screen.findByRole("button", { name: `移除 ${reference.display_label}` });
    }

    const user = userEvent.setup();
    await pasteDraft(
      screen.getByRole("textbox", { name: "描述你想创作的内容" }),
      "按项目简报制作短片",
    );
    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(harness.agentPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: expect.objectContaining({ output_policy: "project", project_id: PROJECT_A }),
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

  it("puts the persistent task settings row first inside the Agent composer", async () => {
    renderWorkspace({
      display_title: "新任务",
      locked: false,
    });

    const composer = screen.getByRole("group", { name: "Agent 创作区" });
    const settings = within(composer).getByRole("group", { name: "任务设置" });
    expect(composer.querySelector(".agent-composer__body")?.firstElementChild).toBe(settings);
    expect(screen.queryByRole("button", { name: "任务设置" })).toBeNull();
    expect(settings.querySelector("[aria-expanded], details, [hidden]")).toBeNull();
    expect(screen.queryByLabelText("创作建议")).toBeNull();
    expect(screen.queryByRole("log", { name: "Agent 对话" })).toBeNull();
    expect(within(composer).getByRole("textbox", { name: "描述你想创作的内容" })).toBeDefined();
  });

  it.each(["agent", "manual"] as const)("exposes name and project immediately in the new %s task", async surface => {
    renderWorkspace({
      display_title: "春季短片",
      locked: false,
      project_id: PROJECT_A,
    });
    if (surface === "manual") await switchToManualParameters();
    const settings = screen.getByRole("group", { name: "任务设置" });
    for (const name of ["名称", "项目"]) expect(within(settings).getByText(name)).toBeDefined();
    expect(within(settings).getByRole("textbox", { name: "名称" })).toHaveProperty("value", "春季短片");
    expect(within(settings).getByRole("textbox", { name: "名称" })).toHaveProperty("disabled", false);
    await userEvent.click(within(settings).getByText("名称"));
    expect(document.activeElement).toBe(within(settings).getByRole("textbox", { name: "名称" }));
    expect(within(settings).getByRole("combobox", { name: "项目" })).toHaveProperty("value", PROJECT_A);
    expect(within(settings).getByRole("combobox", { name: "项目" })).toHaveProperty("disabled", false);
    expect(within(settings).queryByText("产出")).toBeNull();
    expect(settings.querySelector("[aria-expanded], details, [hidden]")).toBeNull();
  });

  it("keeps the empty Agent goal focused on direct free-form creation", async () => {
    renderWorkspace({
      display_title: "新任务",
      locked: false,
    });

    const goal = await screen.findByRole("textbox", { name: "描述你想创作的内容" });
    expect(goal.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "制作一支新品发布短片" })).toBeNull();
  });

  it("does not restore a previous Agent conversation for a fresh draft revision", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: failedAgentSession("上一个任务的历史对话", "a"),
    }));

    renderWorkspace({
      display_title: "新任务",
      draftRevision: 1,
      locked: false,
    }, { api: harness.api });

    await waitFor(() => expect((screen.getByRole("switch", {
      name: "手动参数",
    }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("log", { name: "Agent 对话" })).toBeNull();
    expect(screen.queryByText("上一个任务的历史对话")).toBeNull();
  });

  it("restores the session created by the same fresh draft after switching modes", async () => {
    const harness = apiHarness();
    const availability = {
      available: true,
      capability_defaults: {},
      capability_catalog: AGENT_CAPABILITY_CATALOG,
      planning_default: AGENT_PLANNING_DEFAULT,
    } as const;
    const previous = failedAgentSession("旧草稿对话", "a");
    const currentDraft = failedAgentSession("本草稿创建的对话", "c");
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability,
      session: previous,
    }));
    harness.agentPlan.mockImplementation(async () => {
      vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
        availability,
        session: currentDraft,
      }));
      return currentDraft;
    });
    renderWorkspace({
      display_title: "新任务",
      draftRevision: 1,
      locked: false,
    }, { api: harness.api });
    const user = userEvent.setup();

    await waitFor(() => expect((screen.getByRole("switch", {
      name: "手动参数",
    }) as HTMLButtonElement).disabled).toBe(false));
    await pasteDraft(
      screen.getByRole("textbox", { name: "描述你想创作的内容" }),
      "本草稿创建的对话",
    );
    await user.click(screen.getByRole("button", { name: "开始" }));
    const initialConversation = await screen.findByRole("log", { name: "Agent 对话" });
    expect(within(initialConversation).getByRole("article", { name: "你" }).textContent)
      .toContain("本草稿创建的对话");

    const manual = screen.getByRole("switch", { name: "手动参数" });
    await waitFor(() => expect((manual as HTMLButtonElement).disabled).toBe(false));
    await user.click(manual);
    await user.click(screen.getByRole("switch", { name: "手动参数" }));

    const conversation = await screen.findByRole("log", { name: "Agent 对话" });
    expect(within(conversation).getByRole("article", { name: "你" }).textContent)
      .toContain("本草稿创建的对话");
    expect(within(conversation).queryByText("旧草稿对话")).toBeNull();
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
    }, {
      api: harness.api,
      onWorkspaceLocked,
    });

    expect((screen.getByRole("switch", {
      name: "手动参数",
    }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(screen.getByRole("group", { name: "Agent 创作区" })).getByRole("button", {
      name: "渲染样式",
    }) as HTMLButtonElement).disabled).toBe(true);
    rendered.rerenderWorkspace({
      templateEntry: {
        digest: "a".repeat(64),
        id: "editorial",
        parameters: {},
        requestId: 1,
        version: "1.0.0",
      },
    });
    expect(screen.getByRole("textbox", {
      name: "描述你想创作的内容",
    })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "文案" })).toBeNull();
    const title = await screen.findByRole("textbox", { name: "名称" });
    expect((title as HTMLInputElement).disabled).toBe(false);
    expect(onWorkspaceLocked).not.toHaveBeenCalled();
  });

  it("keeps direct form preparation stable while editable workspace fields change", async () => {
    const initial = {
      display_title: "新任务",
      locked: false,
    };
    const rendered = renderWorkspace(initial);
    await switchToManualParameters();
    await waitFor(() => expect(rendered.harness.api.task.prepare).toHaveBeenCalledTimes(1));

    rendered.rerenderSelection({ ...initial, display_title: "春季新品短片" });
    rendered.rerenderSelection({
      ...initial,
      display_title: "春季新品短片",
      project_id: PROJECT_A,
    });

    await waitFor(() => expect(rendered.harness.api.task.prepare).toHaveBeenCalledTimes(1));
  });

  it("starts a drafted task with global output after removing its project", async () => {
    const harness = apiHarness();
    harness.agentPlan.mockResolvedValue(AWAITING_NEW_TASK);
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: null,
    }));
    const selected = reduceWorkspaceState(initialWorkspaceState(), {
      display_title: "项目已移除任务",
      project_id: PROJECT_A,
      type: "new-task.started-for-project",
    });
    const removed = reduceWorkspaceState(selected, { project_id: PROJECT_A, type: "project.removed" });
    const projects = PROJECTS.filter(({ project_id }) => project_id !== PROJECT_A);
    renderWorkspace(removed.newTask, { api: harness.api, projects });
    const user = userEvent.setup();
    await pasteDraft(
      await screen.findByRole("textbox", { name: "描述你想创作的内容" }),
      "继续创作已移除项目中的任务",
    );
    const plan = screen.getByRole("button", { name: "开始" });
    await waitFor(() => expect(plan).toHaveProperty("disabled", false));
    await user.click(plan);
    await waitFor(() => expect(harness.agentPlan).toHaveBeenCalledWith(expect.objectContaining({
      workspace: { display_title: "项目已移除任务", output_policy: "global" },
    })));
  });

  it("lets a new task join and leave a project", async () => {
    const { props } = renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
    });
    const user = userEvent.setup();
    const project = await screen.findByRole("combobox", { name: "项目" });
    await user.selectOptions(project, PROJECT_A);
    expect(props.onProjectSelected).toHaveBeenCalledWith(PROJECT_A);

    cleanup();
    const selected = renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
      project_id: PROJECT_A,
    });
    await userEvent.setup().selectOptions(
      screen.getByRole("combobox", { name: "项目" }),
      "",
    );
    expect(selected.props.onProjectCleared).toHaveBeenCalledTimes(1);
  });

  it("resumes creation with project output when the unavailable directory is restored", async () => {
    const harness = apiHarness();
    harness.agentPlan.mockResolvedValue(AWAITING_NEW_TASK);
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: null,
    }));
    const rendered = renderWorkspace({
      display_title: "失联项目任务",
      locked: false,
      project_id: PROJECT_B,
    }, { api: harness.api });
    const user = userEvent.setup();
    await pasteDraft(screen.getByRole("textbox", { name: "描述你想创作的内容" }), "恢复项目后继续创作");
    const plan = screen.getByRole("button", { name: "开始" });
    expect(plan).toHaveProperty("disabled", true);
    expect(screen.getByRole("combobox", { name: "项目" })).toHaveProperty("value", PROJECT_B);
    expect(screen.getByText(/目录不可用.*重新定位或移除项目/)).toBeDefined();

    rendered.rerenderWorkspace({ projects: [PROJECTS[0], { ...PROJECTS[1], availability: "available" }] });
    await waitFor(() => expect(plan).toHaveProperty("disabled", false));
    await user.click(plan);
    await waitFor(() => expect(harness.agentPlan).toHaveBeenCalledWith(expect.objectContaining({
      workspace: {
        display_title: "失联项目任务",
        output_policy: "project",
        project_id: PROJECT_B,
      },
    })));
  });

  it("locks title and project without losing all six manual creation entries", async () => {
    renderWorkspace({
      display_title: "锁定任务",
      locked: true,
      project_id: PROJECT_A,
    });
    expect((await screen.findByRole("textbox", { name: "名称" }) as HTMLInputElement).disabled)
      .toBe(true);
    expect((screen.getByRole("combobox", { name: "项目" }) as HTMLSelectElement).disabled)
      .toBe(true);

    cleanup();
    renderWorkspace({
      display_title: "新任务",
      locked: false,
    });
    await switchToManualParameters();
    for (const name of ["文案", "素材", "数字人", "图生视频", "动作迁移", "批量"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });

  it("submits Smart planning through the same project workspace and locks the draft", async () => {
    const harness = apiHarness();
    harness.agentPlan.mockResolvedValue(AWAITING_NEW_TASK);
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: AGENT_CAPABILITY_CATALOG,
        planning_default: AGENT_PLANNING_DEFAULT,
      },
      session: null,
    }));
    const onWorkspaceLocked = vi.fn();
    renderWorkspace({
      display_title: "春季新品短片",
      locked: false,
      project_id: PROJECT_A,
    }, {
      api: harness.api,
      onWorkspaceLocked,
    });
    const user = userEvent.setup();
    const goal = await screen.findByRole("textbox", { name: "描述你想创作的内容" });
    await pasteDraft(goal, "制作一支春季新品短片");
    await waitFor(() => expect(screen.getByRole("button", { name: "开始" }))
      .not.toHaveProperty("disabled", true));
    await user.click(screen.getByRole("button", { name: "开始" }));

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

  it("resets an explicit Agent planning override for a fresh draft revision", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.agent.current).mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [
          ...AGENT_CAPABILITY_CATALOG,
          {
            ...AGENT_CAPABILITY_CATALOG[0],
            model_display_name: "Alternate planning model",
            model_id: "alternate-planning-model",
            provider_id: "alternate-planning-provider",
          },
        ],
      },
      session: null,
    }));
    const view = renderWorkspace({
      display_title: "新任务",
      locked: false,
    }, { api: harness.api });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "模型设置" }));
    const planning = screen.getByRole("combobox", { name: /规划/ });
    await user.selectOptions(
      planning,
      within(planning).getByRole("option", { name: "Alternate planning model" })
        .getAttribute("value")!,
    );
    await pasteDraft(
      screen.getByRole("textbox", { name: "描述你想创作的内容" }),
      "制作一支春季新品短片",
    );
    expect(screen.getByRole("button", { name: "开始" })).toHaveProperty("disabled", false);

    view.rerenderSelection({
      display_title: "新任务",
      draftRevision: 1,
      locked: false,
    });

    await user.click(await screen.findByRole("button", { name: "模型设置" }));
    const freshPlanning = await screen.findByRole("combobox", { name: /规划/ });
    expect((freshPlanning as HTMLSelectElement).selectedOptions[0]?.textContent).toBe("自动");
    await pasteDraft(
      screen.getByRole("textbox", { name: "描述你想创作的内容" }),
      "重新填写目标也不能复用上一草稿的模型选择",
    );
    expect(screen.getByRole("button", { name: "开始" })).toHaveProperty("disabled", false);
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

  it("binds the persisted manual session in the start request without redundant renderer linking", async () => {
    const harness = apiHarness();
    const sessionId = `task_session_${"a".repeat(26)}`;
    const createManual = vi.fn(async (request) => ({
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: request.display_title,
      kind: "manual" as const,
      manual_draft: request.draft,
      output_policy: request.output_policy,
      phase: "draft" as const,
      revision: 0,
      runs: [],
      schema_version: 1 as const,
      task_session_id: request.task_session_id,
      updated_at: "2026-09-02T00:00:00.000Z",
    }));
    const update = vi.fn(async (request) => ({
      ...(await createManual.mock.results[0]!.value),
      phase: "running" as const,
      revision: 1,
      runs: [],
      task_session_id: request.task_session_id,
    }));
    Object.assign(harness.api, {
      taskSession: { createManual, update },
    });
    const rules=[{schema_version:1 as const,path:"",write:true}];
    let grant={schema_version:1 as const,root_id:"root_global",task_id:"task_manual_root",output_prefix:"onepix-output/task_manual_root",writable_prefixes:[] as string[],revoked:false,revision:0,path_permissions:[] as import("@onepix/agent-contracts").WorkspacePathPermissionV1[]};
    const updateWorkspaceGrant=vi.fn(async (_id,revision,_prefixes,_revoked,_source,path_permissions)=>grant={...grant,revision:revision+1,path_permissions});
    Object.assign(harness.api,{project:{getWorkspaceGrant:async()=>grant,updateWorkspaceGrant}});
    const persisted = vi.fn();
    const scoped = scopedOnePixApi(harness.api, {
      display_title: "手动兔子短片",
      output_policy: "global",
    }, {
      draft: () => ({ kind: "motion", prompt: "兔子跳舞" }),
      creationAuthorization:()=>({schema_version:1,execution_policy:{mode:"direct"},capabilities:["image-to-video"],budget:{max_calls:17}}),
      persisted,
      workspacePermissions:()=>rules,
    });

    await scoped.task.start("task_workspace_direct", { pipeline_id: "image-to-video" } as never);

    expect(createManual).toHaveBeenCalledTimes(1);
    expect(updateWorkspaceGrant).toHaveBeenCalledWith(createManual.mock.calls[0]![0].task_session_id,0,[],false,undefined,rules);
    expect(updateWorkspaceGrant.mock.invocationCallOrder[0]).toBeLessThan(harness.taskStart.mock.invocationCallOrder[0]!);
    expect(createManual.mock.calls[0]![0].creation_authorization).toMatchObject({budget:{max_calls:17}});
    expect(createManual.mock.calls[0]![0].creation_authorization).not.toHaveProperty("budget.cost_policy");
    expect(createManual.mock.invocationCallOrder[0]).toBeLessThan(
      harness.taskStart.mock.invocationCallOrder[0]!,
    );
    expect(persisted).toHaveBeenCalledWith(expect.stringMatching(/^task_session_/u));
    expect(harness.taskStart).toHaveBeenCalledWith("task_workspace_direct",expect.anything(),expect.anything(),expect.stringMatching(/^task_session_/u),expect.objectContaining({budget:{max_calls:17}}));
    expect(update).not.toHaveBeenCalled();
    expect(harness.api.task.cancel).not.toHaveBeenCalled();
    expect(sessionId).toMatch(/^task_session_/u);
  });

  it("passes one immutable budget owner and authorization to the complete ordinary batch",async()=>{
    const harness=apiHarness(),id=`task_session_${"b".repeat(26)}` as const;
    const draft={...defaultTaskCreationDraft("batch"),topics:"One\nTwo"};
    const authorization={schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["standard" as const],budget:{max_calls:2}};
    const created={schema_version:1 as const,task_session_id:id,kind:"manual" as const,phase:"draft" as const,revision:0,display_title:"Batch",manual_draft:draft,output_policy:"global" as const,agent_attempt_ids:[],conversation:[],runs:[],created_at:"2026-09-02T00:00:00Z",updated_at:"2026-09-02T00:00:00Z"};
    const createManual=vi.fn(async()=>created),update=vi.fn(async()=>({...created,revision:1}));
    Object.assign(harness.api,{taskSession:{createManual,update}});
    const scoped=scopedOnePixApi(harness.api,{display_title:"Batch",output_policy:"global"},{draft:()=>draft,creationAuthorization:()=>authorization,persisted:vi.fn()});
    const input={topics:["One","Two"]} as never;
    await scoped.batch.start(input);
    expect(harness.batchStart).toHaveBeenCalledWith(input,{display_title:"Batch",output_policy:"global"},id,authorization);
  });

  it("starts a batch once and cancels it when reconciliation confirms no run link", async () => {
    const harness = apiHarness();
    vi.mocked(harness.api.batch.cancel).mockResolvedValue({ batch_id: "batch_workspace" });
    const created = {
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "批量短片",
      kind: "manual" as const,
      manual_draft: {
        ...defaultTaskCreationDraft("batch"),
        topics: "兔子跳舞",
      },
      output_policy: "global" as const,
      phase: "draft" as const,
      revision: 0,
      runs: [],
      schema_version: 1 as const,
      task_session_id: `task_session_${"w".repeat(26)}` as const,
      updated_at: "2026-09-02T00:00:00.000Z",
    };
    const ambiguous = () => Object.assign(new Error("ambiguous response"), {
      code: "internal_error",
      retryable: true,
    });
    const update = vi.fn<OnePixApi["taskSession"]["update"]>()
      .mockRejectedValueOnce(ambiguous())
      .mockRejectedValueOnce(ambiguous());
    Object.assign(harness.api, {
      taskSession: {
        createManual: vi.fn(async () => created),
        get: vi.fn(async () => created),
        update,
      },
    });
    const scoped = scopedOnePixApi(harness.api, {
      display_title: created.display_title,
      output_policy: "global",
    }, {
      draft: () => created.manual_draft,
      persisted: vi.fn(),
    });

    await expect(scoped.batch.start({ topics: ["兔子跳舞"] } as never))
      .rejects.toMatchObject({ code: "internal_error", retryable: true });

    expect(harness.batchStart).toHaveBeenCalledTimes(1);
    expect(harness.api.batch.cancel).toHaveBeenCalledWith("batch_workspace");
  });

  it("reruns through an existing manual task without creating a duplicate task", async () => {
    const harness = apiHarness();
    const existing = {
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "手动兔子短片",
      kind: "manual" as const,
      manual_draft: { kind: "motion" as const, prompt: "兔子再次跳舞" },
      output_policy: "global" as const,
      phase: "idle" as const,
      revision: 4,
      runs: [],
      schema_version: 1 as const,
      task_session_id: `task_session_${"m".repeat(26)}` as const,
      updated_at: "2026-09-02T00:03:00.000Z",
    };
    const createManual = vi.fn();
    const update = vi.fn(async (request) => ({
      ...existing,
      phase: "running" as const,
      revision: 5,
      task_session_id: request.task_session_id,
    }));
    Object.assign(harness.api, { taskSession: { createManual, update } });
    const persisted = vi.fn();
    const scoped = scopedOnePixApi(harness.api, {
      display_title: existing.display_title,
      output_policy: "global",
    }, {
      draft: () => existing.manual_draft,
      existing,
      persisted,
    });

    await scoped.task.start("task_workspace_rerun", { pipeline_id: "image-to-video" } as never);

    expect(createManual).not.toHaveBeenCalled();
    expect(persisted).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(harness.taskStart).toHaveBeenCalledWith("task_workspace_rerun",expect.anything(),expect.anything(),existing.task_session_id);
  });

  function editableManualSession(): TaskSessionDetailViewV1 {
    return {
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "手动兔子短片",
      kind: "manual",
      manual_draft: { kind: "motion", prompt: "兔子跳舞" },
      output_policy: "global",
      phase: "idle",
      revision: 4,
      runs: [],
      schema_version: 1,
      task_session_id: `task_session_${"m".repeat(26)}`,
      updated_at: "2026-09-02T00:03:00.000Z",
    };
  }

  it("submits an edited draft after a run advances only the session metadata revision", async () => {
    const harness = apiHarness();
    const existing = editableManualSession();
    const current = { ...existing, phase: "running" as const, revision: 5 };
    const draft = { kind: "motion" as const, prompt: "兔子再次跳舞" };
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async () => current);
    const update = vi.fn<OnePixApi["taskSession"]["update"]>(async (request) => {
      if (request.expected_revision !== current.revision) throw Error("revision_conflict");
      return { ...current, manual_draft: request.draft!, revision: 6 };
    });
    Object.assign(harness.api, { taskSession: { get, update } });
    const scoped = scopedOnePixApi(harness.api, {
      display_title: existing.display_title,
      output_policy: "global",
    }, { draft: () => draft, existing, persisted: vi.fn() });

    await scoped.task.start("task_workspace_rerun", { pipeline_id: "image-to-video" } as never);

    expect(get).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ draft, expected_revision: 5 }));
    expect(harness.taskStart).toHaveBeenCalledWith(
      "task_workspace_rerun", expect.anything(), expect.anything(), existing.task_session_id,
    );
  });

  it.each([
    { manual_draft: { kind: "motion" as const, prompt: "另一处编辑的草稿" } },
    { output_policy: "project" as const, project_id: PROJECT_A },
    { project_id: PROJECT_A },
    { kind: "agent" as const },
    { display_title: "另一处修改的名称" },
    { task_session_id: `task_session_${"n".repeat(26)}` },
    { agent_composition: {
      schema_version: 2 as const,
      source_selections: {
        knowledge: [{ kind: "knowledge" as const, id: "brand-voice", revision: 1,
          digest: "a".repeat(64), scope: { kind: "global" as const } }],
        skills: [],
      },
    } },
    { creation: {
      aggregate_revision: 1,
      artifact_previews: { items: [], offset: 0, total_count: 0 },
      confirmations: { items: [], offset: 0, total_count: 0 },
      creation_id: "creation_manual",
      current_mode: "interactive" as const,
      current_stage: "brief" as const,
      document_revision: 0,
      phase: "working" as const,
      recoverable_status: { code: "ready_to_continue" as const, label: "Ready to continue" as const },
      schema_version: 2 as const,
      task_session_id: `task_session_${"m".repeat(26)}`,
    } },
  ])("does not overwrite an externally changed manual edit baseline: %j", async (change) => {
    const harness = apiHarness();
    const existing = editableManualSession();
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async () => ({
      ...existing, ...change, revision: 5,
    }));
    const update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => existing);
    Object.assign(harness.api, { taskSession: { get, update } });
    const scoped = scopedOnePixApi(harness.api, {
      display_title: existing.display_title,
      output_policy: "global",
    }, {
      draft: () => ({ kind: "motion", prompt: "兔子再次跳舞" }),
      existing,
      persisted: vi.fn(),
    });

    await expect(scoped.task.start("task_workspace_rerun", {} as never))
      .rejects.toThrow("task_session_edit_conflict");

    expect(update).not.toHaveBeenCalled();
    expect(harness.taskStart).not.toHaveBeenCalled();
  });

  it("preserves the host revision conflict when another update races the refreshed edit", async () => {
    const harness = apiHarness();
    const existing = editableManualSession();
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async () => ({ ...existing, revision: 5 }));
    const update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => {
      throw Error("revision_conflict");
    });
    Object.assign(harness.api, { taskSession: { get, update } });
    const scoped = scopedOnePixApi(harness.api, {
      display_title: existing.display_title,
      output_policy: "global",
    }, {
      draft: () => ({ kind: "motion", prompt: "兔子再次跳舞" }),
      existing,
      persisted: vi.fn(),
    });

    await expect(scoped.task.start("task_workspace_rerun", {} as never))
      .rejects.toThrow("revision_conflict");

    expect(get).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
    expect(harness.taskStart).not.toHaveBeenCalled();
  });
});
