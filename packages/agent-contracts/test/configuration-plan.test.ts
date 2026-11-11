import { describe, expect, test } from "vitest";
import { templateBundleRefSchema } from "@onepix/domain";

import {
  agentConfigurationPlanningRequestSchema,
  configurationCatalogDigest,
  createAgentConfigurationPlan,
  parseAgentConfigurationPlanCandidate,
  verifyAgentConfigurationPlanDigest,
  type AgentConfigurationPlanCandidateV1,
  type AgentConfigurationPlanningRequestV1,
} from "../src/index.js";

const CATALOG_DIGEST = "a".repeat(64);
const STEP_A = `cfgstep_${"1".repeat(32)}`;
const STEP_B = `cfgstep_${"2".repeat(32)}`;

const budget = Object.freeze({
  max_approval_points: 1,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 2,
});
const BUNDLE = templateBundleRefSchema.parse({
  digest: "b".repeat(64),
  id: "onepix.16x9.clean",
  version: "1.0.0",
});
const RENDER_STYLE_INTENT = Object.freeze({
  content_focus: "balanced" as const,
  moods: ["minimal"],
  use_cases: ["launch"],
});
const RENDER_STYLE_SPEC = Object.freeze({
  colors: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF" },
  composition: { density: "balanced" as const, text_align: "left" as const },
  media: { corner_radius_px: 12, fit: "cover" as const, position: "center" as const },
  typography: {
    body_line_height: 1.5,
    body_size_px: 28,
    letter_spacing_em: 0,
    title_line_height: 1.1,
    title_size_px: 72,
    title_weight: 700,
  },
});
const RENDER_STYLE_BUILTIN: AgentConfigurationPlanningRequestV1["catalog"]["render_style_builtins"][number] = {
  bundle: BUNDLE,
  canvas: { dpr: 1 as const, height: 1080, width: 1920 },
  category: "image" as const,
  compatible_inputs: ["image"],
  display_name: "Clean",
  summary: "Minimal composition",
  tags: ["clean"],
  visual_traits: ["minimal"],
};

function candidate(): AgentConfigurationPlanCandidateV1 {
  return {
    budget,
    catalog_digest: CATALOG_DIGEST,
    goal: "Create a render style, then save guidance in the knowledge library.",
    schema_version: 1,
    steps: [
      {
        command: { id: "render-style.create", version: "1.0.0" },
        depends_on: [],
        input: {
          base_bundle: BUNDLE,
          description: "A concise managed render style",
          display_name: "Concise",
          intent: RENDER_STYLE_INTENT,
          spec: RENDER_STYLE_SPEC,
        },
        step_id: STEP_A,
      },
      {
        command: { id: "library.draft-upsert", version: "1.0.0" },
        depends_on: [STEP_A],
        input: {
          record: {
            collection_id: "knowledge.guides",
            content: "Prefer the concise render style.",
            kind: "knowledge-document",
            display_name: "Render style preference",
            scope: "global",
          },
          record_id: "knowledge.template-preference",
        },
        step_id: STEP_B,
      },
    ],
  };
}

function planningRequest(): AgentConfigurationPlanningRequestV1 {
  return {
    agent_session_id: `agt_${"c".repeat(32)}`,
    budget,
    catalog: {
      catalog_digest: CATALOG_DIGEST,
      library_records: [{
        id: "knowledge.existing",
        kind: "knowledge",
        revision: 3,
        status: "active",
        updated_at: "2026-08-20T00:00:00.000Z",
      }],
      query: {
        library_scope: `project_${"a".repeat(26)}`,
        project_id: `project_${"a".repeat(26)}`,
      },
      render_style_builtins: [RENDER_STYLE_BUILTIN],
      render_styles: [],
      schema_version: 1,
    },
    commands: [
      {
        command: { id: "library.draft-upsert", version: "1.0.0" },
        description: "Create or update a draft library record.",
        input_schema: {
          additionalProperties: false,
          properties: { record_id: { type: "string" } },
          required: ["record_id"],
          type: "object",
        },
        side_effect: "local-write",
      },
      {
        command: { id: "render-style.create", version: "1.0.0" },
        description: "Create a managed render style.",
        input_schema: { type: "object" },
        side_effect: "local-write",
      },
    ],
    goal: candidate().goal,
    schema_version: 1,
  };
}

