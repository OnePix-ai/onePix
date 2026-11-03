// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { agentSessionViewSchema } from "@onepix/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  it("keeps one primary quick action and opens complete plan details without nested cards", async () => {
    const onApprove = vi.fn(), onReject = vi.fn(), onRevise = vi.fn();
    render(
      <AgentPlanReview
        busy={false}
        capabilityCatalog={CAPABILITY_CATALOG}
        onApprove={onApprove}
        onReject={onReject}
        onRevise={onRevise}
        session={SESSION}
      />,
    );

    const row = screen.getByRole("region", { name: "Plan review" });
    expect(row.querySelectorAll(".action-button")).toHaveLength(1);
    const summary = within(row).getByText("1 steps · Estimated 20 seconds · Ready for approval");
    expect(summary.classList.contains("conversation-detail-summary")).toBe(true);
    expect(summary.getAttribute("title")).toBe(summary.textContent);
    expect(screen.queryByText("Generate the script.")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(within(row).getByRole("button", { name: "Revise" }));
    await userEvent.click(within(row).getByRole("button", { name: "Reject" }));
    await userEvent.click(within(row).getByRole("button", { name: "Approve and run" }));
    expect(onRevise).toHaveBeenCalledOnce();
    expect(onReject).toHaveBeenCalledOnce();
    expect(onApprove).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();

    const view = within(row).getByRole("button", { name: "View Plan review" });
    await userEvent.click(view);
    const dialog = screen.getByRole("dialog", { name: "Plan review" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(within(dialog).getByText("Generate the script.")).toBeDefined();
    expect(within(dialog).getByText("script-to-video")).toBeDefined();
    expect(within(dialog).getByText(/Reviewed provider/)).toBeDefined();
    expect(within(dialog).getByLabelText("Plan estimates")).toBeDefined();
    expect(dialog.querySelectorAll(".action-button")).toHaveLength(1);
    expect(document.querySelectorAll(".task-card .task-card")).toHaveLength(0);

    const css = readFileSync(resolve("apps/desktop/src/renderer/src/app.css"), "utf8");
    const summaryRules = css.match(/\.conversation-detail-row > strong,\s*\.conversation-detail-summary\s*\{([^}]+)\}/u)?.[1];
    expect(summaryRules).toMatch(/white-space:\s*nowrap/u);
    expect(summaryRules).toMatch(/overflow:\s*hidden/u);
    expect(summaryRules).toMatch(/text-overflow:\s*ellipsis/u);
    expect(css).toMatch(/\.conversation-detail-dialog-content\s*\{[^}]*max-height:[^}]*overflow:\s*auto/u);

    await userEvent.click(within(dialog).getByRole("button", { name: "Approve and run" }));
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(onReject).toHaveBeenCalledOnce();
    expect(onRevise).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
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
    async ({ expected, locale, session }) => {
      render(localizedPlan(locale, session));

      await userEvent.click(screen.getByRole("button", {
        name: locale === "zh-CN" ? "查看计划审阅" : "View Plan review",
      }));
      const dialog = screen.getByRole("dialog", { name: locale === "zh-CN" ? "计划审阅" : "Plan review" });
      expect(within(dialog).getByText(expected)).toBeDefined();
      expect(within(dialog).queryByText(/^(?:1|20)s$/u)).toBeNull();
    },
  );
});
