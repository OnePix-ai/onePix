import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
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

    const outcome = await research.run({
      context: original,
      expected_model_digest: digest,
      request,
      research_decisions: {
        async decide(turn) {
          expect(turn.task_id).toBe(taskId);
          return decisions[decisionIndex++]!;
        },
      },
      research_connectors: ["exa"],
      validation: { context: original, expected_model_digest: digest, request },
    }, { signal: new AbortController().signal });

    expect(outcome).toMatchObject({ request_count: 3, tool_call_count: 1 });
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
      research_decisions: { async decide() { throw new Error("decision reached"); } },
      research_connectors: ["tavily", "exa"],
      validation: { context: both, expected_model_digest: digest, request },
    }, { signal: new AbortController().signal })).rejects.toThrow("decision reached");
  });
});
