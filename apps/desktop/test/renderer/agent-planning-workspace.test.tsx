// @vitest-environment happy-dom

import {
  agentDocumentViewSchema,
  agentSessionViewSchema,
  type AgentSessionViewV1,
} from "@onepix/contracts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { scopedOnePixApi } from "../../src/renderer/src/features/tasks/NewTaskWorkspace.js";
import { TaskWorkspace } from "../../src/renderer/src/features/tasks/TaskWorkspace.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"c".repeat(64)}`;
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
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
const STARTED = agentSessionViewSchema.parse({
  ...AWAITING,
  pipeline_task_id: "task_agent_started",
  revision: 3,
  status: "started",
});
const DOCUMENT = agentDocumentViewSchema.parse({
  display_label: "brief.md",
  document_id: "doc-one",
  scope: { id: "local", kind: "user" },
  source_sha256: "1".repeat(64),
});

function createWorkspaceApi(currentSession: AgentSessionViewV1 | null = null) {
  const disposeAgent = vi.fn();
  const taskSubscribe = vi.fn(() => vi.fn());
  let agentListener: Parameters<OnePixApi["agent"]["subscribe"]>[0] | undefined;
  const agent = {
    approveAndStart: vi.fn(async () => STARTED),
    cancel: vi.fn(async () => ({ ...AWAITING, status: "cancelled" } as AgentSessionViewV1)),
    current: vi.fn<OnePixApi["agent"]["current"]>(async () => ({
      availability: {
        available: true,
        capability_catalog: CAPABILITY_CATALOG,
        provider_profile_id: PROFILE_ID,
      } as const,
      session: currentSession,
    })),
    importDocument: vi.fn(async () => DOCUMENT),
    plan: vi.fn(async () => AWAITING),
    reject: vi.fn(async () => ({ ...AWAITING, status: "rejected" } as AgentSessionViewV1)),
    removeDocument: vi.fn(async () => undefined),
    subscribe: vi.fn((listener) => {
      agentListener = listener;
      return disposeAgent;
    }),
  } satisfies OnePixApi["agent"];
  const api = {
    agent,
    batch: {
      cancel: vi.fn(),
      start: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
    },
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
      cancel: async (taskId: string) => ({ task_id: taskId }),
      prepare: async () => ({ task_id: "task_agent_prepare" }),
      resume: async (taskId: string) => ({ task_id: taskId }),
      start: async (taskId: string) => ({ task_id: taskId }),
      subscribe: taskSubscribe,
    },
    templates: { list: vi.fn(async () => []) },
  } as unknown as OnePixApi;
  return {
    agent,
    api: scopedOnePixApi(api, {
      display_title: "新任务",
      output_policy: "global",
    }),
    disposeAgent,
    emit(session: AgentSessionViewV1, sequence: number) {
      act(() => agentListener?.({ schema_version: 1, sequence, session, timestamp: NOW }));
    },
    taskSubscribe,
  };
}

afterEach(() => cleanup());

