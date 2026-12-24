import { canonicalCreationValue } from "@onepix/application";
import { createHash } from "node:crypto";
import { z } from "zod";
import { ProviderOperationError } from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  AgentPlanningFailure,
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  planningResearchResultSchema,
  type PlanningWorkerDecisionV1,
} from "@onepix/agent-contracts";
import {
  appendPlanningResearchContext,
  appendPlanningResearchContextItems,
  DesktopPlanningResearchPort,
  needsPlanningResearch,
  planningResearchRequested,
} from "../../src/utility/agent/planning-research.js";

const digest = "a".repeat(64);

function context(skillId = "exa-search-connector") {
  return agentContextV2Schema.parse({
    agent_session_id: `agt_${"b".repeat(32)}`,
    allocated_target_artifacts: [{ kind: "video", path: "agent/output.mp4" }],
    available_pipelines: [{ id: "standard", version: "1.0.0" }],
    available_skills: [{ id: skillId, version: "1.0.0" }],
    available_tools: [{
      approval: "always",
      description: "Search admitted public sources.",
      id: "web.search",
      idempotency: "safe",
      input_schema_digest: digest,
      output_schema_digest: digest,
      side_effect: "external-cost",
      version: "1.0.0",
    }],
    capability_catalog: [],
    context_digest: digest,
    context_items: [],
    prompt_digest: digest,
    registry_digest: digest,
    schema_version: 2,
    skill_manifests: [{
      allowed_tools: [{ id: "web.search", version: "1.0.0" }],
      id: skillId,
      input_schema_digest: digest,
      instructions: "Use the admitted connector for public research.",
      output_schema_digest: digest,
      retrieval_scopes: [],
      version: "1.0.0",
    }],
    skill_set_digest: digest,
  });
}