describe("Agent configuration proposal contracts", () => {
  test("accepts only strict bounded snapshots and a unique closed command schema catalog", () => {
    expect(agentConfigurationPlanningRequestSchema.parse(planningRequest())).toEqual(planningRequest());
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      agent_session_id: "configuration-owner",
    })).toThrow();
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      catalog: {
        ...planningRequest().catalog,
        query: { library_scope: "global", project_id: `project_${"a".repeat(26)}` },
      },
    })).toThrow(/scope/iu);
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      catalog: {
        ...planningRequest().catalog,
        query: {
          library_scope: `project_${"a".repeat(26)}`,
          project_id: `project_${"b".repeat(26)}`,
        },
      },
    })).toThrow(/scope/iu);
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      commands: [...planningRequest().commands, planningRequest().commands[0]],
    })).toThrow(/duplicate command/iu);
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      catalog: { ...planningRequest().catalog, unexpected: true },
    })).toThrow();
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      catalog: {
        ...planningRequest().catalog,
        render_style_builtins: Array.from(
          { length: 501 },
          () => planningRequest().catalog.render_style_builtins[0]!,
        ),
      },
    })).toThrow();
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      commands: [{
        ...planningRequest().commands[0],
        command: { id: "library.delete-all", version: "1.0.0" },
      }],
    })).toThrow();
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      commands: [{
        ...planningRequest().commands[0],
        command: { id: "library.draft-upsert", version: "2.0.0" },
      }],
    })).toThrow();
  });

  test("bounds the complete planning request and plan candidate, not only each nested value", () => {
    const commandIds = [
      "render-style.list", "render-style.create", "render-style.update", "render-style.remove",
      "library.read", "library.draft-upsert", "library.change-request",
    ] as const;
    expect(() => agentConfigurationPlanningRequestSchema.parse({
      ...planningRequest(),
      commands: commandIds.map((id) => ({
        command: { id, version: "1.0.0" },
        description: `Plan ${id}.`,
        input_schema: { description: "x".repeat(200_000), type: "object" },
        side_effect: id.endsWith(".list") || id === "library.read" ? "none" : "local-write",
      })),
    })).toThrow(/byte/iu);

    expect(() => parseAgentConfigurationPlanCandidate({
      ...candidate(),
      steps: [0, 1, 2].map((index) => ({
        command: { id: "library.draft-upsert", version: "1.0.0" },
        depends_on: [],
        input: { value: "x".repeat(400_000) },
        step_id: `cfgstep_${String(index + 5).repeat(32)}`,
      })),
    })).toThrow(/byte/iu);
  });

  test("rejects duplicate, unknown, self, and cyclic step dependencies", () => {
    const duplicate = candidate();
    duplicate.steps[1] = { ...duplicate.steps[1]!, step_id: STEP_A };
    expect(() => parseAgentConfigurationPlanCandidate(duplicate)).toThrow(/duplicate step/iu);

    const unknown = candidate();
    unknown.steps[1] = { ...unknown.steps[1]!, depends_on: [`cfgstep_${"f".repeat(32)}`] };
    expect(() => parseAgentConfigurationPlanCandidate(unknown)).toThrow(/unknown dependency/iu);

    const self = candidate();
    self.steps[0] = { ...self.steps[0]!, depends_on: [STEP_A] };
    expect(() => parseAgentConfigurationPlanCandidate(self)).toThrow(/cycle/iu);

    const cycle = candidate();
    cycle.steps[0] = { ...cycle.steps[0]!, depends_on: [STEP_B] };
    expect(() => parseAgentConfigurationPlanCandidate(cycle)).toThrow(/cycle/iu);
  });

  test("canonicalizes set-like ordering and binds every effect-bearing field", async () => {
    const baseline = await createAgentConfigurationPlan(candidate());
    const reordered = candidate();
    reordered.steps.reverse();
    expect((await createAgentConfigurationPlan(reordered)).digest).toBe(baseline.digest);

    const dependencyOrder = candidate();
    dependencyOrder.steps.push({
      command: { id: "render-style.list", version: "1.0.0" },
      depends_on: [STEP_B, STEP_A],
      input: {},
      step_id: `cfgstep_${"3".repeat(32)}`,
    });
    const reversedDependencies = structuredClone(dependencyOrder);
    reversedDependencies.steps[2]!.depends_on.reverse();
    expect((await createAgentConfigurationPlan(dependencyOrder)).digest)
      .toBe((await createAgentConfigurationPlan(reversedDependencies)).digest);

    const mutations: AgentConfigurationPlanCandidateV1[] = [
      { ...candidate(), goal: "A different goal" },
      { ...candidate(), catalog_digest: "c".repeat(64) },
      { ...candidate(), budget: { ...budget, max_tool_calls: 3 } },
      { ...candidate(), steps: candidate().steps.map((step, index) => index === 0 ? { ...step, step_id: `cfgstep_${"4".repeat(32)}` } : { ...step, depends_on: [`cfgstep_${"4".repeat(32)}`] }) },
      { ...candidate(), steps: candidate().steps.map((step, index) => index === 0 ? { ...step, command: { id: "render-style.update", version: "1.0.0" } } : step) },
      { ...candidate(), steps: candidate().steps.map((step, index) => index === 0 ? { ...step, input: { changed: true } } : step) },
      { ...candidate(), steps: candidate().steps.map((step, index) => index === 1 ? { ...step, depends_on: [] } : step) },
    ];
    for (const changed of mutations) {
      expect((await createAgentConfigurationPlan(changed)).digest).not.toBe(baseline.digest);
    }
  });

  test("fails closed when a plan digest is absent, malformed, or no longer matches", async () => {
    const plan = await createAgentConfigurationPlan(candidate());
    await expect(verifyAgentConfigurationPlanDigest(plan)).resolves.toEqual(plan);
    await expect(verifyAgentConfigurationPlanDigest({ ...plan, goal: "tampered" }))
      .rejects.toThrow(/digest/iu);
    await expect(verifyAgentConfigurationPlanDigest({ ...plan, digest: "invalid" }))
      .rejects.toThrow();
  });

  test("binds project and library scope identity into otherwise identical catalog digests", async () => {
    const { catalog_digest: _digest, ...catalog } = planningRequest().catalog;
    const globalDigest = await configurationCatalogDigest({ ...catalog, query: { library_scope: "global" } });
    const projectDigest = await configurationCatalogDigest({
      ...catalog,
      query: {
        library_scope: `project_${"a".repeat(26)}`,
        project_id: `project_${"a".repeat(26)}`,
      },
    });
    expect(projectDigest).not.toBe(globalDigest);
  });
});
