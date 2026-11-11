import { z } from "zod";
import { describe, expect, test } from "vitest";

import {
  configurationCatalogDigest,
  createAgentConfigurationPlan,
  type AgentConfigurationPlanningRequestV1,
  type AgentConfigurationCatalogSnapshotV1,
} from "@onepix/agent-contracts";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleCreateInputSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import {
  libraryChangeRequestToolInputSchema,
  libraryDraftUpsertToolInputSchema,
  libraryReadToolInputSchema,
  renderStyleListToolInputSchema,
} from "@onepix/tools";
import {
  AgentCapabilityRunner,
  AgentCommandRegistry,
  InMemoryAgentRunStore,
  noopAgentRunSettlement,
  type AgentApprovalGrantV1,
  type AgentCommandDefinition,
  type AgentRunV1,
} from "../src/index.js";

const FIRST = `cfgstep_${"1".repeat(32)}`;
const SECOND = `cfgstep_${"2".repeat(32)}`;
const TIMESTAMP = "2026-08-20T00:00:00.000Z";
const CATALOG = "e0cdfd4efd7419625f4e59260c3f30b666c639ab09b4de2d7d9bea06473a556b";
const REVIEW_BUNDLE = templateBundleRefSchema.parse({
  digest: "b".repeat(64),
  id: "onepix.1080x1920.review",
  version: "1.0.0",
});
type PlanningCatalogBuiltin = AgentConfigurationPlanningRequestV1["catalog"]["render_style_builtins"][number];
type PlanningCatalogRenderStyle = AgentConfigurationPlanningRequestV1["catalog"]["render_styles"][number];

const REVIEW_INTENT: PlanningCatalogRenderStyle["intent"] = {
  ...defaultRenderStyleIntent,
  content_focus: "visual",
  moods: ["warm"],
  use_cases: ["review"],
};
const BUILTIN_REVIEW: PlanningCatalogBuiltin = {
  bundle: REVIEW_BUNDLE,
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  compatible_inputs: ["image"],
  display_name: "Review builtin",
  summary: "Review builtin",
  tags: ["review", "accent:#FF5A36"],
  visual_traits: ["warm", "editorial"],
};
const MANAGED_REVIEW_STYLE = {
  base_bundle: REVIEW_BUNDLE,
  bundle: templateBundleRefSchema.parse({
    digest: "c".repeat(64),
    id: `onepix.1080x1920.user-${"r".repeat(26)}`,
    version: "1.0.4",
  }),
  created_at: TIMESTAMP,
  description: "Review managed style",
  display_name: "Review managed style",
  intent: REVIEW_INTENT,
  render_style_id: `render_style_${"r".repeat(26)}`,
  revision: 4,
  schema_version: 2 as const,
  spec: {
    ...defaultRenderStyleSpec,
    media: {
      ...defaultRenderStyleSpec.media,
      corner_radius_px: 18,
      fit: "contain" as const,
      position: "top" as const,
    },
    typography: {
      ...defaultRenderStyleSpec.typography,
      letter_spacing_em: 0.02,
      title_size_px: 90,
      title_weight: 750,
    },
  },
  updated_at: TIMESTAMP,
};
const MANAGED_REVIEW_SUMMARY: PlanningCatalogRenderStyle = {
  base_bundle: MANAGED_REVIEW_STYLE.base_bundle,
  description: MANAGED_REVIEW_STYLE.description,
  display_name: MANAGED_REVIEW_STYLE.display_name,
  intent: MANAGED_REVIEW_STYLE.intent,
  render_style_id: MANAGED_REVIEW_STYLE.render_style_id,
  revision: MANAGED_REVIEW_STYLE.revision,
  spec: MANAGED_REVIEW_STYLE.spec,
};
const GLOBAL_CATALOG: AgentConfigurationCatalogSnapshotV1 = {
  catalog_digest: CATALOG,
  library_records: [],
  query: { library_scope: "global" },
  render_style_builtins: [],
  render_styles: [],
  schema_version: 1,
};
const CHANGED_CATALOG: AgentConfigurationCatalogSnapshotV1 = {
  ...GLOBAL_CATALOG,
  catalog_digest: "c822a7b8aa8ddd92f13b789d1bdc5b5ccff8f1b500956781a59f628d3a4a7c07",
  query: {
    library_scope: `project_${"a".repeat(26)}`,
    project_id: `project_${"a".repeat(26)}`,
  },
};
const budget = { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 2 };