describe("planning research composition", () => {
  it.each([
    ["继续当前作品，沿用已锁定的 reference_artifact。", false],
    ["Continue the current draft with the existing source images.", false],
    ["查询最新公开资料，比较价格。", true],
    ["Research the current prices for a video.", true],
  ] as const)("infers external research from the actual request: %s", (goal, expected) => {
    const request = { goal, capability_requirements: [] };
    expect(planningResearchRequested(request)).toBe(expected);
  });

  it("routes only contexts containing an enabled connector Skill", () => {
    expect(needsPlanningResearch(context())).toBe(true);
    expect(needsPlanningResearch(context("script-to-video"))).toBe(false);
  });

  it("injects bounded external evidence and refreshes the trusted context digest", async () => {
    const original = context();
    const content = { claims: [{ text: "Verified current fact" }] };
    const result = planningResearchResultSchema.parse({
      artifacts: [{
        artifact_id: "research.main",
        content,
        digest: createHash("sha256").update(JSON.stringify(content), "utf8").digest("hex"),
        kind: "research-dossier",
        source_ids: [],
      }],
      request_count: 3,
      schema_version: 1,
      sources: [],
      status: "completed",
      tool_call_count: 1,
    });

    const augmented = await appendPlanningResearchContext(original, result);

    expect(augmented.context_digest).not.toBe(original.context_digest);
    expect(augmented.context_items).toEqual([expect.objectContaining({
      content: expect.stringContaining("Verified current fact"),
      scope: { id: "external-research", kind: "episodic" },
      truncated: false,
    })]);
    const rehydrated = await appendPlanningResearchContextItems(
      original,
      augmented.context_items,
    );
    expect(rehydrated).toEqual(augmented);
  });

  it("adds source citations whose digest matches the structured source context item", async () => {
    const original = context();
    const artifactContent = { claims: [{ source_id: `source_${"c".repeat(16)}`, text: "Fact" }] };
    const result = planningResearchResultSchema.parse({
      artifacts: [{
        artifact_id: "research.main",
        content: artifactContent,
        digest: createHash("sha256").update(JSON.stringify(artifactContent), "utf8").digest("hex"),
        kind: "research-dossier",
        source_ids: [`source_${"c".repeat(16)}`],
      }],
      request_count: 1,
      schema_version: 1,
      sources: [{
        canonical_url: "https://example.com/report",
        content_digest: "d".repeat(64),
        retrieved_at: "2026-09-01T00:00:00.000Z",
        source_id: `source_${"c".repeat(16)}`,
        title: "Current report",
      }],
      status: "completed",
      tool_call_count: 1,
    });

    const augmented = await appendPlanningResearchContext(original, result);
    const source = augmented.context_items.find(({ citation }) => citation !== undefined);
    expect(source).toMatchObject({
      citation: {
        content_digest: source?.content_digest,
        display_label: "Current report",
        document_id: `web.source_${"c".repeat(16)}`,
      },
      truncated: false,
    });
    expect(() => JSON.parse(source?.content ?? "")).not.toThrow();
  });

  it("executes admitted external search before final planning", async () => {
    const original = context();
    const sessionId = original.agent_session_id;
    const taskId = `agtask_${createHash("sha256").update(sessionId, "utf8").digest("hex").slice(0, 32)}`;
    const sourceId = `source_${"c".repeat(16)}`;
    const artifactContent = { claims: [{ source_id: sourceId, text: "Current fact" }] };
    const decisions: PlanningWorkerDecisionV1[] = [
      {
        request: {
          command: { id: "web.search", version: "1.0.0" },
          command_id: `cmd_${"d".repeat(32)}`,
          input: { max_results: 1, query: "current fact", safe_search: "strict", schema_version: 1 },
          schema_version: 1,
          task_id: taskId,
        },
        schema_version: 1,
        type: "command",
      },
      {
        artifact: {
          artifact_id: "research.main",
          content: artifactContent,
          digest: createHash("sha256").update(JSON.stringify(artifactContent), "utf8").digest("hex"),
          kind: "research-dossier",
          source_ids: [sourceId],
        },
        schema_version: 1,
        type: "artifact",
      },
      {
        artifact_ids: ["research.main"],
        schema_version: 1,
        summary: "Research complete.",
        type: "complete",
      },
    ];
    let decisionIndex = 0;
    const research = new DesktopPlanningResearchPort({
      browser: {
        async close() { throw new Error("not used"); },
        async find() { throw new Error("not used"); },
        async follow() { throw new Error("not used"); },
        async open() { throw new Error("not used"); },
        async read() { throw new Error("not used"); },
      },
      search: {
        async search(request) {
          expect(request.query).toBe("current fact");
          return {
            fetched_at: "2026-09-01T00:00:00.000Z",
            page_digest: "e".repeat(64),
            provider_id: "exa",
            query: request.query,
            results: [{
              canonical_url: "https://example.com/current-fact",
              published_at: null,
              result_id: sourceId,
              snippet: "Current fact evidence.",
              title: "Current fact source",
            }],
            schema_version: 1,
          };
        },
      },
    });
    const request = agentPlanRequestV2Schema.parse({
      agent_session_id: sessionId,
      budget: {
        max_approval_points: 1,
        max_cost_microunits: 25_000,
        max_time_ms: 60_000,
        max_tool_calls: 2,
      },
      capability_requirements: ["research.web"],
      constraints: {},
      context_scopes: [],
      goal: "Research the current fact for a video.",
      pipeline: { id: "standard", version: "1.0.0" },
      prompt_version: "1.0.0",
      schema_version: 2,
      skill_set_version: "1.0.0",
      target_artifacts: [{ kind: "video", path: "agent/output.mp4" }],
    });

    let active = true;
    const captured = research.capture(request, ["exa"], {
      assertActive() { if (!active) throw Error("original lease released"); },
      researchDecisions: () => ({
        async decide(turn) {
          expect(turn.task_id).toBe(taskId);
          return decisions[decisionIndex++]!;
        },
      }),
    }, { kind: "global" }, async () => undefined)!;
    const typedContext = agentContextV2Schema.parse({
      ...original,
      available_skills: [...original.available_skills, { id: "public-method", version: "1.0.0" }],
      skill_manifests: [
        ...original.skill_manifests.map(manifest => ({ ...manifest, allowed_tools: [] })),
        { ...original.skill_manifests[0]!, id: "public-method", allowed_tools: [], execution: { allowed_commands: [{ id: "web.search", version: "1.0.0" }], completion_artifact_kinds: ["research-dossier"], max_retries: 0, max_turns: 4, worker_role: "public-research" } },
      ],
      planning_methods: [{
        schema_version: 1, evaluated_phase: "original_planning", role: "method",
        ref: { kind: "skill", id: "public-method", scope: { kind: "global" }, revision: 1, digest },
        bundle_digest: digest, dependencies: [], original_planning_eligibility: { state: "usable", reason: "eligible" },
        owner: { agent_session_id: request.agent_session_id, request_digest: createHash("sha256").update(canonicalCreationValue(request)).digest("hex"), authoritative_goal_digest: digest, budget_digest: createHash("sha256").update(canonicalCreationValue(request.budget)).digest("hex"), model_digest: digest, provider_snapshot_id: "controlled-original-snapshot", grant_digest: digest, research: { policy_digest: captured.policy_digest, commands: captured.commands.snapshot().map(({ id, version }) => ({ id, version })) } },
      }],
    });
    expect(needsPlanningResearch(typedContext)).toBe(true);
    let authorizations = 0;
    const authorize = captured.commands.authorize.bind(captured.commands);
    captured.commands.authorize = (...args) => {
      authorizations += 1;
      return authorize(...args);
    };
    const sealedContext = agentContextV2Schema.parse({
      ...typedContext,
      planning_research_owner: {
        schema_version: 1, evaluated_phase: "original_planning_capture",
        ...typedContext.planning_methods![0]!.owner,
      },
    });
    const prepared = {
      context: sealedContext, expected_model_digest: digest, request,
      research_decisions: captured.decisions, research_connectors: ["exa"] as const,
      validation: { context: sealedContext, expected_model_digest: digest, request },
    };
    const signal = new AbortController().signal;
    const noMethods = agentContextV2Schema.parse({ ...sealedContext, planning_methods: [] });
    const noIntent = agentPlanRequestV2Schema.parse({ ...request, goal: "Make a film", capability_requirements: [] });
    expect(await research.run({ ...prepared, request: noIntent, context: noMethods }, { signal })).toMatchObject({ request_count: 0, tool_call_count: 0 });
    expect(await research.run({ ...prepared, research_decisions: { decide: async () => { throw Error("foreign decisions"); } } }, { signal })).toMatchObject({ request_count: 0, tool_call_count: 0 });
    const zeroBudget = agentPlanRequestV2Schema.parse({ ...request, budget: { ...request.budget, max_tool_calls: 0 } });
    expect(research.capture(zeroBudget, ["exa"], { assertActive() { throw Error("must not retain"); }, researchDecisions() { throw Error("must not capture"); } }, { kind: "global" }, async () => undefined)).toBeUndefined();
    expect(await research.run({ ...prepared, request: zeroBudget }, { signal })).toMatchObject({ request_count: 0, tool_call_count: 0 });
    active = false;
    await expect(research.run(prepared, { signal })).rejects.toThrow("original lease released");
    active = true;
    expect(decisionIndex).toBe(0);
    expect(authorizations).toBe(0);
    const outcome = await research.run({
      context: sealedContext,
      expected_model_digest: digest,
      request,
      research_decisions: captured.decisions,
      research_connectors: ["exa"],
      validation: { context: sealedContext, expected_model_digest: digest, request },
    }, { signal: new AbortController().signal });

    expect(outcome).toMatchObject({ request_count: 3, tool_call_count: 1 });
    expect(authorizations).toBeGreaterThan(0);
    expect(outcome.prepared.context.context_items[0]?.content).toContain("Current fact");
    expect(outcome.prepared.validation.context).toBe(outcome.prepared.context);
  });

  it("rejects a search bridge connector absent from the assembled Skill grant", async () => {
    const original = context("exa-search-connector");
    const research = new DesktopPlanningResearchPort({
      browser: {
        async close() { throw new Error("not used"); },
        async find() { throw new Error("not used"); },
        async follow() { throw new Error("not used"); },
        async open() { throw new Error("not used"); },
        async read() { throw new Error("not used"); },
      },
      search: { async search() { throw new Error("must not search"); } },
    });
    const request = agentPlanRequestV2Schema.parse({
      agent_session_id: original.agent_session_id,
      budget: {
        max_approval_points: 1,
        max_cost_microunits: 25_000,
        max_time_ms: 60_000,
        max_tool_calls: 1,
      },
      capability_requirements: ["research.web"],
      constraints: {},
      context_scopes: [],
      goal: "Research a public source.",
      pipeline: { id: "standard", version: "1.0.0" },
      prompt_version: "1.0.0",
      schema_version: 2,
      skill_set_version: "1.0.0",
      target_artifacts: [{ kind: "video", path: "agent/output.mp4" }],
    });

    await expect(research.run({
      context: original,
      expected_model_digest: digest,
      request,
      research_decisions: { async decide() { throw new Error("must not decide"); } },
      research_connectors: ["tavily"],
      validation: { context: original, expected_model_digest: digest, request },
    }, { signal: new AbortController().signal })).rejects.toThrow("connector grant");
  });

  it("preserves frozen primary order when both connector Skills are granted", async () => {
    const exa = context("exa-search-connector");
    const both = agentContextV2Schema.parse({
      ...exa,
      available_skills: [
        { id: "exa-search-connector", version: "1.0.0" },
        { id: "tavily-search-connector", version: "1.0.0" },
      ],
      skill_manifests: [
        exa.skill_manifests[0]!,
        { ...exa.skill_manifests[0]!, id: "tavily-search-connector" },
      ],
    });
    const request = agentPlanRequestV2Schema.parse({
      agent_session_id: both.agent_session_id,
      budget: {
        max_approval_points: 1,
        max_cost_microunits: 25_000,
        max_time_ms: 60_000,
        max_tool_calls: 1,
      },
      capability_requirements: ["research.web"],
      constraints: {},
      context_scopes: [],
      goal: "Research a public source.",
      pipeline: { id: "standard", version: "1.0.0" },
      prompt_version: "1.0.0",
      schema_version: 2,
      skill_set_version: "1.0.0",
      target_artifacts: [{ kind: "video", path: "agent/output.mp4" }],
    });
    const research = new DesktopPlanningResearchPort({
      browser: {
        async close() { throw new Error("not used"); },
        async find() { throw new Error("not used"); },
        async follow() { throw new Error("not used"); },
        async open() { throw new Error("not used"); },
        async read() { throw new Error("not used"); },
      },
      search: { async search() { throw new Error("must not search"); } },
    });

    await expect(research.run({
      context: both,
      expected_model_digest: digest,
      request,
      research_decisions: research.capture(request, ["tavily", "exa"], {
        assertActive() {},
        researchDecisions: () => ({ async decide() { throw new Error("decision reached"); } }),
      }, { kind: "global" }, async () => undefined)!.decisions,
      research_connectors: ["tavily", "exa"],
      validation: { context: both, expected_model_digest: digest, request },
    }, { signal: new AbortController().signal })).rejects.toThrow("decision reached");
  });
});


