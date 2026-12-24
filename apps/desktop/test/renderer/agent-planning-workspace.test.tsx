import {openPlanDetails} from "../creation-detail-fixtures.js";
import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application/canonical-creation-value";
import { schemaPlanningSelectionFixture } from "../../../../tests/support/configuration-cleanup-planning-fixtures.js";
import {taskResourceApi,resourceDescriptor} from "../task-resource-fixtures.js";
// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import {
  agentActivitySnapshotViewSchema,
  agentCurrentSessionValueSchema,
  agentDocumentViewSchema,
  agentSessionViewSchema,
  MAX_AGENT_GOAL_BYTES,
  type AgentSessionViewV1,
  type AgentCurrentSessionValueV1,
  type AgentActivitySnapshotViewV1,
  type AgentActivityStatusEventV1,
} from "@onepix/contracts";
import { act, cleanup, fireEvent, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BatchEvent, OnePixApi } from "../../src/preload/api.js";
import { scopedOnePixApi } from "../../src/renderer/src/features/tasks/NewTaskWorkspace.js";
import { AgentConversationTimeline } from
  "../../src/renderer/src/features/tasks/AgentConversationTimeline.js";
import { appendAgentTurn, attachAgentSession, failLatestPendingAgentTurn, restoreAgentSessionTurn } from "../../src/renderer/src/features/tasks/agent-conversation.js";
import { AgentPlanningWorkspace } from
  "../../src/renderer/src/features/tasks/AgentPlanningWorkspace.js";
import { AgentProcessDisclosure } from
  "../../src/renderer/src/features/tasks/AgentProcessDisclosure.js";
import { TaskWorkspace } from "../../src/renderer/src/features/tasks/TaskWorkspace.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { SettingsProvider } from "../../src/renderer/src/settings/SettingsProvider.js";
import { RendererErrorBoundary } from
  "../../src/renderer/src/RendererErrorBoundary.js";