describe("inline Agent planning workspace", () => {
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
    await user.type(goal, "Plan a concise launch video.");
    await user.click(screen.getByRole("button", { name: "Plan" }));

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
    await user.type(goal, "Plan without stale form preferences.");
    await user.click(screen.getByRole("button", { name: "Plan" }));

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
      await user.type(goal, `Plan from ${source} defaults.`);
      await waitFor(() => expect(screen.getByRole("button", { name: "Plan" }))
        .not.toHaveProperty("disabled", true));
      await user.click(screen.getByRole("button", { name: "Plan" }));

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
    await user.type(goal, "Create a concise launch video.");
    await user.click(screen.getByRole("button", { name: "Add context" }));
    expect(await screen.findByText("brief.md")).toBeDefined();
    expect(container.textContent).not.toContain("/tmp/");

    await user.click(screen.getByRole("button", { name: "Plan" }));
    expect(await screen.findByRole("button", { name: "Approve and run" })).toBeDefined();
    const conversation = screen.getByRole("log", { name: "Agent conversation" });
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a concise launch video.");
    expect(within(conversation).getByRole("article", { name: "Agent" }).contains(
      screen.getByRole("button", { name: "Approve and run" }),
    )).toBe(true);
    expect(screen.getByText("Generate the script.")).toBeDefined();
    expect(screen.getByText("Production — Reviewed provider — Text model"))
      .toBeDefined();
    expect(screen.getByText(PROFILE_ID)).toBeDefined();
    expect(screen.getByText("brief.md", { selector: ".agent-citation-label" })).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/chat history/iu)).toBeNull();
    expect(container.querySelectorAll(".task-card .task-card")).toHaveLength(0);
    expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        context_scopes: [
          { id: "global", kind: "user" },
          { id: "local", kind: "user" },
        ],
        goal: "Create a concise launch video.",
      }),
      workspace: { display_title: "新任务", output_policy: "global" },
    }));

    await user.click(screen.getByRole("button", { name: "Revise" }));
    expect(within(conversation).getByRole("article", { name: "You" }).textContent)
      .toContain("Create a concise launch video.");
    expect(document.activeElement).toBe(goal);
    await user.click(screen.getByRole("button", { name: "Plan" }));
    expect(await screen.findByRole("button", { name: "Approve and run" })).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Approve and run" }));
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

    unmount();
    expect(harness.disposeAgent).toHaveBeenCalledTimes(1);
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
    expect(await screen.findByRole("button", { name: "Approve and run" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Revise" }));
    const goal = screen.getByRole("textbox", { name: "Describe what you want to create" });
    expect(document.activeElement).toBe(goal);
    expect(screen.queryByRole("button", { name: "Approve and run" })).toBeNull();
  });

  it("shows the frozen exact profile and blocks approval when the catalog drifts", async () => {
    const harness = createWorkspaceApi(AWAITING);
    const alternateProfileId = "provider_profile_01j00000000000000000000001";
    harness.agent.current.mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          alias: "Replacement",
          profile_id: alternateProfileId,
        }],
        provider_profile_id: alternateProfileId,
      },
      session: AWAITING,
    });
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
    expect(await screen.findByText("Exact provider profile unavailable"))
      .toBeDefined();
    expect(screen.getByText(PROFILE_ID)).toBeDefined();
    expect(screen.getByRole("button", { name: "Approve and run" }))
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
    expect(await screen.findByRole("button", { name: "Approve and run" }))
      .toBeDefined();
    harness.agent.current.mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          alias: "Replacement",
          profile_id: "provider_profile_01j00000000000000000000001",
        }],
        provider_profile_id: "provider_profile_01j00000000000000000000001",
      },
      session: AWAITING,
    });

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

    expect(await screen.findByText("Exact provider profile unavailable"))
      .toBeDefined();
    expect(screen.getByRole("button", { name: "Approve and run" }))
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
    harness.agent.current.mockResolvedValue({
      availability: {
        available: true,
        capability_catalog: [{
          ...CAPABILITY_CATALOG[0],
          model_display_name: modelId,
          model_id: modelId,
        }],
        provider_profile_id: PROFILE_ID,
      },
      session,
    });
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
    expect(await screen.findByText(
      "Production — Reviewed provider — org/model-name",
    )).toBeDefined();
    expect(screen.queryByText("Exact provider profile unavailable")).toBeNull();
  });

  it("keeps Manual usable when Agent planning is unavailable", async () => {
    const harness = createWorkspaceApi();
    harness.agent.current.mockResolvedValue({
      availability: { available: false, reason: "provider_unavailable" },
      session: null,
    });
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
    expect(await screen.findByText("Agent planning unavailable")).toBeDefined();
    expect(screen.getByRole("button", { name: "Plan" })).toHaveProperty("disabled", true);
    await user.click(manualParameters);
    expect(screen.getByRole("group", { name: "Source type" })).toBeDefined();
  });

  it("opts into only the exact planning model's provider-managed Harness tools", async () => {
    const harness = createWorkspaceApi();
    harness.agent.current.mockResolvedValue({
      availability: {
        available: true,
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
        provider_model_id: "qwen3.7-max",
        provider_profile_id: PROFILE_ID,
      },
      session: null,
    });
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
    const tools = await screen.findByRole("group", {
      name: "Provider-managed Harness tools",
    });
    expect(within(tools).getAllByRole("checkbox").every((checkbox) =>
      checkbox.getAttribute("aria-checked") === "false" ||
      !(checkbox as HTMLInputElement).checked
    )).toBe(true);
    expect(screen.getByText(/untrusted data/iu)).toBeDefined();
    await user.click(within(tools).getByRole("checkbox", { name: "Web extractor" }));
    expect(within(tools).getByRole("checkbox", { name: "Web search" }))
      .toHaveProperty("checked", true);
    const budget = screen.getByRole("combobox", { name: "Managed tool call limit" });
    expect(budget).toHaveProperty("value", "1");
    await user.selectOptions(budget, "2");
    await user.type(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Research and plan a concise launch video.",
    );
    await user.click(screen.getByRole("button", { name: "Plan" }));

    expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        managed_tools: {
          max_calls: 2,
          tools: ["web_extractor", "web_search"],
        },
      }),
    }));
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
    await user.click(await screen.findByRole("button", { name: "Reject" }));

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
    await user.type(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a short product video.",
    );
    await user.click(screen.getByRole("button", { name: "Plan" }));
    harness.emit(PLANNING, 1);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(harness.agent.cancel).toHaveBeenCalledWith({
      agent_session_id: SESSION_ID,
      owner_token: OWNER_TOKEN,
    });
  });
});