it.each(["budget", "cancel", "caller-timeout", "provider-timeout"] as const)(
  "only attributes the research runner's own time limit to the task budget (%s)",
  async mode => {
    const original = context();
    const request = agentPlanRequestV2Schema.parse({
      agent_session_id: original.agent_session_id,
      budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 1 },
      capability_requirements: ["research.web"], constraints: {}, context_scopes: [],
      goal: "Research a public source", pipeline: { id: "standard", version: "1.0.0" },
      prompt_version: "1.0.0", schema_version: 2, skill_set_version: "1.0.0",
      target_artifacts: [{ kind: "video", path: "agent/output.mp4" }],
    });
    const caller = new AbortController();
    const budget = new AbortController();
    const reason = new DOMException("original reason", mode === "cancel" ? "AbortError" : "TimeoutError");
    const records: unknown[] = [];
    const forbidden = async (): Promise<never> => { throw Error("No external work expected"); };
    const research = new DesktopPlanningResearchPort({
      recordFailure: record => records.push(record),
      browser: { open: forbidden, read: forbidden, find: forbidden, follow: forbidden, close: forbidden },
      search: { search: forbidden },
    });
    const capture = research.capture(request, ["exa"], {
      assertActive() {},
      researchDecisions: () => ({
        async decide(_, { signal }) {
          if (mode === "budget") budget.abort(reason);
          if (mode === "cancel" || mode === "caller-timeout") caller.abort(reason);
          signal.throwIfAborted();
          throw reason;
        },
      }),
    }, { kind: "global" }, async () => undefined)!;
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(budget.signal);
    try {
      const error: unknown = await research.run({
        context: original, expected_model_digest: digest, request, research_decisions: capture.decisions,
        research_connectors: ["exa"], validation: { context: original, expected_model_digest: digest, request },
      }, { signal: caller.signal }).catch((failure: unknown) => failure);
      expect(timer).toHaveBeenCalledWith(request.budget.max_time_ms);
      if (mode === "budget") {
        expect(error).toBeInstanceOf(AgentPlanningFailure);
        expect(error).toMatchObject({
          code: "over_budget", retryable: false,
          diagnostic: { schema_version: 1, stage: "model_planning", reason: "task_budget_exhausted" },
        });
        expect(records).toEqual([expect.objectContaining({ kind: "guard", guard: "task_budget_exhausted" })]);
      } else {
        expect(error).toBe(reason);
      }
    } finally {
      timer.mockRestore();
    }
  },
);