const NOW = "2026-08-05T09:00:00.000Z";
const settingsPort = { get: async () => ({}), update: async (value: Record<string, unknown>) => value };
function render(ui: React.ReactNode) {
  return renderUi(ui, { wrapper: ({ children }) => <SettingsProvider settings={settingsPort}>{children}</SettingsProvider> });
}
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"c".repeat(64)}`;
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
  planning_capability: "supported",
  supports_structured_json: true,
  model_display_name: "Text model",
  model_id: "text-model",
  profile_id: PROFILE_ID,
  provider_display_name: "Reviewed provider",
  provider_id: "reviewed-provider",
}] as const;
const STYLE_TEMPLATE = {
  agentMetadata: {
    compatibleInputs: [] as ("image" | "video")[],
    summary: "Caption-led product video",
    tags: ["caption"],
    visualTraits: ["composition:caption"],
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "static" as const,
  digest: "a".repeat(64),
  displayName: "Video captions",
  hidden: false,
  id: "onepix.1080x1920.video-captions",
  parameters: {
    accent: { default: "#20A090", type: "string" as const },
  },
  version: "1.0.0",
};
const BUDGET = {
  max_approval_points: 1,
  max_cost_microunits: 50_000,
  max_time_ms: 60_000,
  max_tool_calls: 8,
} as const;
const AWAITING = agentSessionViewSchema.parse({
  agent_session_id: SESSION_ID,
  created_at: NOW,
  owner_token: OWNER_TOKEN,
  plan: {
    approval_points: [{
      checkpoint_id: "approve-output",
      description: "Approve external generation.",
      stage: "produce_assets",
    }],
    budget: BUDGET,
    bundle_digest: "d".repeat(64),
    capability_selections: [{
      model_id: "text-model",
      profile_id: PROFILE_ID,
      provider_id: "reviewed-provider",
      purpose: "text",
    }],
    capability_requirements: ["content.generate"],
    citations: [{
      chunk_id: "doc-one.chunk-0001",
      content_digest: "e".repeat(64),
      display_label: "brief.md",
      document_id: "doc-one",
      scope: { id: "local", kind: "user" },
    }],
    context_digest: "f".repeat(64),
    estimates: {
      approval_points: 1,
      cost_microunits: 25_000,
      time_ms: 20_000,
      tool_calls: 2,
    },
    output_kinds: ["video"],
    pipeline: { id: "standard", version: "1.0.0" },
    plan_id: `pln_${"b".repeat(32)}`,
    skill: { id: "script-to-video", version: "1.0.0" },
    steps: [{
      description: "Generate the script.",
      id: "generate-script",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
    }],
    warnings: [],
  },
  revision: 2,
  schema_version: 1,
  status: "awaiting_approval",
  updated_at: NOW,
});
const PLANNING = agentSessionViewSchema.parse({
  agent_session_id: SESSION_ID,
  created_at: NOW,
  owner_token: OWNER_TOKEN,
  revision: 1,
  schema_version: 1,
  status: "planning",
  updated_at: NOW,
});
const PLANNING_SECOND = agentSessionViewSchema.parse({
  ...PLANNING,
  agent_session_id: `agt_${"d".repeat(32)}`,
  owner_token: `agt_owner_${"e".repeat(64)}`,
});
const ASSEMBLING = agentSessionViewSchema.parse({
  ...PLANNING,
  status: "assembling",
});
const STARTING = agentSessionViewSchema.parse({
  ...AWAITING,
  status: "starting",
});
const REJECTED = agentSessionViewSchema.parse({
  ...AWAITING,
  status: "rejected",
});
const STARTED = agentSessionViewSchema.parse({
  ...AWAITING,
  pipeline_task_id: "task_agent_started",
  revision: 3,
  status: "started",
});
const BATCH_AWAITING = agentSessionViewSchema.parse({
  ...AWAITING,
  plan: {
    ...AWAITING.plan!,
    execution: { kind: "batch", topics: ["first", "second"] },
    pipeline: { id: "batch", version: "1.0.0" },
  },
});
const BATCH_STARTED = agentSessionViewSchema.parse({
  ...BATCH_AWAITING,
  pipeline_task_id: "task_agent_batch_started",
  revision: 3,
  status: "started",
});
const FAILED_SPEECH_MODEL = agentSessionViewSchema.parse({
  ...PLANNING,
  error: {
    capability: "speech",
    code: "execution_model_unavailable",
    retryable: false,
  },
  revision: 2,
  status: "failed",
});
const FAILED_SCHEMA = agentSessionViewSchema.parse({
  ...PLANNING,
  error: {
    code: "invalid_model_output",
    diagnostic: {
      reason: "model_output_schema_mismatch",
      schema_version: 1,
      stage: "plan_validation",
    },
    retryable: true,
  },
  revision: 2,
  status: "failed",
});
const FAILED_PROVIDER = agentSessionViewSchema.parse({
  ...PLANNING,
  error: {
    code: "provider_error",
    diagnostic: {
      reason: "provider_request_failed",
      schema_version: 1,
      stage: "model_planning",
    },
    retryable: true,
  },
  revision: 2,
  status: "failed",
});
const FAILED_LEGACY_PROVIDER = agentSessionViewSchema.parse({
  ...PLANNING,
  error: { code: "provider_error", retryable: true },
  revision: 2,
  status: "failed",
});
const FAILED_WITH_PLAN = agentSessionViewSchema.parse({
  ...AWAITING,
  error: {
    code: "internal_error",
    diagnostic: {
      reason: "unexpected_internal_failure",
      schema_version: 1,
      stage: "task_start",
    },
    retryable: true,
  },
  revision: 3,
  status: "failed",
});
const SECRET_PROVIDER_TEXT = "Authorization: Bearer private-token";
const FAILED_WITH_RETIRED_SKILL = agentSessionViewSchema.parse({
  ...FAILED_SPEECH_MODEL,
  selected_skills: [{ id: "retired-skill", version: "3.0.0" }],
});
// Pure UI port owner/receipt fixtures; no native owner, persisted receipt or generation authority.
const PLANNING_OWNER = { owner_id: "controlled_schema_owner", owner_token: "a".repeat(64) };
const DOCUMENT = agentDocumentViewSchema.parse({
  display_label: "brief.md",
  document_id: "doc-one",
  scope: { id: "local", kind: "user" },
  source_sha256: "1".repeat(64),
  attachment: { owner: PLANNING_OWNER, operation_id: "controlled_schema_import", receipt_digest: "c".repeat(64) },
});
const PROCESS_ACTIVITY = agentActivitySnapshotViewSchema.parse({
  record_status: "available",
  snapshot: {
    activities: [
      {
        activity_id: "activity_request_resolution",
        agent_session_id: SESSION_ID,
        detail: {
          pipeline: { id: "standard", version: "1.0.0" },
          target_artifact_count: 1,
        },
        duration_ms: 3,
        kind: "request_resolution",
        schema_version: 1,
        sequence: 1,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_model_selection",
        agent_session_id: SESSION_ID,
        detail: {
          model_display_name: "Text model",
          provider_display_name: "Reviewed provider",
        },
        duration_ms: 2,
        kind: "model_selection",
        schema_version: 1,
        sequence: 2,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_skill_resolution",
        agent_session_id: SESSION_ID,
        detail: { skills: [{ id: "script-to-video", version: "1.0.0" }] },
        duration_ms: 4,
        kind: "skill_resolution",
        schema_version: 1,
        sequence: 3,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_knowledge_retrieval",
        agent_session_id: SESSION_ID,
        detail: {
          citations: [{
            chunk_id: "doc-one.chunk-0001",
            content_digest: "e".repeat(64),
            display_label: "brief.md",
            document_id: "doc-one",
            scope: { id: "global", kind: "user" },
          }],
          cited_count: 1,
          retained_count: 1,
          retrieved_count: 2,
        },
        duration_ms: 6,
        kind: "knowledge_retrieval",
        schema_version: 1,
        sequence: 5,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_tool_validation",
        agent_session_id: SESSION_ID,
        detail: { tools: [{ id: "content.generate", version: "1.0.0" }] },
        duration_ms: 2,
        kind: "tool_validation",
        schema_version: 1,
        sequence: 6,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_plan_generation",
        agent_session_id: SESSION_ID,
        detail: { request_count: 1 },
        duration_ms: 40,
        kind: "plan_generation",
        schema_version: 1,
        sequence: 7,
        status: "completed",
        timestamp: NOW,
      },
      {
        activity_id: "activity_plan_validation",
        agent_session_id: SESSION_ID,
        detail: { step_count: 1 },
        duration_ms: 3,
        kind: "plan_validation",
        schema_version: 1,
        sequence: 8,
        status: "completed",
        timestamp: NOW,
      },
    ],
    agent_session_id: SESSION_ID,
    last_sequence: 8,
    schema_version: 1,
  },
});

function singleProcessActivity(
  overrides: Record<string, unknown>,
): AgentActivitySnapshotViewV1 {
  const event = {
    activity_id: "activity_knowledge_retrieval",
    agent_session_id: SESSION_ID,
    kind: "knowledge_retrieval",
    schema_version: 1,
    sequence: 1,
    status: "completed",
    timestamp: NOW,
    ...overrides,
  };
  return agentActivitySnapshotViewSchema.parse({
    record_status: "available",
    snapshot: {
      activities: [event],
      agent_session_id: SESSION_ID,
      last_sequence: 1,
      schema_version: 1,
    },
  });
}



function createWorkspaceApi(
  currentSession: AgentSessionViewV1 | null = null,
  currentActivity?: AgentActivitySnapshotViewV1,
) {
  const imports: NonNullable<AgentCurrentSessionValueV1["planning_recovery"]>["imports"] = [];
  const plans: NonNullable<AgentCurrentSessionValueV1["planning_recovery"]>["plans"] = [];
  const states: NonNullable<AgentCurrentSessionValueV1["planning_states"]> = [];
  let latestPlanOperation: string | undefined;
  const ownedActionTerminals = new Set<string>();
  const currentValue = (overrides: Partial<AgentCurrentSessionValueV1> = {}): AgentCurrentSessionValueV1 =>
    agentCurrentSessionValueSchema.parse({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: CAPABILITY_CATALOG,
        planning_default: {
          model_id: "text-model",
          profile_id: PROFILE_ID,
          provider_id: "reviewed-provider",
        },
      },
      ...(currentActivity === undefined ? {} : { activity: currentActivity }),
      session: currentSession,
      planning_recovery: { owner: PLANNING_OWNER, imports, plans },
      planning_states: states,
      ...overrides,
    });
  const recordSession = (session: AgentSessionViewV1, operationId: string | undefined, fromPlan = false): void => {
    // A settled cancel/reject/approve remains authoritative for its original operation.
    if (fromPlan && operationId !== undefined && ownedActionTerminals.has(operationId)) return;
    if (operationId !== undefined) {
      const index = states.findIndex(item => item.plan_operation_id === operationId);
      const plan = plans.find(item => item.plan_operation_id === operationId);
      const state = { owner_id: plan?.status === "admitted" ? plan.selection.owner_id : PLANNING_OWNER.owner_id,
        plan_operation_id: operationId, status: "available" as const, session };
      const prior = index < 0 ? undefined : states[index];
      if (prior?.status === "available" && prior.session.agent_session_id === session.agent_session_id && prior.session.revision > session.revision) return;
      if (index < 0) states.push(state);
      else states[index] = state;
    }
    // A late first response cannot replace the current view of a newer operation.
    if (operationId === latestPlanOperation && !(currentSession?.agent_session_id === session.agent_session_id && currentSession.revision > session.revision)) {
      currentSession = session;
    }
  };
  const disposeAgent = vi.fn();
  let batchListener: ((event: BatchEvent) => void) | undefined;
  const batchSubscribe = vi.fn((_batchId: string, listener: (event: BatchEvent) => void) => {
    batchListener = listener;
    return vi.fn();
  });
  const batchCancel = vi.fn(async (batchId: string) => ({ batch_id: batchId }));
  const taskCancel = vi.fn(async (taskId: string) => ({ task_id: taskId }));
  let taskListener: Parameters<OnePixApi["task"]["subscribe"]>[1] | undefined;
  const taskSubscribe = vi.fn((
    _taskId: string,
    listener: Parameters<OnePixApi["task"]["subscribe"]>[1],
  ) => {
    taskListener = listener;
    return vi.fn();
  });
  const taskResume = vi.fn(async (taskId: string) => ({ task_id: taskId }));

  let agentListener: Parameters<OnePixApi["agent"]["subscribe"]>[0] | undefined;
  const agent = {
    activityForTask: vi.fn(async () => null),
    approveAndStart: vi.fn(async (_request: Parameters<OnePixApi["agent"]["approveAndStart"]>[0]) => STARTED),
    cancel: vi.fn(async (_request: Parameters<OnePixApi["agent"]["cancel"]>[0]) => ({ ...AWAITING, status: "cancelled" } as AgentSessionViewV1)),
    current: vi.fn<OnePixApi["agent"]["current"]>(async () => currentValue()),
    importDocument: vi.fn(async (request: Parameters<OnePixApi["agent"]["importDocument"]>[0]) => {
      if (!request.owner) throw Error("controlled_ui_document_owner_required");
      return agentDocumentViewSchema.parse({ ...DOCUMENT, attachment: {
        owner: request.owner, operation_id: request.operation_id, receipt_digest: DOCUMENT.attachment!.receipt_digest,
      } });
    }),
    plan: vi.fn(async (_request: Parameters<OnePixApi["agent"]["plan"]>[0]) => AWAITING),
    reject: vi.fn(async (_request: Parameters<OnePixApi["agent"]["reject"]>[0]) => ({ ...AWAITING, status: "rejected" } as AgentSessionViewV1)),
    removeDocument: vi.fn(async () => undefined),
    subscribe: vi.fn((listener) => {
      agentListener = listener;
      return disposeAgent;
    }),
  } satisfies OnePixApi["agent"];
  const controlledAgent: OnePixApi["agent"] = {
    ...agent,
    plan: async request => {
      const planning = request.planning;
      if (!planning?.owner) throw Error("controlled_ui_planning_owner_required");
      const base = schemaPlanningSelectionFixture({ schema_version: 1, kind: "agent_plan",
        plan_operation_id: planning.plan_operation_id, request: request.request, workspace: request.workspace,
        ...(request.task_session_id ? { task_session_id: request.task_session_id } : {}),
      });
      const { selection_digest: _digest, ...unsigned } = { ...base, owner_id: planning.owner.owner_id, receipts: planning.receipts };
      const selection = { ...unsigned, selection_digest: createHash("sha256").update(canonicalCreationValue(unsigned)).digest("hex") };
      plans.push({ plan_operation_id: planning.plan_operation_id, status: "admitted", selection });
      states.push({ owner_id: planning.owner.owner_id, plan_operation_id: planning.plan_operation_id, status: "unknown" });
      latestPlanOperation = planning.plan_operation_id;
      const session = await agent.plan(request);
      recordSession(session, planning.plan_operation_id, true);
      return session;
    },
    importDocument: async request => {
      const document = await agent.importDocument(request);
      imports.push({ operation_id: request.operation_id, status: "committed", kind: "file_picker",
        receipt_digest: document.attachment!.receipt_digest, document });
      return document;
    },
    approveAndStart: async request => {
      const operationId = currentSession?.agent_session_id === request.agent_session_id ? latestPlanOperation : undefined;
      const session = await agent.approveAndStart(request);
      if (operationId !== undefined) ownedActionTerminals.add(operationId);
      recordSession(session, operationId);
      return session;
    },
    cancel: async request => {
      const operationId = currentSession?.agent_session_id === request.agent_session_id ? latestPlanOperation : undefined;
      const session = await agent.cancel(request);
      if (operationId !== undefined) ownedActionTerminals.add(operationId);
      recordSession(session, operationId);
      return session;
    },
    reject: async request => {
      const operationId = currentSession?.agent_session_id === request.agent_session_id ? latestPlanOperation : undefined;
      const session = await agent.reject(request);
      if (operationId !== undefined) ownedActionTerminals.add(operationId);
      recordSession(session, operationId);
      return session;
    },
  };
  const api = {
    agent: controlledAgent,
    batch: {
      cancel: batchCancel,
      start: vi.fn(),
      subscribe: batchSubscribe,
    },

    taskResources:{...taskResourceApi([resourceDescriptor(),resourceDescriptor("brief","knowledge","brief.md",0)]),importKnowledge:vi.fn(async()=>({kind:"import" as const,descriptor:resourceDescriptor("brief","knowledge","brief.md",0)}))},
    providers: {
      actionTransferCatalog: vi.fn(async () => []),
      capabilityCatalog: async () => ({ defaults: {}, entries: [] }),
      i2vCatalog: vi.fn(async () => []),
      voices: vi.fn(),
      workflowCatalog: async () => [],
    },
    resource: {
      select: async () => ({}),
      selectAssets: vi.fn(async () => ({})),
      selectImages: vi.fn(async () => ({})),
    },
    task: {
      cancel: taskCancel,
      prepare: async () => ({ task_id: "task_agent_prepare" }),
      resume: taskResume,
      start: async (taskId: string) => ({ task_id: taskId }),
      subscribe: taskSubscribe,
    },
    templates: { list: vi.fn(async () => []) },
  } as unknown as OnePixApi;
  return {
    agent,
    currentValue,
    api: scopedOnePixApi(api, {
      display_title: "新任务",
      output_policy: "global",
    }),
    batchCancel,
    batchSubscribe,
    disposeAgent,
    emitBatch(event: BatchEvent) {
      act(() => batchListener?.(event));
    },
    emit(session: AgentSessionViewV1, sequence: number) {
      recordSession(session, latestPlanOperation);
      act(() => agentListener?.({ schema_version: 1, sequence, session, timestamp: NOW }));
    },
    emitActivity(event: AgentActivityStatusEventV1) {
      const previous = currentActivity?.record_status === "available" && currentActivity.snapshot.agent_session_id === event.event.agent_session_id
        ? currentActivity.snapshot.activities : [];
      const activities = [...previous.filter(item => item.activity_id !== event.event.activity_id), event.event]
        .sort((left, right) => left.sequence - right.sequence);
      currentActivity = agentActivitySnapshotViewSchema.parse({ record_status: "available", snapshot: {
        activities, agent_session_id: event.event.agent_session_id,
        last_sequence: Math.max(...activities.map(item => item.sequence)), schema_version: 1,
      } });
      act(() => agentListener?.(event));
    },
    emitTask(event: Parameters<NonNullable<typeof taskListener>>[0]) {
      act(() => taskListener?.(event));
    },
    taskCancel,
    taskResume,
    taskSubscribe,
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("renderer failure containment", () => {
  it("replaces a root render failure with a recoverable screen", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const previousLanguage = document.documentElement.lang;
    document.documentElement.lang = "en-US";

    try {
      render(
        <RendererErrorBoundary onReload={reload}>
          <CrashingRendererSurface />
        </RendererErrorBoundary>,
      );

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("onePix could not display this screen");
      expect(alert.textContent).toContain("Your task data remains stored");
      expect(alert.textContent).toContain("renderer_failure");
      const boundaryCalls = consoleError.mock.calls.filter(
        ([message]) => message === "ONEPIX_RENDERER_FATAL",
      );
      expect(boundaryCalls).toEqual([[
        "ONEPIX_RENDERER_FATAL",
        expect.objectContaining({
          component_stack: expect.any(String),
          error_name: "Error",
        }),
      ]]);
      expect(JSON.stringify(boundaryCalls)).not.toContain("renderer-test-failure");
      await user.click(screen.getByRole("button", { name: "Reload onePix" }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      document.documentElement.lang = previousLanguage;
      consoleError.mockRestore();
    }
  });
});

function CrashingRendererSurface(): React.JSX.Element {
  throw new Error("renderer-test-failure");
}

describe("Agent process disclosure", () => {
  it("shows current plan activity without counting a retired activity from the saved snapshot", async () => {
    if (PROCESS_ACTIVITY.record_status !== "available") throw Error("Expected saved activities");
    const sequence = PROCESS_ACTIVITY.snapshot.last_sequence + 1;
    const saved = agentActivitySnapshotViewSchema.parse({
      ...PROCESS_ACTIVITY,
      snapshot: {
        ...PROCESS_ACTIVITY.snapshot,
        last_sequence: sequence,
        activities: [
          ...PROCESS_ACTIVITY.snapshot.activities,
          {
            activity_id: "activity_memory_loading",
            agent_session_id: SESSION_ID,
            error: { code: "provider_error", retryable: false },
            kind: "memory_loading",
            schema_version: 1,
            sequence,
            status: "failed",
            timestamp: NOW,
          },
        ],
      },
    });

    render(<AgentProcessDisclosure snapshot={saved} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /Process complete · 7 steps/u }));
    const details = screen.getByRole("region", { name: "Agent process details" });
    expect(within(details).getAllByRole("listitem")).toHaveLength(7);
    expect(within(details).getByText("Plan validation")).toBeDefined();
    expect(within(details).queryByRole("alert")).toBeNull();
  });

  it("keeps a completed process collapsed until the user expands safe details", async () => {
    const user = userEvent.setup();
    const { container } = render(<AgentProcessDisclosure snapshot={PROCESS_ACTIVITY} />);

    const toggle = screen.getByRole("button", { name: /Process complete · 7 steps/u });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Agent process details" })).toBeNull();

    await user.click(toggle);

    const region = screen.getByRole("region", { name: "Agent process details" });
    expect(within(region).getByText("Model selection")).toBeDefined();
    expect(within(region).getByText("Skills")).toBeDefined();
    expect(within(region).getByText("Knowledge retrieval")).toBeDefined();
    expect(within(region).getByText("Tool validation")).toBeDefined();
    expect(within(region).getByText("Plan validation")).toBeDefined();
    expect(region.textContent).toContain("brief.md");
    expect(container.textContent).not.toContain("Authorization: Bearer");
  });

  it("renders a bounded provider rejection in expanded process details", async () => {
    const user = userEvent.setup();
    const failed = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_rejected",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: false,
      },
      kind: "plan_generation",
      status: "failed",
    });

    const { container } = render(<AgentProcessDisclosure snapshot={failed} />);
    await user.click(screen.getByRole("button", { name: /Failed during Model planning/u }));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("the planning provider rejected the request");
    expect(alert.textContent).toContain("provider_request_rejected");
    expect(container.textContent).not.toContain(SECRET_PROVIDER_TEXT);
  });

  it("names the running step and exposes live status semantics while collapsed", () => {
    const running = singleProcessActivity({
      activity_id: "activity_plan_generation",
      kind: "plan_generation",
      status: "running",
    });

    render(<AgentProcessDisclosure snapshot={running} />);

    const toggle = screen.getByRole("button", { name: "Working · Plan generation" });
    expect(toggle.querySelector("[data-state=ongoing]")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Working · Plan generation");
  });

  it("distinguishes missing and interrupted process records from success", () => {
    const { rerender } = render(<AgentProcessDisclosure snapshot={{
      agent_session_id: SESSION_ID,
      record_status: "missing",
    }} />);

    expect(screen.getByRole("button", { name: "No process record" }))
      .toHaveProperty("disabled", true);

    rerender(<AgentProcessDisclosure snapshot={agentActivitySnapshotViewSchema.parse({
      record_status: "available",
      snapshot: {
        activities: [],
        agent_session_id: SESSION_ID,
        last_sequence: 0,
        schema_version: 1,
      },
    })} />);
    expect(screen.getByRole("button", { name: "No process record" }))
      .toHaveProperty("disabled", true);

    rerender(<AgentProcessDisclosure snapshot={singleProcessActivity({
      activity_id: "activity_plan_generation",
      kind: "plan_generation",
      status: "interrupted",
    })} />);
    expect(screen.getByRole("button", { name: "Process interrupted · 1 step" }))
      .toBeDefined();
  });

  it("opens a new failure once and respects a later manual collapse", async () => {
    const user = userEvent.setup();
    const running = singleProcessActivity({
      activity_id: "activity_plan_generation",
      kind: "plan_generation",
      status: "running",
    });
    const failed = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      kind: "plan_generation",
      status: "failed",
    });
    const { rerender } = render(
      <div className="agent-conversation-turn">
        <AgentProcessDisclosure snapshot={running} />
      </div>,
    );
    screen.getByRole("button", { name: "Working · Plan generation" }).focus();
    rerender(
      <div className="agent-conversation-turn">
        <AgentProcessDisclosure snapshot={failed} />
      </div>,
    );

    const toggle = screen.getByRole("button", { name: /Failed during Model planning/u });
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("alert").textContent).toContain("Plan generation");

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    rerender(
      <div className="agent-conversation-turn">
        <AgentProcessDisclosure snapshot={failed} />
      </div>,
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not steal unrelated focus when a new failure expands", async () => {
    const running = singleProcessActivity({
      activity_id: "activity_plan_generation",
      kind: "plan_generation",
      status: "running",
    });
    const failed = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      kind: "plan_generation",
      status: "failed",
    });
    const { rerender } = render(<>
      <button type="button">Outside</button>
      <div className="agent-conversation-turn">
        <AgentProcessDisclosure snapshot={running} />
      </div>
    </>);
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    rerender(<>
      <button type="button">Outside</button>
      <div className="agent-conversation-turn">
        <AgentProcessDisclosure snapshot={failed} />
      </div>
    </>);

    await waitFor(() => expect(
      screen.getByRole("button", { name: /Failed during Model planning/u })
        .getAttribute("aria-expanded"),
    ).toBe("true"));
    expect(document.activeElement).toBe(outside);
  });

  it("keeps a failure recovered on first mount collapsed", () => {
    const failed = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      kind: "plan_generation",
      status: "failed",
    });

    render(<AgentProcessDisclosure snapshot={failed} />);

    expect(screen.getByRole("button", { name: /Failed during Model planning/u })
      .getAttribute("aria-expanded")).toBe("false");
  });

  it("reports zero knowledge matches and an unavailable legacy journal safely", async () => {
    const user = userEvent.setup();
    const empty = singleProcessActivity({
      detail: {
        citations: [],
        cited_count: 0,
        retained_count: 0,
        retrieved_count: 0,
      },
    });
    const { rerender } = render(<AgentProcessDisclosure snapshot={empty} />);
    await user.click(screen.getByRole("button", { name: /Process complete/u }));
    expect(screen.getByText("No knowledge matches")).toBeDefined();

    rerender(<AgentProcessDisclosure snapshot={{
      agent_session_id: SESSION_ID,
      record_status: "unavailable",
    }} />);
    expect(screen.getByRole("button", { name: "Process details unavailable" }))
      .toBeDefined();
  });
});

describe("inline Agent planning workspace", () => {
  it("shows the real user send time and live planning duration without an assistant avatar, freezing before approval waits", () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-05T09:00:05.000Z");
    const goal = "Create a launch video.";
    let turns = attachAgentSession(appendAgentTurn([], "timed-turn", goal, NOW), { ...PLANNING, goal });
    const common = { busy: false, capabilityCatalog: CAPABILITY_CATALOG, onApprove: vi.fn(), onReject: vi.fn(), onRevise: vi.fn() };
    const { container, rerender } = render(<AgentConversationTimeline {...common} turns={turns} />);
    const userMessage = screen.getByRole("article", { name: "You" });
    expect(userMessage.closest("[data-row-key]")?.getAttribute("data-row-key")).toBe("timed-turn");
    const sentTime = userMessage.querySelector("time");
    expect(sentTime?.dateTime).toBe(NOW);
    expect(userMessage.lastElementChild).toBe(sentTime);
    expect(sentTime?.previousElementSibling?.classList.contains("agent-message-bubble")).toBe(true);
    expect(screen.getByRole("timer").textContent).toBe("Working 5s");
    expect(screen.getByRole("timer").parentElement?.firstElementChild).toBe(screen.getByRole("timer"));
    expect(container.querySelector(".agent-message-avatar")).toBeNull();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole("timer").textContent).toBe("Working 7s");
    turns = attachAgentSession(turns, { ...AWAITING, goal, updated_at: "2026-08-05T09:00:06.000Z" });
    rerender(<AgentConversationTimeline {...common} turns={turns} />);
    expect(screen.getByRole("timer").textContent).toBe("Worked for 6s");
    act(() => { vi.advanceTimersByTime(60000); });
    turns = attachAgentSession(turns, { ...STARTED, goal, updated_at: "2026-08-05T09:01:07.000Z" });
    rerender(<AgentConversationTimeline {...common} turns={turns} />);
    expect(screen.getByRole("timer").textContent).toBe("Worked for 6s");
    expect(userMessage.querySelector("time")?.dateTime).toBe(NOW);
  });

  it("does not fabricate historical user send time or include an unknown approval wait in response timing", () => {
    const turns = restoreAgentSessionTurn([], { ...STARTED, goal: "Recovered goal", updated_at: "2026-08-05T10:00:00.000Z" });
    const { container } = render(<AgentConversationTimeline busy={false} capabilityCatalog={CAPABILITY_CATALOG} onApprove={vi.fn()} onReject={vi.fn()} onRevise={vi.fn()} turns={turns} />);
    expect(screen.getByRole("article", { name: "You" }).querySelector("time")).toBeNull();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(container.querySelector(".agent-message-avatar")).toBeNull();
  });

  it("keeps a failed reply's send time and elapsed duration frozen", () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-05T09:00:04.000Z");
    const turns = failLatestPendingAgentTurn(appendAgentTurn([], "failed-turn", "Create a film", NOW), "invalid_model_output");
    render(<AgentConversationTimeline busy={false} capabilityCatalog={CAPABILITY_CATALOG} onApprove={vi.fn()} onReject={vi.fn()} onRevise={vi.fn()} turns={turns} />);
    expect(screen.getByRole("alert")).toBeDefined();
    expect(screen.getByRole("article", { name: "You" }).querySelector("time")?.dateTime).toBe(NOW);
    expect(screen.getByRole("timer").textContent).toBe("Worked for 4s");
    act(() => { vi.advanceTimersByTime(60000); });
    expect(screen.getByRole("timer").textContent).toBe("Worked for 4s");
  });

  it("plans on Enter without an inline selector", async () => {
    const harness = createWorkspaceApi();
    renderUi(<SettingsProvider settings={settingsPort}>
      <AgentPlanningWorkspace api={harness.api.agent} resourceApi={harness.api.taskResources} onExecutionStarted={() => undefined} utilityReady workspace={{ display_title: "New task", output_policy: "global" }} />
    </SettingsProvider>);
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Describe what you want to create" });
    expect(screen.queryByText("Describe what you want to create")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Send shortcut" })).toBeNull();
    expect(input.getAttribute("aria-placeholder")).toBeTruthy();
    await pasteDraft(input, "Create a launch video.");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledOnce());
    expect(harness.agent.plan.mock.calls[0]![0].request.goal).toBe("Create a launch video.");
  });

  it("renders an actionable diagnostic failure without raw provider text", () => {
    render(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={FAILED_SCHEMA}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[{
          goal: "Create a launch video.",
          key: "turn:1",
          session: {
            ...FAILED_SCHEMA,
            error: { ...FAILED_SCHEMA.error!, provider_message: SECRET_PROVIDER_TEXT } as never,
          },
        }]}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Plan validation failed");
    expect(alert.textContent).toContain("does not match the onePix plan format");
    expect(alert.textContent).toContain("Retry or choose another planning model");
    expect(alert.textContent).toContain("model_output_schema_mismatch");
    expect(alert.textContent).not.toContain(SECRET_PROVIDER_TEXT);
  });

  it.each([
    [
      "provider_authentication_failed",
      "the planning provider rejected the API credential",
      "Check onePix settings and try again",
      false,
    ],
    [
      "provider_configuration_invalid",
      "the planning provider or its stored API credential is not configured correctly",
      "Open Provider settings, re-save the API credential, and check the Agent model configuration",
      false,
    ],
    [
      "provider_rate_limited",
      "the planning provider rate limit was reached",
      "Retry or choose another planning model",
      true,
    ],
    [
      "provider_quota_exceeded",
      "the planning provider quota is exhausted",
      "Resume from saved progress when the quota is restored. Switching providers requires your authorization.",
      false,
    ],
    [
      "provider_timeout",
      "the planning provider request timed out",
      "Check your network, Agent model configuration, and provider status, then retry",
      true,
    ],
    [
      "provider_request_rejected",
      "the planning provider rejected the request",
      "Choose another compatible model and try again",
      false,
    ],
  ] as const)(
    "renders actionable bounded provider diagnostic %s",
    (reason, expectedReason, expectedAction, retryable) => {
      const session = agentSessionViewSchema.parse({
        ...FAILED_PROVIDER,
        error: {
          code: "provider_error",
          diagnostic: {
            reason,
            schema_version: 1,
            stage: "model_planning",
          },
          retryable,
        },
      });
      render(
        <AgentConversationTimeline
          busy={false}
          capabilityCatalog={CAPABILITY_CATALOG}
          currentSession={session}
          onApprove={vi.fn()}
          onReject={vi.fn()}
          onRevise={vi.fn()}
          turns={[{
            goal: "Create a launch video.",
            key: `turn:${reason}`,
            session: {
              ...session,
              error: { ...session.error!, provider_message: SECRET_PROVIDER_TEXT } as never,
            },
          }]}
        />,
      );

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(expectedReason);
      expect(alert.textContent).toContain(expectedAction);
      expect(alert.textContent).toContain(reason);
      expect(alert.textContent).not.toContain(SECRET_PROVIDER_TEXT);
    },
  );

  it("keeps the conversation visible for a diagnostic introduced by a newer runtime", () => {
    const futureSession = {
      ...FAILED_PROVIDER,
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_transport_retired",
          schema_version: 1,
          stage: "provider_preflight",
        },
        retryable: false,
      },
    } as unknown as AgentSessionViewV1;

    render(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={futureSession}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[{
          goal: "Create a launch video.",
          key: "turn:future-diagnostic",
          session: futureSession,
        }]}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("unrecognized Agent diagnostic");
    expect(alert.textContent).toContain("Reload onePix or update to a compatible version");
    expect(alert.textContent).toContain("provider_transport_retired");
  });

  it("keeps process details visible for a failure stage introduced by a newer runtime", async () => {
    const user = userEvent.setup();
    const knownFailure = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      kind: "plan_generation",
      status: "failed",
    });
    if (knownFailure.record_status !== "available") {
      throw new Error("Expected an available Agent activity fixture");
    }
    const futureFailure = {
      ...knownFailure,
      snapshot: {
        ...knownFailure.snapshot,
        activities: knownFailure.snapshot.activities.map((activity) => ({
          ...activity,
          error: {
            code: "provider_error",
            diagnostic: {
              reason: "provider_request_failed",
              schema_version: 1,
              stage: "provider_preflight",
            },
            retryable: true,
          },
        })),
      },
    } as unknown as AgentActivitySnapshotViewV1;

    render(<AgentProcessDisclosure snapshot={futureFailure} />);
    const toggle = screen.getByRole("button", { name: /Failed during Agent planning/u });
    await user.click(toggle);

    expect(screen.getByRole("alert").textContent).toContain("provider_request_failed");
  });

  it("renders provider diagnostics in Simplified Chinese and preserves legacy providers", () => {
    const view = render(
      <LocaleProvider
        settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async (value) => value }}
        systemLanguages={["zh-CN"]}
      >
        <AgentConversationTimeline
          busy={false}
          capabilityCatalog={CAPABILITY_CATALOG}
          currentSession={FAILED_PROVIDER}
          onApprove={vi.fn()}
          onReject={vi.fn()}
          onRevise={vi.fn()}
          turns={[{ goal: "创建发布视频。", key: "turn:1", session: FAILED_PROVIDER }]}
        />
      </LocaleProvider>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("模型规划失败");
    expect(alert.textContent).toContain("检查网络、Agent 模型配置和服务商状态");
    expect(alert.textContent).toContain("provider_request_failed");

    view.rerender(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={FAILED_LEGACY_PROVIDER}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[{ goal: "Create a launch video.", key: "turn:1", session: FAILED_LEGACY_PROVIDER }]}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("Planning provider call failed");
    expect(screen.getByRole("alert").textContent).not.toContain("Agent planning failed");
  });

  it("shows time and tool estimates without the old monetary values in Simplified Chinese", async () => {
    const estimated = agentSessionViewSchema.parse({
      ...AWAITING,
      plan: {
        ...AWAITING.plan!,
        estimates: {
          ...AWAITING.plan!.estimates,
          cost_microunits: 5_000_000,
          time_ms: 300_000,
        },
      },
    });
    render(
      <LocaleProvider
        settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async (value) => value }}
        systemLanguages={["zh-CN"]}
      >
        <AgentConversationTimeline
          busy={false}
          capabilityCatalog={CAPABILITY_CATALOG}
          currentSession={estimated}
          onApprove={vi.fn()}
          onReject={vi.fn()}
          onRevise={vi.fn()}
          turns={[{ goal: "创建发布视频。", key: "turn:estimate", session: estimated }]}
        />
      </LocaleProvider>,
    );

    openPlanDetails(); const estimates = await screen.findByLabelText("计划预估");
    expect(within(estimates).queryByText("模型估算（非可信报价）")).toBeNull();
    expect(within(estimates).queryByText("5,000,000")).toBeNull();
    expect(within(estimates).getByText("预计耗时")).toBeDefined();
    expect(within(estimates).getByText("300 秒")).toBeDefined();
    expect(within(estimates).getByText("工具调用")).toBeDefined();
    expect(screen.getByText(/实际耗时以任务执行为准/u)).toBeDefined();
    expect(screen.queryByText(/实际费用|费用未知|金额上限/u)).toBeNull();
  });

  it("renders a failed retained plan as a failure reply without review success semantics", () => {
    const view = render(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={FAILED_WITH_PLAN}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[{
          goal: "Create a launch video.",
          key: "turn:failed-plan",
          session: FAILED_WITH_PLAN,
        }]}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Task start failed");
    expect(alert.textContent).toContain("an unexpected internal error occurred");
    expect(alert.textContent).toContain("Retry or choose another planning model");
    expect(alert.textContent).toContain("unexpected_internal_failure");
    expect(screen.queryByRole("heading", { name: "Plan review" })).toBeNull();
    expect(view.container.querySelector(".lucide-check")).toBeNull();
  });

  it("renders an orphaned failed retained plan as an alert instead of a plan review", () => {
    render(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={FAILED_WITH_PLAN}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[]}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "unexpected_internal_failure",
    );
    expect(screen.queryByRole("heading", { name: "Plan review" })).toBeNull();
  });

  it("keeps only the newest matching reviewed plan interactive", () => {
    const onApprove=vi.fn(),onReject=vi.fn(),onRevise=vi.fn();
    const timeline=(interactiveSessionId=SESSION_ID)=>(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        currentSession={AWAITING}
        interactiveSessionId={interactiveSessionId}
        onApprove={onApprove}
        onReject={onReject}
        onRevise={onRevise}
        turns={[
          { goal: "Original goal", key: "turn:1", session: AWAITING },
          { goal: "Revised goal", key: "turn:2", session: AWAITING },
        ]}
      />
    );
    const view=render(timeline());

    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getAllByRole("button", { name: "View Plan review" }))
      .toHaveLength(2);
    for(const name of ["Approve and run","Reject","Revise"])expect(within(conversation).getAllByRole("button",{name})).toHaveLength(1);
    fireEvent.click(within(conversation).getByRole("button",{name:"Approve and run"}));expect(onApprove).toHaveBeenCalledOnce();expect(screen.queryByRole("dialog")).toBeNull();
    openPlanDetails(); expect(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Approve and run" }))
      .toHaveLength(1);
    view.rerender(timeline(`agt_${"z".repeat(32)}`));
    for(const name of ["Approve and run","Reject","Revise"])expect(screen.queryByRole("button",{name})).toBeNull();
    expect(onReject).not.toHaveBeenCalled();expect(onRevise).not.toHaveBeenCalled();
  });

  it("shows the submitted user turn and live Agent status before planning resolves", async () => {
    const harness = createWorkspaceApi();
    let resolvePlan!: (session: AgentSessionViewV1) => void;
    harness.agent.plan.mockImplementation(() => new Promise((resolve) => {
      resolvePlan = resolve;
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));

    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    const composer = screen.getByRole("group", { name: "Agent composer" });
    expect(conversation.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a launch video.");
    expect(within(conversation).getByRole("article", { name: "Agent" }).textContent)
      .toContain("Planning");

    resolvePlan(AWAITING);
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" })).toBeDefined();
  });

  it("keeps the latest Agent revision at the bottom of the scrollable conversation", async () => {
    const harness = createWorkspaceApi();
    harness.agent.plan.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    Object.defineProperty(conversation, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, value: 900 });
    conversation.scrollTop = 0;

    harness.emit(PLANNING, 1);

    await waitFor(() => expect(conversation.scrollTop).toBe(900));
  });

  it("keeps following the latest content after a process disclosure changes height", async () => {
    render(
      <AgentConversationTimeline
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        turns={[{
          activity: PROCESS_ACTIVITY,
          goal: "First",
          key: "turn:1",
          session: PLANNING,
        }]}
      />,
    );
    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    Object.defineProperty(conversation, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, value: 900 });
    conversation.scrollTop = 0;

    await userEvent.click(screen.getByRole("button", { name: /Process complete · 7 steps/u }));

    await waitFor(() => expect(conversation.scrollTop).toBe(900));
  });

  it("keeps a reader's scroll position until they return near the latest message", () => {
    const common = {
      busy: false,
      capabilityCatalog: CAPABILITY_CATALOG,
      onApprove: vi.fn(),
      onReject: vi.fn(),
      onRevise: vi.fn(),
    } as const;
    const { rerender } = render(
      <AgentConversationTimeline
        {...common}
        turns={[{ goal: "First", key: "turn:1", session: PLANNING }]}
      />,
    );
    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    Object.defineProperty(conversation, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, value: 900 });
    conversation.scrollTop = 200;
    fireEvent.scroll(conversation);

    rerender(
      <AgentConversationTimeline
        {...common}
        turns={[{
          activity: PROCESS_ACTIVITY,
          goal: "First",
          key: "turn:1",
          session: PLANNING,
        }]}
      />,
    );
    expect(conversation.scrollTop).toBe(200);

    conversation.scrollTop = 598;
    fireEvent.scroll(conversation);
    rerender(
      <AgentConversationTimeline
        {...common}
        operation="planning"
        turns={[{
          activity: PROCESS_ACTIVITY,
          goal: "First",
          key: "turn:1",
          session: PLANNING,
        }]}
      />,
    );
    expect(conversation.scrollTop).toBe(900);
  });

  it("restores the persisted user goal into the conversation", async () => {
    const recovered = agentSessionViewSchema.parse({
      ...AWAITING,
      goal: "Recovered launch goal",
    });
    const harness = createWorkspaceApi(recovered);
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const conversation = await screen.findByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Recovered launch goal");
  });

  it("restores and expands the persisted Agent process for its conversation turn", async () => {
    const recovered = agentSessionViewSchema.parse({
      ...AWAITING,
      goal: "Recovered process goal",
    });
    const harness = createWorkspaceApi(recovered, PROCESS_ACTIVITY);
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
    expect(await screen.findByRole("button", { name: /Process complete · 7 steps/u }))
      .toBeDefined();
  });

  it("merges a live Agent activity into the active conversation turn", async () => {
    const harness = createWorkspaceApi();
    harness.agent.plan.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a process-visible video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    harness.emitActivity({
      event: {
        activity_id: "activity_plan_generation",
        agent_session_id: SESSION_ID,
        kind: "plan_generation",
        schema_version: 1,
        sequence: 1,
        status: "running",
        timestamp: NOW,
      },
      schema_version: 1,
    });
    harness.emit(PLANNING, 1);

    expect(await screen.findByRole("button", { name: "Working · Plan generation" }))
      .toBeDefined();
  });

  it("does not let ignored-session activity poison a fresh planning claim", async () => {
    const harness = createWorkspaceApi(PLANNING);
    harness.agent.plan.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        recoverAgentSession={false}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a fresh process-visible video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    harness.emitActivity({
      event: {
        activity_id: "activity_plan_generation",
        agent_session_id: PLANNING.agent_session_id,
        kind: "plan_generation",
        schema_version: 1,
        sequence: 1,
        status: "running",
        timestamp: NOW,
      },
      schema_version: 1,
    });
    harness.emitActivity({
      event: {
        activity_id: "activity_plan_generation",
        agent_session_id: PLANNING_SECOND.agent_session_id,
        kind: "plan_generation",
        schema_version: 1,
        sequence: 1,
        status: "running",
        timestamp: NOW,
      },
      schema_version: 1,
    });
    harness.emit(PLANNING_SECOND, 1);

    expect(await screen.findByRole("button", { name: "Working · Plan generation" }))
      .toBeDefined();
  });

  it("surfaces full-request validation failure without calling Agent IPC", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    render(
      <AgentPlanningWorkspace
        api={harness.api.agent}
        resourceApi={harness.api.taskResources}
        onExecutionStarted={() => undefined}
        taskCreationDefaults={{ schema_version: 99 } as never}
        utilityReady
        workspace={{ display_title: "New task", output_policy: "global" }}
      />,
    );

    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));

    const conversation = await screen.findByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getByRole("article", { name: "Agent" }).textContent)
      .toContain("Task settings are invalid");
    expect(harness.agent.plan).not.toHaveBeenCalled();
  });

  it("keeps the user turn and shows a safe provider failure when planning rejects", async () => {
    const harness = createWorkspaceApi();
    const failedProcess = singleProcessActivity({
      activity_id: "activity_plan_generation",
      error: {
        code: "provider_error",
        diagnostic: {
          reason: "provider_request_failed",
          schema_version: 1,
          stage: "model_planning",
        },
        retryable: true,
      },
      kind: "plan_generation",
      status: "failed",
    });
    harness.agent.plan.mockRejectedValue(Object.assign(
      new Error("Authorization: Bearer private-token"),
      { code: "timeout" },
    ));
    const user = userEvent.setup();
    const { container } = render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a launch video.",
    );
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      activity: failedProcess,
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: CAPABILITY_CATALOG,
        planning_default: {
          model_id: "text-model",
          profile_id: PROFILE_ID,
          provider_id: "reviewed-provider",
        },
      },
      session: FAILED_PROVIDER,
    }));
    await user.click(screen.getByRole("button", { name: "Start" }));

    const conversation = await screen.findByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a launch video.");
    expect((await within(conversation).findAllByRole("alert")).some(({ textContent }) =>
      textContent?.includes("Model planning failed") === true &&
      textContent.includes("Check your network")
    )).toBe(true);
    expect(await within(conversation).findByRole("button", {
      name: /Failed during Model planning/u,
    })).toBeDefined();
    expect(container.textContent).not.toContain("private-token");
  });

  it("does not reclaim an ignored old session when a new planning request fails", async () => {
    const harness = createWorkspaceApi(AWAITING, PROCESS_ACTIVITY);
    harness.agent.plan.mockRejectedValue(Object.assign(
      new Error("transport failed"),
      { code: "timeout" },
    ));
    const user = userEvent.setup();
    render(
      <AgentPlanningWorkspace
        api={harness.api.agent}
        resourceApi={harness.api.taskResources}
        onExecutionStarted={() => undefined}
        recoverExistingSession={false}
        utilityReady
        workspace={{ display_title: "New task", output_policy: "global" }}
      />,
    );

    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    expect(screen.queryByRole("button", { name: "Approve and run" })).toBeNull();
    await pasteDraft(goal, "Create a genuinely new video.");
    await user.click(screen.getByRole("button", { name: "Start" }));

    const conversation = await screen.findByRole("log", { name: "Agent conversation" });
    expect(await within(conversation).findByRole("alert")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Approve and run" })).toBeNull();
    expect(conversation.textContent).not.toContain("Generate the script.");
  });

  it("keeps context, Skills, and the DSH primary action together in the composer", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    const addContext = screen.getByRole("button", { name: "Add context" });
    const addSkill = screen.getByRole("button", { name: "Add skill" });
    const start = screen.getByRole("button", { name: "Start" });
    const modelSettings = screen.getByRole("button", { name: "Model settings" });
    expect(goal.compareDocumentPosition(modelSettings) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    expect(modelSettings.compareDocumentPosition(addContext) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    expect(addContext.compareDocumentPosition(addSkill) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    expect(addContext.closest(".agent-composer-toolbar"))
      .toBe(addSkill.closest(".agent-composer-toolbar"));
    expect(addContext.closest(".agent-planning-actions")).not.toBeNull();
    expect(start.closest("[data-composer-card]")).toBe(goal.closest("[data-composer-card]"));
    expect(start.closest(".agent-composer")).toBe(addContext.closest(".agent-composer"));
    expect(start.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
    expect(screen.queryByLabelText("Prompt suggestions")).toBeNull();
    expect(screen.queryByRole("log", { name: "Agent conversation" })).toBeNull();
  });

  it("keeps selected context controls locked while the native file picker is open", async () => {
    const harness = createWorkspaceApi();
    vi.mocked(harness.api.taskResources.importKnowledge).mockImplementation(() =>
      new Promise(() => undefined)
    );
    const user = userEvent.setup();
    render(
      <AgentPlanningWorkspace
        api={harness.api.agent}
        resourceApi={harness.api.taskResources}
        onExecutionStarted={() => undefined}
        utilityReady
        workspace={{ display_title: "New task", output_policy: "global" }}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "Add skill" }));
    await user.click(await screen.findByRole("checkbox", { name: /Brand tone/ }));
    await user.keyboard("{Escape}");
    const removeSkill = await screen.findByRole("button", { name: /Remove Brand tone/ });
    const addContext = screen.getByRole("button", { name: "Add context" });
    await user.click(addContext);

    await waitFor(() => expect(addContext).toHaveProperty("disabled", true));
    expect(removeSkill).toHaveProperty("disabled", true);
    expect(screen.queryByText("Adding context")).toBeNull();
  });

  it("removes a native attachment from planning through the attachment tray", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    render(
      <AgentPlanningWorkspace
        api={harness.api.agent}
        resourceApi={harness.api.taskResources}
        onExecutionStarted={() => undefined}
        utilityReady
        workspace={{ display_title: "New task", output_policy: "global" }}
      />,
    );

    const goal = await screen.findByRole("textbox", { name: "Describe what you want to create" });
    await pasteDraft(goal, "Create a concise launch video.");
    await user.click(screen.getByRole("button", { name: "Attach file" }));
    const removeAttachment = await screen.findByRole("button", { name: "Remove brief.md" });
    const modelSettings = screen.getByRole("button", { name: "Model settings" });
    expect(goal.compareDocumentPosition(removeAttachment) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(removeAttachment.compareDocumentPosition(modelSettings) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

    await user.click(removeAttachment);
    expect(screen.queryByRole("button", { name: "Remove brief.md" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      planning: expect.objectContaining({ receipts: [] }),
      request: expect.objectContaining({ goal: "Create a concise launch video." }),
    })));
  });

  it("shows a localized missing capability without provider or model details", async () => {
    const harness = createWorkspaceApi();
    harness.agent.plan.mockResolvedValue(FAILED_SPEECH_MODEL);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a concise launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    const status = await screen.findByText("Required Speech model unavailable");
    expect(status.textContent).toBe("Required Speech model unavailable");
    expect(harness.agent.plan).toHaveBeenCalledOnce();
  });

  it("preserves unresolved old Skills once and blocks Start until actual reselection", async () => {
    const harness = createWorkspaceApi(FAILED_WITH_RETIRED_SKILL);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    expect(await screen.findByText("原技能选择已保留，请重新选择知识或技能参考。"))
      .toBeDefined();
    await pasteDraft(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Create a concise launch video.",
    );
    const create = screen.getByRole("button", { name: "Start" });
    expect(create).toHaveProperty("disabled", true);

    await user.click(screen.getByRole("button", {name:"Add skill"}));
    await user.click(await screen.findByRole("checkbox",{name:/Brand tone/}));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    harness.emit(agentSessionViewSchema.parse({
      ...FAILED_WITH_RETIRED_SKILL,
      revision: 3,
      updated_at: "2026-08-05T09:01:00.000Z",
    }), 1);
    expect(screen.queryByText("retired-skill · 3.0.0 · Unavailable")).toBeNull();
    expect(create).toHaveProperty("disabled", false);
  });

  it("keeps an applied render style as overridable Agent defaults when Manual is turned off", async () => {
    const harness = createWorkspaceApi();
    vi.mocked(harness.api.templates.list).mockResolvedValue([STYLE_TEMPLATE]);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        defaultCreationSurface="direct"
        templateEntry={{
          digest: STYLE_TEMPLATE.digest,
          id: STYLE_TEMPLATE.id,
          parameters: { accent: "#20A090" },
          requestId: 1,
          version: STYLE_TEMPLATE.version,
        }}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    const style = await screen.findByRole("combobox", { name: "Rendering style" });
    await waitFor(() => expect(style).toHaveProperty(
      "value",
      JSON.stringify([
        STYLE_TEMPLATE.id,
        STYLE_TEMPLATE.version,
        STYLE_TEMPLATE.digest,
      ]),
    ));
    await user.type(screen.getByRole("textbox", { name: "Script" }), "Launch in one beat.");
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Autumn launch");
    const scenes = screen.getByRole("spinbutton", { name: "Scenes" });
    await user.clear(scenes);
    await user.type(scenes, "7");

    const manual = screen.getByRole("switch", { name: "Manual parameters" });
    await user.click(manual);
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    await waitFor(() => expect(manual.getAttribute("aria-checked")).toBe("false"));
    await pasteDraft(goal, "Plan a concise launch video.");
    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          constraints: {
            task_creation_defaults: expect.objectContaining({
              draft: expect.objectContaining({
                kind: "script",
                n_scenes: 7,
                text: "Launch in one beat.",
                title: "Autumn launch",
              }),
              render_style: {
                parameters: { accent: "#20A090" },
                template: {
                  digest: STYLE_TEMPLATE.digest,
                  id: STYLE_TEMPLATE.id,
                  version: STYLE_TEMPLATE.version,
                },
              },
              schema_version: 1,
            }),
          },
        }),
      }),
    ));
  });

  it("clears stale Agent defaults when the Manual form becomes invalid", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        defaultCreationSurface="direct"
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    const maximum = await screen.findByRole("spinbutton", {
      name: "Maximum prompt words",
    });
    await user.clear(maximum);
    await user.type(maximum, "20");
    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    await pasteDraft(goal, "Plan without stale form preferences.");
    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ constraints: {} }),
      }),
    ));
  });

  it.each([
    ["Assets", "Direction", "Highlight the material details.", "assets", "intent"],
    ["Avatar", "Narration", "Introduce the new collection.", "avatar", "script"],
    ["Motion", "Motion prompt", "Push in slowly.", "motion", "prompt"],
    ["Transfer", "Action prompt", "Follow the reference movement.", "transfer", "prompt"],
    ["Batch", "Topics", "Topic one\nTopic two", "batch", "topics"],
  ] as const)(
    "passes the current %s Manual form values to Agent planning",
    async (source, field, value, kind, property) => {
      const harness = createWorkspaceApi();
      const user = userEvent.setup();
      render(
        <TaskWorkspace
          agentWorkspace={{ display_title: "New task", output_policy: "global" }}
          api={harness.api}
          defaultCreationSurface="direct"
          utilityReady
          workflowCatalogRevision={0}
        />,
      );

      await user.click(screen.getByRole("button", { name: source }));
      await user.type(await screen.findByRole("textbox", { name: field }), value);
      await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
      const goal = await screen.findByRole("textbox", {
        name: "Describe what you want to create",
      });
      await pasteDraft(goal, `Plan from ${source} defaults.`);
      await waitFor(() => expect(screen.getByRole("button", { name: "Start" }))
        .not.toHaveProperty("disabled", true));
      await user.click(screen.getByRole("button", { name: "Start" }));

      await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            constraints: {
              task_creation_defaults: expect.objectContaining({
                draft: expect.objectContaining({ kind, [property]: value }),
                schema_version: 1,
              }),
            },
          }),
        }),
      ));
    },
  );

  it("plans with local context and approves into the existing task activity", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    const { container, unmount } = render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    const manualParameters = screen.getByRole("switch", { name: "Manual parameters" });
    expect(manualParameters.getAttribute("aria-checked")).toBe("true");
    await user.click(manualParameters);
    expect(manualParameters.getAttribute("aria-checked")).toBe("false");
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    await pasteDraft(goal, "Create a concise launch video.");
    await user.click(screen.getByRole("button", { name: "Add context" }));
    const attachments = await screen.findByRole("group", { name: "Added context" });
    expect(within(attachments).getByText("brief.md")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Add skill" }));
    await user.click(await screen.findByRole("checkbox", { name: /Brand tone/ }));
    expect(await within(attachments).findByText(/Brand tone/)).toBeDefined();
    expect(container.textContent).not.toContain("/tmp/");

    await waitFor(() => expect(screen.getByRole("button", { name: "Start" }))
      .not.toHaveProperty("disabled", true));
    expect(screen.queryByRole("button", { name: "Generate plan" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" })).toBeDefined();
    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a concise launch video.");
    expect(screen.getByRole("dialog").contains(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }))).toBe(true);
    expect(screen.getByText("Generate the script.")).toBeDefined();
    expect(screen.getByText("Production — Reviewed provider — Text model"))
      .toBeDefined();
    expect(screen.getByText(PROFILE_ID)).toBeDefined();
    expect(screen.getByText("brief.md", { selector: ".agent-citation-label" })).toBeDefined();
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryByText(/chat history/iu)).toBeNull();
    expect(container.querySelectorAll(".task-card .task-card")).toHaveLength(0);
    expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        context_scopes: [
          { id: "global", kind: "user" },
        ],
        capability_requirements: [],
        goal: "Create a concise launch video.",
        source_guidance:{knowledge:[resourceDescriptor("brief","knowledge","brief.md",0).ref],context_attachments:[resourceDescriptor("brief","knowledge","brief.md",0).ref],skills:[resourceDescriptor().ref]},
      }),
      workspace: { display_title: "新任务", output_policy: "global" },
    }));

    openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revise" }));
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a concise launch video.");
    await waitFor(() => expect(document.activeElement).toBe(goal));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" }))
      .not.toHaveProperty("disabled", true));
    await user.click(screen.getByRole("button", { name: "Start" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" })).toBeDefined();
    expect(within(conversation).getAllByRole("button", { name: "View Plan review" }))
      .toHaveLength(2);
    openPlanDetails(); expect(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Approve and run" }))
      .toHaveLength(1);

    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }));
    await waitFor(() => expect(harness.taskSubscribe).toHaveBeenCalledWith(
      "task_agent_started",
      expect.any(Function),
    ));
    expect(harness.agent.approveAndStart).toHaveBeenCalledWith(expect.objectContaining({
      agent_session_id: SESSION_ID,
      budget: BUDGET,
      bundle_digest: AWAITING.plan?.bundle_digest,
      context_digest: AWAITING.plan?.context_digest,
      decision: "approved",
      owner_token: OWNER_TOKEN,
      plan_id: AWAITING.plan?.plan_id,
    }));
    expect(screen.getByLabelText("Task activity")).toBeDefined();
    expect(conversation.contains(screen.getByLabelText("Task activity"))).toBe(true);
    expect(container.querySelector(".agent-planning-workspace + .task-activity-card"))
      .toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Stop" }));
    expect(harness.taskCancel).toHaveBeenCalledWith("task_agent_started");

    unmount();
    expect(harness.disposeAgent).toHaveBeenCalledTimes(1);
  });

  it("keeps a Batch-named typed method as guidance without granting batch capability", async () => {
    const harness = createWorkspaceApi();
    Object.assign(harness.api.taskResources,taskResourceApi([resourceDescriptor("batch","skill","Batch",0)]));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a deterministic launch series.",
    );
    await user.click(screen.getByRole("button", { name: "Add skill" }));
    await user.click(await screen.findByRole("checkbox", { name: /Batch/ }));
    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        capability_requirements: [],
        source_guidance:{knowledge:[],skills:[resourceDescriptor("batch","skill","Batch",0).ref]},
      }),
    })));
  });

  it("routes an Agent Batch into Batch progress and cancellation ownership", async () => {
    const harness = createWorkspaceApi();
    harness.agent.plan.mockResolvedValue(BATCH_AWAITING);
    harness.agent.approveAndStart.mockResolvedValue(BATCH_STARTED);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create two batch videos.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }));

    await waitFor(() => expect(harness.batchSubscribe).toHaveBeenCalledWith(
      "task_agent_batch_started",
      expect.any(Function),
    ));
    expect(harness.taskSubscribe).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Batch activity")).toBeDefined();
    expect(screen.getByRole("log", { name: "Agent conversation" }).contains(
      screen.getByLabelText("Batch activity"),
    )).toBe(true);
    expect(screen.getByText("first")).toBeDefined();
    expect(screen.getByText("second")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Cancel batch" })).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Stop" }));
    expect(harness.batchCancel).toHaveBeenCalledWith("task_agent_batch_started");

    harness.emitBatch({
      active_index: null,
      batch_id: "task_agent_batch_started",
      completed: 2,
      items: [
        { index: 0, status: "succeeded", task_id: "task_batch_child_first" },
        { index: 1, status: "succeeded", task_id: "task_batch_child_second" },
      ],
      phase: "completed",
      schema_version: 1,
      total: 2,
    });

    expect(document.querySelector(".batch-activity--completed")).not.toBeNull();
    expect(screen.getByText("first")).toBeDefined();
    expect(screen.getByText("second")).toBeDefined();
  });

  it("keeps Stop and Resume available while an owned Agent task is interrupted", async () => {
    const harness = createWorkspaceApi(STARTED);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await waitFor(() => expect(harness.taskSubscribe).toHaveBeenCalledWith(
      "task_agent_started",
      expect.any(Function),
    ));
    harness.emitTask({
      action: "Utility interrupted",
      event_type: "interrupted",
      progress: 0.25,
    });

    expect(await screen.findByRole("button", { name: "Stop" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Resume task" }));
    expect(harness.taskResume).toHaveBeenCalledWith("task_agent_started");
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop" }))
      .not.toHaveProperty("disabled", true));
  });

  it("recovers an awaiting plan and returns keyboard focus to the goal on revise", async () => {
    const harness = createWorkspaceApi(AWAITING);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" })).toBeDefined();
    openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revise" }));
    const goal = screen.getByRole("textbox", { name: "Describe what you want to create" });
    await waitFor(() => expect(document.activeElement).toBe(goal));
    expect(screen.queryByRole("button", { name: "Approve and run" })).toBeNull();
  });

  it("offers Stop for recovered active sessions after initial loading completes", async () => {
    for (const [session, status] of [
      [ASSEMBLING, "Assembling context"],
      [PLANNING, "Planning"],
      [STARTING, "Starting task"],
    ] as const) {
      const harness = createWorkspaceApi(session);
      const view = render(
        <TaskWorkspace
          agentWorkspace={{ display_title: "New task", output_policy: "global" }}
          api={harness.api}
          utilityReady
          workflowCatalogRevision={0}
        />,
      );

      await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(status));
      expect(await screen.findByRole("button", { name: "Stop" }))
        .not.toHaveProperty("disabled", true);
      expect(harness.agent.plan).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("opens the same episode assembly ranges and source counts as CLI status",async()=>{
    const session:AgentSessionViewV1={...AWAITING,plan:{...AWAITING.plan!,episode_plans:[{
      episode_id:"EP-01",frames:6120,fps:{numerator:24,denominator:1},estimated_clock:false,
      sources:3,visual_inputs:3,audio_inputs:3,planes:0,speech_calls:0,native_shots:["a","b","c"],reused_shots:["a"],
      reasons:["clock"],premix:[3],seams:[{frame:4080,from:"b",to:"c",scene_break:true}],
      video:[{start_frame:0,end_frame:4080,clip_ids:["a","b"],visual_inputs:2,planes:0},
             {start_frame:4080,end_frame:6120,clip_ids:["c"],visual_inputs:1,planes:0}]
    }]}};
    const harness=createWorkspaceApi(session);
    render(<TaskWorkspace agentWorkspace={{display_title:"Test",output_policy:"global"}} api={harness.api} utilityReady workflowCatalogRevision={0}/>);
    await userEvent.setup().click(screen.getByRole("switch",{name:"Manual parameters"}));
    await screen.findAllByRole("button",{name:"View Plan review"});
    openPlanDetails();
    const dialog=within(screen.getByRole("dialog"));
    expect(dialog.getByText(/EP-01/)).toBeDefined();
    expect(dialog.getByText(/4080–6119/)).toBeDefined();
    expect(dialog.getByText(/3 sources/)).toBeDefined();
  });

  it("shows the frozen exact profile and blocks approval when the catalog drifts", async () => {
    const harness = createWorkspaceApi(AWAITING);
    const alternateProfileId = "provider_profile_01j00000000000000000000001";
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          alias: "Replacement",
          profile_id: alternateProfileId,
        }],
      },
      session: AWAITING,
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await screen.findAllByRole("button",{name:"View Plan review"}); openPlanDetails(); expect(await screen.findByText("Exact provider profile unavailable"))
      .toBeDefined();
    expect(screen.getByText(PROFILE_ID)).toBeDefined();
    openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }))
      .toHaveProperty("disabled", true);
  });

  it("revalidates a reviewed plan after Utility restarts", async () => {
    const harness = createWorkspaceApi(AWAITING);
    const user = userEvent.setup();
    const view = render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }))
      .toBeDefined();
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          alias: "Replacement",
          profile_id: "provider_profile_01j00000000000000000000001",
        }],
      },
      session: AWAITING,
    }));

    view.rerender(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady={false}
        workflowCatalogRevision={0}
      />,
    );
    view.rerender(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await screen.findAllByRole("button",{name:"View Plan review"}); openPlanDetails(); expect(await screen.findByText("Exact provider profile unavailable"))
      .toBeDefined();
    openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" }))
      .toHaveProperty("disabled", true);
    expect(harness.agent.current.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("renders a reviewed slash-delimited model identity from the safe catalog", async () => {
    const modelId = "org/model-name";
    const session = agentSessionViewSchema.parse({
      ...AWAITING,
      plan: {
        ...AWAITING.plan,
        capability_selections: [{
          ...AWAITING.plan?.capability_selections[0],
          model_id: modelId,
        }],
      },
    });
    const harness = createWorkspaceApi(session);
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          model_display_name: modelId,
          model_id: modelId,
        }],
      },
      session,
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await screen.findAllByRole("button",{name:"View Plan review"}); openPlanDetails(); expect(await screen.findByText(
      "Production — Reviewed provider — org/model-name",
    )).toBeDefined();
    expect(screen.queryByText("Exact provider profile unavailable")).toBeNull();
  });

  it("keeps Manual usable when Agent planning is unavailable", async () => {
    const harness = createWorkspaceApi();
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: { available: false, reason: "provider_unavailable" },
      session: null,
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    const manualParameters = screen.getByRole("switch", { name: "Manual parameters" });
    await user.click(manualParameters);
    const unavailable = await screen.findByText("Agent planning unavailable");
    expect(unavailable.closest(".agent-planning-actions")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
    await user.click(manualParameters);
    expect(screen.getByRole("group", { name: "Source type" })).toBeDefined();
  });

  it("keeps provider-managed Harness configuration out of each task request", async () => {
    const harness = createWorkspaceApi();
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          managed_tools: [
            "code_interpreter",
            "web_extractor",
            "web_search",
          ],
          model_display_name: "qwen3.7-max",
          model_id: "qwen3.7-max",
          provider_display_name: "Alibaba Cloud Model Studio Token Plan Personal",
          provider_id: "aliyun-token-plan",
        }],
        planning_default: {
          model_id: "qwen3.7-max",
          profile_id: PROFILE_ID,
          provider_id: "aliyun-token-plan",
        },
      },
      session: null,
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    expect(screen.queryByRole("group", {
      name: "Provider-managed Harness tools",
    })).toBeNull();
    await pasteDraft(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Research and plan a concise launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));

    expect(harness.agent.plan).toHaveBeenCalledOnce();
    const submitted = (harness.agent.plan.mock.calls as unknown as Array<[
      { readonly request: unknown },
    ]>)[0]?.[0];
    expect(submitted?.request)
      .not.toHaveProperty("managed_tools");
  });

  it("allows Automatic planning when no planning default exists", async () => {
    const harness = createWorkspaceApi();
    harness.agent.current.mockImplementation(async () => harness.currentValue({
      availability: {
        available: true,
        capability_defaults: {},
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          managed_tools: ["web_search"],
          model_display_name: "Default planning model",
          model_id: "default-planning-model",
          provider_id: "default-planning-provider",
        }, {
          ...CAPABILITY_CATALOG[0],
          managed_tools: ["code_interpreter"],
          model_display_name: "Explicit planning model",
          model_id: "explicit-planning-model",
          provider_id: "explicit-planning-provider",
        }],
      },
      session: null,
    }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await user.click(await screen.findByRole("button", { name: "Model settings" }));
    const planning = screen.getByRole("combobox", { name: /Planning/ });
    await pasteDraft(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Create a concise launch video.",
    );
    expect(planning).toHaveProperty("value", "__automatic__");
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false);
    const explicit = within(planning).getByRole("option", { name: "Explicit planning model" });
    await user.selectOptions(planning, explicit.getAttribute("value")!);
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false);
    expect(screen.queryByRole("checkbox", { name: "Code interpreter" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        model_overrides: {
          planning: {
            model_id: "explicit-planning-model",
            profile_id: PROFILE_ID,
            provider_id: "explicit-planning-provider",
          },
          schema_version: 2,
        },
      }),
    }));
    const submitted = (harness.agent.plan.mock.calls as unknown as Array<[
      { readonly request: unknown },
    ]>)[0]?.[0];
    expect(submitted?.request)
      .not.toHaveProperty("managed_tools");

    openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revise" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" }))
      .not.toHaveProperty("disabled", true));
    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(harness.agent.plan).toHaveBeenLastCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        model_overrides: {
          planning: {
            model_id: "explicit-planning-model",
            profile_id: PROFILE_ID,
            provider_id: "explicit-planning-provider",
          },
          schema_version: 2,
        },
      }),
    }));
  });

  it("disables Start when an explicit execution model becomes stale", async () => {
    const speechEntry = {
      ...CAPABILITY_CATALOG[0],
      capabilities: ["speech"],
      model_display_name: "Speech model",
      model_id: "speech-model",
    } as const;
    const initialAvailability = {
      available: true,
      capability_defaults: {},
      capability_catalog: [...CAPABILITY_CATALOG, speechEntry],
      planning_default: {
        model_id: "text-model",
        profile_id: PROFILE_ID,
        provider_id: "reviewed-provider",
      },
    } as const;
    const staleAvailability = {
      ...initialAvailability,
      capability_catalog: CAPABILITY_CATALOG,
    } as const;
    const harness = createWorkspaceApi();
    harness.agent.current
      .mockResolvedValueOnce(harness.currentValue({ availability: initialAvailability, session: null }))
      .mockImplementation(async () => harness.currentValue({ availability: staleAvailability, session: AWAITING }));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await user.click(await screen.findByRole("button", { name: "Model settings" }));
    const speech = screen.getByRole("combobox", { name: "Speech" });
    const speechOption = within(speech).getByRole("option", { name: "Speech model" });
    await user.selectOptions(speech, speechOption.getAttribute("value")!);
    await pasteDraft(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Create a concise launch video.",
    );
    expect(screen.getByRole("button", { name: "Start" })).not.toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(harness.agent.current.mock.calls.length).toBeGreaterThan(1));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revise" }));
    harness.emit(REJECTED, 2);

    expect(await screen.findByText("Selected model is unavailable")).toBeDefined();
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
  });

  it("rejects a reviewed plan through the owned session binding", async () => {
    const harness = createWorkspaceApi(AWAITING);
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reject" }));

    expect(harness.agent.reject).toHaveBeenCalledWith({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
      reason: "Rejected in plan review.",
    });
  });

  it("lets cancellation supersede an in-flight planning request", async () => {
    const harness = createWorkspaceApi();
    harness.agent.plan.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "新任务", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a short product video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    harness.emit(PLANNING, 1);
    await user.click(await screen.findByRole("button", { name: "Stop" }));

    expect(harness.agent.cancel).toHaveBeenCalledWith({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
    });
  });

  it("keeps a newer fresh-session claim when a cancelled planning promise settles late", async () => {
    const harness = createWorkspaceApi();
    let resolveFirst!: (session: AgentSessionViewV1) => void;
    harness.agent.plan
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFirst = resolve;
      }))
      .mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        recoverAgentSession={false}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a short product video.",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    harness.emit(PLANNING, 1);
    await user.click(await screen.findByRole("button", { name: "Stop" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Start" }))
      .toHaveProperty("disabled", false));
    await user.click(screen.getByRole("button", { name: "Start" }));
    await act(async () => resolveFirst(PLANNING));
    harness.emit(PLANNING_SECOND, 1);

    expect(await screen.findByRole("button", { name: "Stop" })).toBeDefined();
  });

  it("accepts an exact 256 KiB UTF-8 goal without a normal-use byte counter", async () => {
    const harness = createWorkspaceApi();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    const exactGoal = "你".repeat(Math.floor(MAX_AGENT_GOAL_BYTES / 3)) + "a";
    await pasteDraft(goal, exactGoal);

    expect(goal.textContent).toBe(exactGoal);
    expect(goal.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/bytes$/iu)).toBeNull();
    expect(screen.queryByText("Goal is too long")).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false);
  });

  it("keeps a UTF-8 plus-one goal intact while disabling Start with one inline error", async () => {
    const harness = createWorkspaceApi();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    const oversizedGoal = "你".repeat(Math.floor(MAX_AGENT_GOAL_BYTES / 3)) + "ab";
    await pasteDraft(goal, oversizedGoal);

    expect(goal.textContent).toBe(oversizedGoal);
    expect(screen.getByText("Goal is too long").getAttribute("role")).toBe("alert");
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
  });

  it("counts whitespace toward the raw goal byte limit", async () => {
    const harness = createWorkspaceApi();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    const whitespaceOverflow = `${" ".repeat(MAX_AGENT_GOAL_BYTES)}goal`;
    await pasteDraft(goal, whitespaceOverflow);

    expect(goal.textContent).toBe(whitespaceOverflow);
    expect(screen.getByText("Goal is too long")).toBeDefined();
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
  });

  it("submits the goal without trimming surrounding whitespace", async () => {
    const harness = createWorkspaceApi();
    const user = userEvent.setup();
    render(
      <TaskWorkspace
        agentWorkspace={{ display_title: "New task", output_policy: "global" }}
        api={harness.api}
        utilityReady
        workflowCatalogRevision={0}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
    const goal = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    const rawGoal = "  Create a concise launch video.  ";
    await pasteDraft(goal, rawGoal);
    await user.click(screen.getByRole("button", { name: "Start" }));

    expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ goal: rawGoal }),
    }));
  });
});


it("known original provider refusal reveals the existing Start action for an explicit corrected planning request", async () => {
  const harness = createWorkspaceApi();
  const owner = { owner_id: "original", owner_token: "a".repeat(64) };
  const failed = agentSessionViewSchema.parse({ agent_session_id: SESSION_ID, owner_token: OWNER_TOKEN,
    schema_version: 1, revision: 1, created_at: NOW, updated_at: NOW, status: "failed",
    error: { code: "unavailable", retryable: true, diagnostic: { schema_version: 1,
      stage: "context_assembly", reason: "agent_unavailable" } } });
  let current: AgentSessionViewV1 | null = null;
  let selection: ReturnType<typeof schemaPlanningSelectionFixture> | undefined;
  harness.agent.current.mockImplementation(async () => ({
    session: current,
    planning_recovery: { owner, imports: [], plans: selection ? [{ plan_operation_id: selection.plan_operation_id,
      status: "admitted", selection }] : [] },
    planning_states: selection ? [{ owner_id: owner.owner_id, plan_operation_id: selection.plan_operation_id,
      status: "available", session: failed }] : [],
    availability: { available: true, capability_defaults: {}, capability_catalog: CAPABILITY_CATALOG },
  }));
  harness.agent.plan.mockImplementationOnce(async submitted => {
    selection = schemaPlanningSelectionFixture({ schema_version: 1, kind: "agent_plan",
      plan_operation_id: submitted.planning!.plan_operation_id, request: submitted.request,
      workspace: submitted.workspace });
    const { selection_digest: _digest, ...unsigned } = { ...selection, owner_id: owner.owner_id };
    selection = { ...unsigned, selection_digest: createHash("sha256").update(canonicalCreationValue(unsigned)).digest("hex") };
    current = failed;
    return failed;
  });
  render(<TaskWorkspace agentWorkspace={{ display_title: "New task", output_policy: "global" }}
    api={harness.api} utilityReady workflowCatalogRevision={0} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("switch", { name: "Manual parameters" }));
  const goal = await screen.findByRole("textbox", { name: "Describe what you want to create" });
  await pasteDraft(goal, "Create the original film.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false));
  await user.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false));
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  // Corrected settings are represented by current readonly availability; retry submits the same goal under a new ID.
  expect(goal.textContent).toBe("Create the original film.");
  await user.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(harness.agent.plan).toHaveBeenCalledTimes(2));
  expect(harness.agent.plan.mock.calls[0]![0].planning?.plan_operation_id)
    .not.toBe(harness.agent.plan.mock.calls[1]![0].planning?.plan_operation_id);
  await screen.findAllByRole("button", {name:"View Plan review"}); openPlanDetails(); expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and run" })).toBeDefined();
});
