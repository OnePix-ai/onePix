// @vitest-environment happy-dom

import { agentSessionViewSchema } from "@onepix/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentPlanReview } from "../../apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.js";
import { enUS, zhCN } from "../../apps/desktop/src/renderer/src/localization/catalogs.js";
import { LocaleProvider } from "../../apps/desktop/src/renderer/src/localization/LocaleProvider.js";

const CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["text"],
  model_display_name: "Text model",
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_display_name: "Reviewed provider",
  provider_id: "reviewed-provider",
}] as const;

const SESSION = agentSessionViewSchema.parse({
  agent_session_id: `agt_${"a".repeat(32)}`,
  created_at: "2026-08-05T09:00:00.000Z",
  owner_token: `agt_owner_${"c".repeat(64)}`,
  plan: {
    approval_points: [],
    budget: {
      max_approval_points: 1,
      max_cost_microunits: 50_000,
      max_time_ms: 60_000,
      max_tool_calls: 8,
    },
    bundle_digest: "d".repeat(64),
    capability_requirements: ["content.generate"],
    capability_selections: [{
      model_id: "text-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
      purpose: "text",
    }],
    citations: [],
    context_digest: "f".repeat(64),
    estimates: {
      approval_points: 0,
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
  updated_at: "2026-08-05T09:00:00.000Z",
});

const ONE_SECOND_SESSION = agentSessionViewSchema.parse({
  ...SESSION,
  plan: {
    ...SESSION.plan,
    estimates: {
      ...SESSION.plan?.estimates,
      time_ms: 1_000,
    },
  },
});

function localizedPlan(
  locale: "en-US" | "zh-CN",
  session = SESSION,
): React.JSX.Element {
  return (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: locale }),
        update: async (settings) => settings,
      }}
      systemLanguages={[locale]}
    >
      <AgentPlanReview
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        session={session}
      />
    </LocaleProvider>
  );
}

afterEach(() => cleanup());

describe("Agent planning layout contract", () => {
  it("uses one primary command without dialogs or nested cards", () => {
    const { container } = render(
      <AgentPlanReview
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
        session={SESSION}
      />,
    );

    expect(screen.getByRole("button", { name: "Approve and run" })).toBeDefined();
    expect(container.querySelectorAll(".agent-plan-review .action-button")).toHaveLength(1);
    expect(container.querySelectorAll(".task-card .task-card")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps English and Chinese catalogs exactly paired", () => {
    expect(Object.keys(enUS).sort()).toEqual(Object.keys(zhCN).sort());
    expect(enUS).toHaveProperty("agent.action.approve", "Approve and run");
    expect(zhCN).toHaveProperty("agent.action.approve", "批准并运行");
  });

  it.each([
    { expected: "20 seconds", locale: "en-US", session: SESSION },
    { expected: "1 second", locale: "en-US", session: ONE_SECOND_SESSION },
    { expected: "20 秒", locale: "zh-CN", session: SESSION },
    { expected: "1 秒", locale: "zh-CN", session: ONE_SECOND_SESSION },
  ] as const)(
    "localizes the $locale plan duration estimate as $expected",
    ({ expected, locale, session }) => {
      render(localizedPlan(locale, session));

      expect(screen.getByText(expected)).toBeDefined();
      expect(screen.queryByText(/^(?:1|20)s$/u)).toBeNull();
    },
  );
});