it("reports finite research failures while preserving the original error and excluding rejected content", async () => {
 const jwtLikePrivateText = "private_rejected_provider_content";
 const validation = z.object({ request: z.object({ command: z.object({ id: z.string() }).strict() }).strict() }).safeParse({ request: { command: { id: 42, [jwtLikePrivateText]: jwtLikePrivateText } } });
 if (validation.success) throw Error("Expected a malformed decision");
 const provider = new ProviderOperationError({ adapter: { id: "test-provider", version: "1.0.0" }, provider_id: "test-provider", correlation_id: `correlation_${"c".repeat(26)}`, code: "OUTPUT_INVALID", phase: "decode", retryable: false, detail: "provider_output_incomplete" });
 for (const [error, expected] of [
  [provider, { kind: "provider", code: "OUTPUT_INVALID", phase: "decode", retryable: false, detail: "provider_output_incomplete" }],
  [new ProviderOperationError({ ...provider.failure, detail: jwtLikePrivateText }), { kind: "provider", code: "OUTPUT_INVALID", phase: "decode", retryable: false }],
  [validation.error, { kind: "validation", issues: [{ code: "invalid_type", path: ["request", "command", "id"] }, { code: "unrecognized_keys", path: ["request", "command"] }] }],
  [Error(jwtLikePrivateText), { kind: "unexpected", error_type: "Error" }],
 ] as const) {
  const records: unknown[] = [], original = context(), request = agentPlanRequestV2Schema.parse({ agent_session_id: original.agent_session_id, budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 60000, max_tool_calls: 1 }, capability_requirements: ["research.web"], constraints: {}, context_scopes: [], goal: "Research a public source", pipeline: { id: "standard", version: "1.0.0" }, prompt_version: "1.0.0", schema_version: 2, skill_set_version: "1.0.0", target_artifacts: [{ kind: "video", path: "agent/output.mp4" }] });
  const forbidden = async (): Promise<never> => { throw Error("No external tool work in diagnostic regression"); };
  const research = new DesktopPlanningResearchPort({ recordFailure: record => records.push(record), browser: { open: forbidden, read: forbidden, find: forbidden, follow: forbidden, close: forbidden }, search: { search: forbidden } });
  const capture = research.capture(request, ["exa"], { assertActive() {}, researchDecisions: () => ({ decide: async () => { throw error; } }) }, { kind: "global" }, async () => undefined)!;
  const prepared = { context: original, expected_model_digest: digest, request, research_decisions: capture.decisions, research_connectors: ["exa"] as const, validation: { context: original, expected_model_digest: digest, request } };
  await expect(research.run(prepared, { signal: new AbortController().signal })).rejects.toBe(error);
  expect(records).toEqual([{ schema_version: 1, agent_session_id: original.agent_session_id, ...expected }]);
  expect(JSON.stringify(records)).not.toContain(jwtLikePrivateText);
 }
});