type Receipt =
  | { readonly record_id: string; readonly revision: number; readonly status: "applied" }
  | { readonly record_id: string; readonly status: "conflict" }
  | { readonly approval_id: string; readonly status: "approval_required" };

function definitions(calls: { id: string; input: unknown; key?: string }[]) {
  const make = (id: string): AgentCommandDefinition<{ value: string }, Receipt> => ({
    approval: "conditional",
    description: `Execute ${id}`,
    async execute(input, context) {
      calls.push({ id, input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { record_id: input.value, revision: 1, status: "applied" };
    },
    id,
    idempotency: "keyed",
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.discriminatedUnion("status", [
      z.object({ record_id: z.string(), revision: z.number().int(), status: z.literal("applied") }).strict(),
      z.object({ record_id: z.string(), status: z.literal("conflict") }).strict(),
    ]),
    sideEffect: "local-write",
    version: "1.0.0",
  });
  const changeRequest: AgentCommandDefinition<z.infer<typeof libraryChangeRequestToolInputSchema>, Receipt> = {
    approval: "conditional",
    description: "Register a library change request.",
    async execute(input, context) {
      calls.push({ id: "library.change-request", input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { approval_id: "approval.library-change", status: "approval_required" };
    },
    id: "library.change-request",
    idempotency: "keyed",
    inputSchema: libraryChangeRequestToolInputSchema,
    outputSchema: z.discriminatedUnion("status", [
      z.object({ approval_id: z.string(), status: z.literal("approval_required") }).strict(),
      z.object({ record_id: z.string(), revision: z.number().int(), status: z.literal("applied") }).strict(),
      z.object({ record_id: z.string(), status: z.literal("conflict") }).strict(),
    ]),
    sideEffect: "local-write",
    version: "1.0.0",
  };
  const draft: AgentCommandDefinition<z.infer<typeof libraryDraftUpsertToolInputSchema>, Receipt> = {
    approval: "conditional",
    description: "Create a bounded Library draft.",
    async execute(input, context) {
      calls.push({ id: "library.draft-upsert", input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { record_id: input.record_id, revision: input.expected_revision ?? 0, status: "applied" };
    },
    id: "library.draft-upsert",
    idempotency: "keyed",
    inputSchema: libraryDraftUpsertToolInputSchema,
    outputSchema: z.discriminatedUnion("status", [
      z.object({ record_id: z.string(), revision: z.number().int(), status: z.literal("applied") }).strict(),
      z.object({ record_id: z.string(), status: z.literal("conflict") }).strict(),
    ]),
    sideEffect: "local-write",
    version: "1.0.0",
  };
  const list: AgentCommandDefinition<Record<string, never>, { builtins: unknown[]; managed: unknown[] }> = {
    approval: "never",
    description: "List render styles.",
    async execute(input) {
      calls.push({ id: "render-style.list", input });
      return { builtins: [], managed: [] };
    },
    id: "render-style.list",
    idempotency: "safe",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ builtins: z.array(z.unknown()), managed: z.array(z.unknown()) }).strict(),
    sideEffect: "none",
    version: "1.0.0",
  };
  return [make("render-style.create"), draft, changeRequest, list] as const;
}

async function plan() {
  return createAgentConfigurationPlan({
    budget,
    catalog_digest: CATALOG,
    goal: "Execute two dependency-ordered configuration writes.",
    schema_version: 1,
    steps: [
      {
        command: { id: "library.draft-upsert", version: "1.0.0" },
        depends_on: [],
        input: {
          record: { content: "First", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "First", scope: "global" },
          record_id: "knowledge.one",
        },
        step_id: FIRST,
      },
      {
        command: { id: "library.draft-upsert", version: "1.0.0" },
        depends_on: [FIRST],
        input: {
          record: { content: "Second", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Second", scope: "global" },
          record_id: "knowledge.two",
        },
        step_id: SECOND,
      },
    ],
  });
}

function approval(digest: string, commands = ["library.draft-upsert"]): AgentApprovalGrantV1 {
  return {
    approval_id: "approval-configuration-runner",
    approved_commands: commands.map((id) => ({ id, version: "1.0.0" as const })),
    budget,
    bundle_digest: digest,
  };
}

function runner(options: {
  catalogSnapshot?: unknown;
  corruptReceipt?: boolean;
  semanticFailure?: boolean;
} = {}) {
  const calls: { id: string; input: unknown; key?: string }[] = [];
  const catalogReads: string[] = [];
  const settledRuns: AgentRunV1[] = [];
  const registered = definitions(calls);
  if (options.corruptReceipt === true) {
    registered[1].execute = async (input, context) => {
      calls.push({ id: registered[1].id, input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { status: "applied" } as never;
    };
  }
  if (options.semanticFailure === true) {
    registered[1].execute = async (input, context) => {
      calls.push({ id: registered[1].id, input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { record_id: input.record_id, status: "conflict" };
    };
  }
  return {
    calls,
    catalogReads,
    settledRuns,
    value: new AgentCapabilityRunner({
      catalog: { async currentSnapshot(expectedDigest) {
        catalogReads.push(expectedDigest);
        return (options.catalogSnapshot ?? GLOBAL_CATALOG) as AgentConfigurationCatalogSnapshotV1;
      } },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry(registered),
      settlement: Object.freeze({ async recordCompletedRun(run: AgentRunV1) { settledRuns.push(run); } }),
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: registered.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    }),
  };
}

describe("AgentCapabilityRunner", () => {
  test("derives the full 7-command fact matrix from one digest-bound catalog snapshot", async () => {
    const projectId = `project_${"p".repeat(26)}`;
    const renderStyleId = `render_style_${"r".repeat(26)}`;
    const withoutDigest: Omit<AgentConfigurationCatalogSnapshotV1, "catalog_digest"> = {
      library_records: [{
        id: "knowledge.review",
        kind: "knowledge" as const,
        revision: 5,
        status: "active" as const,
        updated_at: TIMESTAMP,
      }],
      query: { library_scope: projectId, project_id: projectId },
      render_style_builtins: [BUILTIN_REVIEW],
      render_styles: [{ ...MANAGED_REVIEW_SUMMARY, render_style_id: renderStyleId }],
      schema_version: 1 as const,
    };
    const snapshot: AgentConfigurationCatalogSnapshotV1 = {
      ...withoutDigest,
      catalog_digest: await configurationCatalogDigest(withoutDigest),
    };
    const renderStyleFields = {
      description: "raw render style description",
      display_name: "Review style",
      intent: {
        content_focus: "balanced" as const,
        moods: ["premium"] as const,
        use_cases: ["private-launch"] as const,
      },
      spec: {
        ...defaultRenderStyleSpec,
        colors: { accent: "#AABBCC", ink: "#112233", muted: "#445566", surface: "#FFFFFF" },
        composition: {
          ...defaultRenderStyleSpec.composition,
          density: "compact" as const,
          text_align: "center" as const,
        },
        media: { corner_radius_px: 24, fit: "contain" as const, position: "top" as const },
        typography: {
          ...defaultRenderStyleSpec.typography,
          letter_spacing_em: 0.04,
          title_size_px: 96,
          title_weight: 800,
        },
      },
    };
    const inputs: Readonly<Record<string, unknown>> = {
      "render-style.list": {},
      "render-style.create": { base_bundle: REVIEW_BUNDLE, ...renderStyleFields },
      "render-style.update": { ...renderStyleFields, expected_revision: 4, render_style_id: renderStyleId },
      "render-style.remove": { expected_revision: 4, render_style_id: renderStyleId },
      "library.read": { kind: "knowledge", limit: 10, scope: projectId },
      "library.draft-upsert": {
        record: { content: "raw knowledge content", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Review", scope: projectId },
        record_id: "knowledge.new-review",
      },
      "library.change-request": { expected_revision: 5, operation: "disable", record_id: "knowledge.review" },
    };
    const schemas = {
      "render-style.list": renderStyleListToolInputSchema,
      "render-style.create": renderStyleCreateInputSchema,
      "render-style.update": renderStyleUpdateInputSchema,
      "render-style.remove": renderStyleRemoveInputSchema,
      "library.read": libraryReadToolInputSchema,
      "library.draft-upsert": libraryDraftUpsertToolInputSchema,
      "library.change-request": libraryChangeRequestToolInputSchema,
    } as const;
    const effects: string[] = [];
    const registered = Object.entries(schemas).map(([id, inputSchema]) => ({
      approval: id.endsWith(".list") || id === "library.read" ? "never" as const : "conditional" as const,
      description: `Exercise ${id}`,
      async execute(input: unknown) {
        effects.push(id);
        if (id === "library.change-request") return { approval_id: "approval.review", status: "approval_required" };
        if (id === "library.draft-upsert") return { record_id: "knowledge.new-review", revision: 0, status: "applied" };
        return { input };
      },
      id,
      idempotency: id.endsWith(".list") || id === "library.read" ? "safe" as const : "keyed" as const,
      inputSchema,
      outputSchema: z.unknown(),
      sideEffect: id.endsWith(".list") || id === "library.read" ? "none" as const : "local-write" as const,
      version: "1.0.0" as const,
    })) as readonly AgentCommandDefinition<unknown, unknown>[];
    const matrixBudget = { max_approval_points: 5, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 7 };
    const ids = Object.keys(schemas);
    const frozen = await createAgentConfigurationPlan({
      budget: matrixBudget,
      catalog_digest: snapshot.catalog_digest,
      goal: "Exercise every structural configuration command.",
      schema_version: 1,
      steps: ids.map((id, index) => ({
        command: { id: id as keyof typeof schemas, version: "1.0.0" as const },
        depends_on: [],
        input: inputs[id]!,
        step_id: `cfgstep_${index.toString(16).padStart(32, "0")}`,
      })),
    });
    let settledRun: AgentRunV1 | undefined;
    const value = new AgentCapabilityRunner({
      catalog: {
        async currentSnapshot() { return snapshot; },
      },
      clock: { now: () => TIMESTAMP },
      commands: new AgentCommandRegistry(registered),
      settlement: Object.freeze({ async recordCompletedRun(run: AgentRunV1) { settledRun = run; } }),
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: registered.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    });
    const writes = registered.filter((entry) => entry.sideEffect !== "none").map(({ id, version }) => ({ id, version }));
    const result = await value.executeApproved(frozen, {
      approval_id: "approval-matrix",
      approved_commands: writes,
      budget: matrixBudget,
      bundle_digest: frozen.digest,
    }, { signal: new AbortController().signal });

    expect(result.status).toBe("completed");
    expect(effects).toHaveLength(7);
    expect(settledRun?.request.learning_context.configuration_facts).toEqual([
      { command: "render-style.list" },
      { base_bundle: REVIEW_BUNDLE, command: "render-style.create" },
      { command: "render-style.update", expected_revision: 4, render_style_id: renderStyleId },
      { command: "render-style.remove", expected_revision: 4, render_style_id: renderStyleId },
      { command: "library.read", library_kind: "knowledge", scope: { kind: "project", project_id: projectId } },
      { command: "library.draft-upsert", expected_revision: null, record_id: "knowledge.new-review", record_kind: "knowledge-document", scope: { kind: "project", project_id: projectId } },
      { command: "library.change-request", expected_revision: 5, library_kind: "knowledge", operation: "disable", record_id: "knowledge.review", scope: { kind: "project", project_id: projectId } },
    ]);
    expect(settledRun?.request.learning_context).toMatchObject({
      library_scope: { kind: "project", project_id: projectId },
      render_styles: [{ kind: "managed", render_style_id: renderStyleId, revision: 4 }],
      template_bundles: [REVIEW_BUNDLE],
    });
    expect(JSON.stringify(settledRun?.request.learning_context)).not.toContain("raw render style description");
    expect(JSON.stringify(settledRun?.request.learning_context)).not.toContain("private-launch");
    expect(JSON.stringify(settledRun?.request.learning_context)).not.toContain("raw knowledge content");
  });

  test("registration is inert and exact approval rejects both missing and extra command authority", async () => {
    const frozen = await plan();
    const harness = runner();
    expect(harness.calls).toEqual([]);
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest, []),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/exact command set/iu);
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest, ["library.draft-upsert", "render-style.remove"]),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/exact command set/iu);
    expect(harness.calls).toEqual([]);
  });

  test("requires render-style and revisioned Library targets to be exact digest-bound catalog members", async () => {
    const projectId = `project_${"m".repeat(26)}`;
    const withoutDigest = {
      library_records: [{
        id: "knowledge.member",
        kind: "knowledge" as const,
        revision: 2,
        status: "active" as const,
        updated_at: TIMESTAMP,
      }],
      query: { library_scope: projectId, project_id: projectId },
      render_style_builtins: [BUILTIN_REVIEW],
      render_styles: [{ ...MANAGED_REVIEW_SUMMARY, render_style_id: `render_style_${"x".repeat(26)}`, revision: 2 }],
      schema_version: 1 as const,
    };
    const snapshot = {
      ...withoutDigest,
      catalog_digest: await configurationCatalogDigest(withoutDigest),
    };
    const intent = {
      content_focus: "text" as const,
      moods: ["technical"] as const,
      use_cases: ["catalog-audit"] as const,
    };
    const spec = {
      ...defaultRenderStyleSpec,
      colors: { accent: "#AABBCC", ink: "#112233", muted: "#445566", surface: "#FFFFFF" },
      typography: { ...defaultRenderStyleSpec.typography, title_size_px: 84 },
    };
    const cases = [
      {
        id: "render-style.remove",
        input: { expected_revision: 1, render_style_id: `render_style_${"x".repeat(26)}` },
        schema: renderStyleRemoveInputSchema,
      },
      {
        id: "render-style.remove",
        input: { expected_revision: 2, render_style_id: `render_style_${"y".repeat(26)}` },
        schema: renderStyleRemoveInputSchema,
      },
      {
        id: "render-style.create",
        input: {
          base_bundle: templateBundleRefSchema.parse({
            ...REVIEW_BUNDLE,
            digest: "d".repeat(64),
          }),
          description: "Missing base bundle",
          display_name: "Missing",
          intent,
          spec,
        },
        schema: renderStyleCreateInputSchema,
      },
      {
        id: "render-style.update",
        input: {
          description: "Missing",
          display_name: "Missing",
          expected_revision: 2,
          intent,
          render_style_id: `render_style_${"y".repeat(26)}`,
          spec,
        },
        schema: renderStyleUpdateInputSchema,
      },
      {
        id: "render-style.update",
        input: {
          description: "Stale",
          display_name: "Stale",
          expected_revision: 1,
          intent,
          render_style_id: `render_style_${"x".repeat(26)}`,
          spec,
        },
        schema: renderStyleUpdateInputSchema,
      },
      {
        id: "library.change-request",
        input: { expected_revision: 1, operation: "disable", record_id: "knowledge.member" },
        schema: libraryChangeRequestToolInputSchema,
      },
      {
        id: "library.change-request",
        input: { expected_revision: 2, operation: "disable", record_id: "knowledge.missing" },
        schema: libraryChangeRequestToolInputSchema,
      },
      {
        id: "library.draft-upsert",
        input: {
          expected_revision: 1,
          record: { content: "Stale", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Stale", scope: projectId },
          record_id: "knowledge.member",
        },
        schema: libraryDraftUpsertToolInputSchema,
      },
      {
        id: "library.draft-upsert",
        input: {
          expected_revision: 2,
          record: { content: "Missing", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Missing", scope: projectId },
          record_id: "knowledge.missing",
        },
        schema: libraryDraftUpsertToolInputSchema,
      },
    ] as const;
    for (const entry of cases) {
      let effects = 0;
      let evidence = 0;
      const definition: AgentCommandDefinition<unknown, unknown> = {
        approval: "conditional",
        description: `Reject missing ${entry.id} membership`,
        async execute() {
          effects += 1;
          return entry.id === "library.change-request"
            ? { approval_id: "approval.missing", status: "approval_required" }
            : {};
        },
        id: entry.id,
        idempotency: "keyed",
        inputSchema: entry.schema,
        outputSchema: z.unknown(),
        sideEffect: "local-write",
        version: "1.0.0",
      };
      const caseBudget = { ...budget, max_tool_calls: 1 };
      const frozen = await createAgentConfigurationPlan({
        budget: caseBudget,
        catalog_digest: snapshot.catalog_digest,
        goal: `Reject missing membership for ${entry.id}.`,
        schema_version: 1,
        steps: [{
          command: { id: entry.id, version: "1.0.0" },
          depends_on: [],
          input: entry.input,
          step_id: FIRST,
        }],
      });
      const value = new AgentCapabilityRunner({
        catalog: {
          async currentSnapshot() { return snapshot; },
        },
        clock: { now: () => TIMESTAMP },
        commands: new AgentCommandRegistry([definition]),
        settlement: Object.freeze({ async recordCompletedRun() { evidence += 1; } }),
        store: new InMemoryAgentRunStore(),
        skill: {
          allowed_commands: [{ id: entry.id, version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 0,
          max_turns: 2,
          worker_role: "configuration-management-worker",
        },
      });

      await expect(value.executeApproved(frozen, {
        approval_id: `approval-${entry.id}`,
        approved_commands: [{ id: entry.id, version: "1.0.0" }],
        budget: caseBudget,
        bundle_digest: frozen.digest,
      }, { signal: new AbortController().signal })).rejects.toThrow(/catalog member/iu);
      expect({ effects, evidence }).toEqual({ effects: 0, evidence: 0 });
    }
  });

  test("rejects every scope-bearing Library drift before effects or evidence", async () => {
    const projectId = `project_${"s".repeat(26)}`;
    const catalogValue = {
      library_records: [],
      query: { library_scope: projectId, project_id: projectId },
      render_style_builtins: [],
      render_styles: [],
      schema_version: 1 as const,
    };
    const snapshot = { ...catalogValue, catalog_digest: await configurationCatalogDigest(catalogValue) };
    const cases = [
      {
        id: "library.read",
        input: { kind: "knowledge", limit: 10, scope: "global" },
        schema: libraryReadToolInputSchema,
        sideEffect: "none" as const,
      },
      {
        id: "library.draft-upsert",
        input: {
          record: { content: "Drift", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Drift", scope: "global" },
          record_id: "knowledge.drift",
        },
        schema: libraryDraftUpsertToolInputSchema,
        sideEffect: "local-write" as const,
      },
    ] as const;
    for (const entry of cases) {
      let effects = 0;
      let evidence = 0;
      const definition: AgentCommandDefinition<unknown, unknown> = {
        approval: entry.sideEffect === "none" ? "never" : "conditional",
        description: `Reject ${entry.id} scope drift`,
        async execute() {
          effects += 1;
          return entry.id === "library.draft-upsert"
            ? { record_id: "knowledge.drift", revision: 0, status: "applied" }
            : {};
        },
        id: entry.id,
        idempotency: entry.sideEffect === "none" ? "safe" : "keyed",
        inputSchema: entry.schema,
        outputSchema: z.unknown(),
        sideEffect: entry.sideEffect,
        version: "1.0.0",
      };
      const caseBudget = { ...budget, max_approval_points: entry.sideEffect === "none" ? 0 : 1, max_tool_calls: 1 };
      const frozen = await createAgentConfigurationPlan({
        budget: caseBudget,
        catalog_digest: snapshot.catalog_digest,
        goal: `Reject ${entry.id} scope drift.`,
        schema_version: 1,
        steps: [{
          command: { id: entry.id, version: "1.0.0" },
          depends_on: [],
          input: entry.input,
          step_id: FIRST,
        }],
      });
      const value = new AgentCapabilityRunner({
        catalog: { async currentSnapshot() { return snapshot; } },
        clock: { now: () => TIMESTAMP },
        commands: new AgentCommandRegistry([definition]),
        settlement: Object.freeze({ async recordCompletedRun() { evidence += 1; } }),
        store: new InMemoryAgentRunStore(),
        skill: {
          allowed_commands: [{ id: entry.id, version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 0,
          max_turns: 2,
          worker_role: "configuration-management-worker",
        },
      });

      await expect(value.executeApproved(frozen, {
        approval_id: `approval-${entry.id}`,
        approved_commands: entry.sideEffect === "none" ? [] : [{ id: entry.id, version: "1.0.0" }],
        budget: caseBudget,
        bundle_digest: frozen.digest,
      }, { signal: new AbortController().signal })).rejects.toThrow(/scope/iu);
      expect({ effects, evidence }).toEqual({ effects: 0, evidence: 0 });
    }
  });

  test("delegates dependency-ready workers with one exact pre-bound command and unique stable keys", async () => {
    const frozen = await plan();
    const first = runner();
    const result = await first.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    );
    expect(result.status).toBe("completed");
    if (result.status !== "completed") throw new Error("expected completion");
    expect(result.run.status).toBe("completed");
    expect(first.calls.map(({ id, input }) => ({ id, input }))).toEqual([
      {
        id: "library.draft-upsert",
        input: { record: { content: "First", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "First", scope: "global" }, record_id: "knowledge.one" },
      },
      {
        id: "library.draft-upsert",
        input: { record: { content: "Second", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "Second", scope: "global" }, record_id: "knowledge.two" },
      },
    ]);
    expect(first.calls[0]?.key).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.calls[1]?.key).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.calls[0]?.key).not.toBe(first.calls[1]?.key);

    const replay = runner();
    await replay.value.executeApproved(frozen, approval(frozen.digest), { signal: new AbortController().signal });
    expect(replay.calls.map(({ key }) => key)).toEqual(first.calls.map(({ key }) => key));
  });

  test("returns replan_required on catalog drift before any effect", async () => {
    const frozen = await plan();
    const harness = runner({ catalogSnapshot: CHANGED_CATALOG });
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).resolves.toEqual({ reason: "catalog_changed", status: "replan_required" });
    expect(harness.calls).toEqual([]);
    expect(harness.settledRuns).toEqual([]);
  });

  test("rejects a claimed digest that does not match the returned snapshot before effects or evidence", async () => {
    const frozen = await plan();
    const harness = runner({ catalogSnapshot: { ...GLOBAL_CATALOG, catalog_digest: "f".repeat(64) } });
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/invalid digest/iu);
    expect(harness.calls).toEqual([]);
    expect(harness.settledRuns).toEqual([]);
  });

  test("prevalidates every frozen input before the catalog read or any mutation", async () => {
    const frozen = await createAgentConfigurationPlan({
      budget,
      catalog_digest: CATALOG,
      goal: "Reject a later invalid step before executing the valid first step.",
      schema_version: 1,
      steps: [
        {
          command: { id: "library.draft-upsert", version: "1.0.0" },
          depends_on: [],
          input: {
            record: { content: "First", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "First", scope: "global" },
            record_id: "knowledge.one",
          },
          step_id: FIRST,
        },
        { command: { id: "library.draft-upsert", version: "1.0.0" }, depends_on: [FIRST], input: { value: 42 }, step_id: SECOND },
      ],
    });
    const harness = runner();
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/command input/iu);
    expect(harness.catalogReads).toEqual([]);
    expect(harness.calls).toEqual([]);
  });

  test("fails closed on invalid receipts and does not execute dependent steps", async () => {
    const frozen = await plan();
    const harness = runner({ corruptReceipt: true });
    const result = await harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    );
    expect(result.status).toBe("failed");
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0]?.id).toBe("library.draft-upsert");
  });

  test("treats schema-valid conflict receipts as failure and stops dependents", async () => {
    const frozen = await plan();
    const harness = runner({ semanticFailure: true });
    const result = await harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    );
    expect(result.status).toBe("failed");
    expect(harness.calls.map(({ id }) => id)).toEqual(["library.draft-upsert"]);
  });

  test("accepts a registered library change request as a completed receipt", async () => {
    const catalogValue = {
      library_records: [{
        id: "knowledge.one",
        kind: "knowledge" as const,
        revision: 1,
        status: "active" as const,
        updated_at: TIMESTAMP,
      }],
      query: { library_scope: "global" as const },
      render_style_builtins: [],
      render_styles: [],
      schema_version: 1 as const,
    };
    const changeCatalog = {
      ...catalogValue,
      catalog_digest: await configurationCatalogDigest(catalogValue),
    };
    const candidate = {
      budget: { ...budget, max_tool_calls: 1 },
      catalog_digest: changeCatalog.catalog_digest,
      goal: "Register a destructive library change for later library approval.",
      schema_version: 1 as const,
      steps: [{
        command: { id: "library.change-request", version: "1.0.0" as const },
        depends_on: [],
        input: { expected_revision: 1, operation: "disable", record_id: "knowledge.one" },
        step_id: FIRST,
      }],
    };
    const frozen = await createAgentConfigurationPlan(candidate);
    const harness = runner({ catalogSnapshot: changeCatalog });
    const result = await harness.value.executeApproved(
      frozen,
      {
        ...approval(frozen.digest, ["library.change-request"]),
        budget: frozen.budget,
      },
      { signal: new AbortController().signal },
    );
    expect(result.status).toBe("completed");
    expect(harness.calls.map(({ id }) => id)).toEqual(["library.change-request"]);
  });

  test("executes a read-only plan with an exact empty effect approval grant", async () => {
    const frozen = await createAgentConfigurationPlan({
      budget: { ...budget, max_approval_points: 0, max_tool_calls: 1 },
      catalog_digest: CATALOG,
      goal: "List render styles without mutation authority.",
      schema_version: 1,
      steps: [{
        command: { id: "render-style.list", version: "1.0.0" },
        depends_on: [],
        input: {},
        step_id: FIRST,
      }],
    });
    const harness = runner();
    const result = await harness.value.executeApproved(frozen, {
      approval_id: "approval-read-only-configuration",
      approved_commands: [],
      budget: frozen.budget,
      bundle_digest: frozen.digest,
    }, { signal: new AbortController().signal });
    expect(result.status).toBe("completed");
    expect(harness.calls.map(({ id }) => id)).toEqual(["render-style.list"]);
  });

  test("requires the configuration-management Skill to declare configuration receipts", () => {
    const calls: { id: string; input: unknown; key?: string }[] = [];
    const registered = definitions(calls);
    expect(() => new AgentCapabilityRunner({
      catalog: {
        async currentSnapshot() { return GLOBAL_CATALOG; },
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry(registered),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: registered.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["video"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    })).toThrow(/configuration-receipt/iu);
  });

  test("captures only one own data-callable currentSnapshot without legacy or receiver authority", async () => {
    const registered = definitions([]);
    const dependencies = {
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: new AgentCommandRegistry(registered),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: registered.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    } as const;
    expect(() => new AgentCapabilityRunner({
      ...dependencies,
      catalog: {
        async currentSnapshot() { return GLOBAL_CATALOG; },
        async learningScope() { return { library_scope: "global" as const }; },
      } as never,
    })).toThrow(/dependencies/iu);
    const accessor = Object.defineProperty({}, "currentSnapshot", {
      enumerable: true,
      get: () => async () => GLOBAL_CATALOG,
    });
    expect(() => new AgentCapabilityRunner({ ...dependencies, catalog: accessor as never }))
      .toThrow(/dependencies/iu);

    const receiverAware = Object.create({ authority: "forbidden" }) as {
      currentSnapshot(expectedDigest: string, signal: AbortSignal): Promise<AgentConfigurationCatalogSnapshotV1>;
    };
    Object.defineProperty(receiverAware, "currentSnapshot", {
      enumerable: true,
      value: async function () {
        if ((this as { authority?: string } | undefined)?.authority !== undefined) throw new Error("receiver leaked");
        return GLOBAL_CATALOG;
      },
    });
    const value = new AgentCapabilityRunner({ ...dependencies, catalog: receiverAware });
    const frozen = await plan();
    await expect(value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).resolves.toMatchObject({ status: "completed" });
  });

  test("rejects a catalog learning scope whose project identity is not exact", async () => {
    const frozen = await plan();
    const harness = runner({ catalogSnapshot: {
      ...GLOBAL_CATALOG,
      query: {
        library_scope: `project_${"a".repeat(26)}`,
        project_id: `project_${"b".repeat(26)}`,
      },
    } });
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/scope/iu);
    expect(harness.calls).toEqual([]);
  });

  test("honours cancellation and pre-admits the complete command budget", async () => {
    const frozen = await plan();
    const cancelled = runner();
    const controller = new AbortController();
    controller.abort();
    const cancelledResult = await cancelled.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: controller.signal },
    );
    expect(cancelledResult.status).toBe("cancelled");
    expect(cancelled.calls).toEqual([]);

    const { digest: _digest, ...candidate } = frozen;
    const boundedPlan = await createAgentConfigurationPlan({ ...candidate, budget: { ...budget, max_tool_calls: 1 } });
    const bounded = runner();
    await expect(bounded.value.executeApproved(
      boundedPlan,
      { ...approval(boundedPlan.digest), budget: boundedPlan.budget },
      { signal: new AbortController().signal },
    )).rejects.toThrow(/tool budget/iu);
    expect(bounded.catalogReads).toEqual([]);
    expect(bounded.calls).toEqual([]);
  });
});
