import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { describe, expect, test, vi } from "vitest";

import {
  agentConfigurationPlanningRequestSchema,
  createAgentConfigurationPlan,
} from "@onepix/agent-contracts";
import {
  AgentCommandRegistry,
  InMemoryAgentRunStore,
  noopAgentRunSettlement,
  type AgentCommandDefinition,
} from "@onepix/agent-execution";
import { LibraryManagementService } from "@onepix/library-management";
import {
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
  FileLibraryRecordRepository,
} from "@onepix/persistence";
import { libraryDraftUpsertToolInputSchema } from "@onepix/tools";

import {
  createUtilityConfigurationAgent,
  createUtilityConfigurationCatalogPort,
} from "../../src/utility/agent/configuration-agent.js";
import { createUtilityConfigurationCapabilities } from "../../src/utility/agent/configuration-capabilities.js";
import { createE2eConfigurationPlanningFixture } from "../../src/utility/agent/e2e-fixture-configuration-planning.js";

const CATALOG = "5917a997e4268d541b0993788f7d77f4108e2d5c7c7efc0dc9423f12d011f70b";
const STEP = `cfgstep_${"1".repeat(32)}`;
const budget = { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 1 };

function command(execute = vi.fn(async () => ({ record_id: "memory.proposed", revision: 1, status: "applied" as const }))): AgentCommandDefinition<z.infer<typeof libraryDraftUpsertToolInputSchema>, { record_id: string; revision: number; status: "applied" }> {
  return {
    approval: "conditional",
    description: "Create a Memory draft.",
    execute,
    id: "library.draft-upsert",
    idempotency: "keyed",
    inputSchema: libraryDraftUpsertToolInputSchema,
    outputSchema: z.object({ record_id: z.string(), revision: z.number().int(), status: z.literal("applied") }).strict(),
    sideEffect: "local-write",
    version: "1.0.0",
  };
}

function snapshot() {
  return {
    catalog_digest: CATALOG,
    library_records: [],
    query: { library_scope: "global" },
    render_style_builtins: [],
    render_styles: [],
    schema_version: 1 as const,
    task_templates: [],
  };
}

function memoryDraftInput() {
  return {
    record: { content: "Remember the proposed setting.", kind: "memory" as const, name: "Proposed", scope: "global" },
    record_id: "memory.proposed",
  };
}

describe("Utility ConfigurationAgent", () => {
  test("provides a deterministic bounded offline configuration-planning fixture", async () => {
    const fixture = createE2eConfigurationPlanningFixture();
    const request = agentConfigurationPlanningRequestSchema.parse({
      agent_session_id: `agt_${"d".repeat(32)}`,
      budget,
      catalog: snapshot(),
      commands: [{
        command: { id: "task-template.list", version: "1.0.0" },
        description: "List task templates.",
        input_schema: { additionalProperties: false, properties: {}, type: "object" },
        side_effect: "none",
      }],
      goal: "List task templates.",
      schema_version: 1,
    });
    const first = await fixture.propose(request, { signal: new AbortController().signal });
    const second = await fixture.propose(request, { signal: new AbortController().signal });
    expect(second).toEqual(first);
    expect(first.steps).toEqual([{
      command: { id: "task-template.list", version: "1.0.0" },
      depends_on: [],
      input: {},
      step_id: `cfgstep_${"0".repeat(31)}1`,
    }]);
  });

  test("separates safe proposal from approved execution over the same command catalog", async () => {
    const effect = vi.fn(async () => ({ record_id: "memory.proposed", revision: 1, status: "applied" as const }));
    const definition = command(effect);
    const proposed = await createAgentConfigurationPlan({
      budget,
      catalog_digest: CATALOG,
      goal: "Create a Memory draft.",
      schema_version: 1,
      steps: [{
        command: { id: definition.id, version: definition.version },
        depends_on: [],
        input: memoryDraftInput(),
        step_id: STEP,
      }],
    });
    const planner = { propose: vi.fn(async () => proposed) };
    const agent = createUtilityConfigurationAgent({
      catalog: {
        capture: vi.fn(async () => snapshot()),
        currentSnapshot: vi.fn(async () => snapshot()),
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: [definition],
      planner,
      registry: new AgentCommandRegistry([definition]),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: [{ id: definition.id, version: definition.version }],
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    });

    await expect(agent.propose({
      agent_session_id: `agt_${"b".repeat(32)}`,
      budget,
      goal: "Create a Memory draft.",
      project_id: `project_${"a".repeat(26)}`,
      scope: "global",
    }, { signal: new AbortController().signal })).rejects.toThrow(/project/iu);
    expect(planner.propose).not.toHaveBeenCalled();

    const frozen = await agent.propose({
      agent_session_id: `agt_${"c".repeat(32)}`,
      budget,
      goal: "Create a Memory draft.",
      scope: "global",
    }, { signal: new AbortController().signal });
    expect(effect).not.toHaveBeenCalled();
    expect(planner.propose).toHaveBeenCalledWith(expect.objectContaining({
      catalog: snapshot(),
      goal: "Create a Memory draft.",
    }), expect.anything());

    const result = await agent.executeApproved(frozen, {
      approval_id: "approval-configuration-agent",
      approved_commands: [{ id: definition.id, version: definition.version }],
      budget,
      bundle_digest: frozen.digest,
    }, { signal: new AbortController().signal });
    expect(result.status).toBe("completed");
    expect(effect).toHaveBeenCalledTimes(1);
  });

  test("does not expose a model dependency after approval", async () => {
    const definition = command();
    const plan = await createAgentConfigurationPlan({
      budget,
      catalog_digest: CATALOG,
      goal: "Create a Memory draft.",
      schema_version: 1,
      steps: [{ command: { id: definition.id, version: definition.version }, depends_on: [], input: memoryDraftInput(), step_id: STEP }],
    });
    const propose = vi.fn(async () => plan);
    const agent = createUtilityConfigurationAgent({
      catalog: {
        async capture() { return snapshot(); },
        async currentSnapshot() { return snapshot(); },
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: [definition],
      planner: { propose },
      registry: new AgentCommandRegistry([definition]),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      skill: { allowed_commands: [{ id: definition.id, version: definition.version }], completion_artifact_kinds: ["configuration-receipt"], max_retries: 0, max_turns: 2, worker_role: "configuration-management-worker" },
    });
    await agent.executeApproved(plan, {
      approval_id: "approval-configuration-agent",
      approved_commands: [{ id: definition.id, version: definition.version }],
      budget,
      bundle_digest: plan.digest,
    }, { signal: new AbortController().signal });
    expect(propose).not.toHaveBeenCalled();
  });

  test("rejects an underfunded injected proposal before exposing it for approval", async () => {
    const definition = command();
    const underfundedBudget = { ...budget, max_tool_calls: 0 };
    const proposed = await createAgentConfigurationPlan({
      budget: underfundedBudget,
      catalog_digest: CATALOG,
      goal: "Create a Memory draft.",
      schema_version: 1,
      steps: [{
        command: { id: definition.id, version: definition.version },
        depends_on: [],
        input: memoryDraftInput(),
        step_id: STEP,
      }],
    });
    const agent = createUtilityConfigurationAgent({
      catalog: {
        async capture() { return snapshot(); },
        async currentSnapshot() { return snapshot(); },
      },
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: [definition],
      planner: { async propose() { return proposed; } },
      registry: new AgentCommandRegistry([definition]),
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      skill: { allowed_commands: [{ id: definition.id, version: definition.version }], completion_artifact_kinds: ["configuration-receipt"], max_retries: 0, max_turns: 2, worker_role: "configuration-management-worker" },
    });
    await expect(agent.propose({
      agent_session_id: `agt_${"e".repeat(32)}`,
      budget: underfundedBudget,
      goal: proposed.goal,
      scope: "global",
    }, { signal: new AbortController().signal })).rejects.toThrow(/tool budget/iu);
  });

  test("captures safe snapshots and executes a real LibraryManagementService mutation through Task 3 capabilities", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-configuration-agent-"));
    try {
      const library = new LibraryManagementService({
        approvalLifetimeMs: 60_000,
        approvals: new FileLibraryApprovalStore(root),
        audit: new FileLibraryAuditStore(root),
        clock: { now: () => "2026-08-20T00:00:00.000Z" },
        digest: { async digest(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); } },
        ids: { nextApprovalId: () => "approval.configuration", nextAuditEventId: () => "audit.configuration" },
        materialization: { async apply() {}, async remove() {} },
        packaged: { get: () => undefined, list: () => [] },
        records: new FileLibraryRecordRepository(root),
        skills: { async activate() {}, async validate() { return []; } },
      });
      const capabilities = createUtilityConfigurationCapabilities({
        clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
        library,
        monitor: { async report() {} },
        renderStyles: {
          async create() { throw new Error("unused"); },
          async list() { return { builtins: [], managed: [] }; },
          async remove() { throw new Error("unused"); },
          async update() { throw new Error("unused"); },
        },
        taskTemplates: {
          async create() { throw new Error("unused"); },
          async list() { return []; },
          async remove() { throw new Error("unused"); },
          async update() { throw new Error("unused"); },
        },
        trace: { async emit() {} },
      });
      const skill = {
        allowed_commands: capabilities.commands.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      };
      const catalog = createUtilityConfigurationCatalogPort(capabilities.commandRegistry);
      const globalSnapshot = await catalog.capture({ scope: "global" }, new AbortController().signal);
      const projectId = `project_${"a".repeat(26)}`;
      const projectSnapshot = await catalog.capture(
        { project_id: projectId, scope: projectId },
        new AbortController().signal,
      );
      expect(projectSnapshot.catalog_digest).not.toBe(globalSnapshot.catalog_digest);
      await expect(catalog.capture(
        { project_id: projectId, scope: "global" },
        new AbortController().signal,
      )).rejects.toThrow(/project/iu);
      await expect(catalog.capture(
        { project_id: `project_${"b".repeat(26)}`, scope: projectId },
        new AbortController().signal,
      )).rejects.toThrow(/project/iu);
      await expect(catalog.currentSnapshot(globalSnapshot.catalog_digest, new AbortController().signal))
        .resolves.toEqual(globalSnapshot);
      await expect(catalog.currentSnapshot(projectSnapshot.catalog_digest, new AbortController().signal))
        .resolves.toEqual(projectSnapshot);
      await expect(catalog.currentSnapshot("f".repeat(64), new AbortController().signal))
        .rejects.toThrow(/query is unavailable/iu);
      const agent = createUtilityConfigurationAgent({
        catalog,
        clock: { now: () => "2026-08-20T00:00:00.000Z" },
        commands: capabilities.commands,
        planner: {
          async propose(request) {
            return createAgentConfigurationPlan({
              budget: request.budget,
              catalog_digest: request.catalog.catalog_digest,
              goal: request.goal,
              schema_version: 1,
              steps: [{
                command: { id: "library.draft-upsert", version: "1.0.0" },
                depends_on: [],
                input: {
                  record: { content: "Prefer concise generation.", kind: "memory", name: "Concise", scope: "global" },
                  record_id: "memory.concise-generation",
                },
                step_id: STEP,
              }],
            });
          },
        },
        registry: capabilities.commandRegistry,
        settlement: noopAgentRunSettlement,
        store: new InMemoryAgentRunStore(),
        skill,
      });
      const plan = await agent.propose({
        agent_session_id: `agt_${"c".repeat(32)}`,
        budget,
        goal: "Remember concise generation.",
        scope: "global",
      }, {
        signal: new AbortController().signal,
      });
      expect(plan.catalog_digest).toMatch(/^[a-f0-9]{64}$/u);
      await expect(library.get("memory.concise-generation")).resolves.toBeUndefined();
      const result = await agent.executeApproved(plan, {
        approval_id: "approval-configuration-agent",
        approved_commands: [{ id: "library.draft-upsert", version: "1.0.0" }],
        budget,
        bundle_digest: plan.digest,
      }, { signal: new AbortController().signal });
      expect(result.status).toBe("completed");
      await expect(library.get("memory.concise-generation")).resolves.toMatchObject({
        kind: "memory",
        origin: "agent-created",
        revision: 0,
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test("rejects command scope drift before any configuration effect or learning evidence", async () => {
    const projectId = `project_${"s".repeat(26)}`;
    let effects = 0;
    let evidence = 0;
    const capabilities = createUtilityConfigurationCapabilities({
      clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
      library: {
        async get() { return undefined; },
        async list() { return []; },
        async mutate(command) {
          effects += 1;
          return { record: "record" in command ? command.record : null, status: "applied" } as never;
        },
      },
      monitor: { async report() {} },
      renderStyles: {
        async create() { throw new Error("unexpected render effect"); },
        async list() { return { builtins: [], managed: [] }; },
        async remove() { throw new Error("unexpected render effect"); },
        async update() { throw new Error("unexpected render effect"); },
      },
      taskTemplates: {
        async create() { throw new Error("unexpected template effect"); },
        async list() { return []; },
        async remove() { throw new Error("unexpected template effect"); },
        async update() { throw new Error("unexpected template effect"); },
      },
      trace: { async emit() {} },
    });
    const agent = createUtilityConfigurationAgent({
      catalog: createUtilityConfigurationCatalogPort(capabilities.commandRegistry),
      clock: { now: () => "2026-08-20T00:00:00.000Z" },
      commands: capabilities.commands,
      planner: {
        async propose(request) {
          return createAgentConfigurationPlan({
            budget: request.budget,
            catalog_digest: request.catalog.catalog_digest,
            goal: request.goal,
            schema_version: 1,
            steps: [{
              command: { id: "library.draft-upsert", version: "1.0.0" },
              depends_on: [],
              input: {
                record: { content: "Never execute this drifted write.", kind: "memory", name: "Drift", scope: "global" },
                record_id: "memory.scope-drift",
              },
              step_id: STEP,
            }],
          });
        },
      },
      registry: capabilities.commandRegistry,
      settlement: Object.freeze({
        async recordCompletedRun() { evidence += 1; },
      }),
      store: new InMemoryAgentRunStore(),
      skill: {
        allowed_commands: capabilities.commands.map(({ id, version }) => ({ id, version })),
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 2,
        worker_role: "configuration-management-worker",
      },
    });
    const plan = await agent.propose({
      agent_session_id: `agt_${"f".repeat(32)}`,
      budget,
      goal: "Reject a scope-drifted library draft.",
      project_id: projectId,
      scope: projectId,
    }, { signal: new AbortController().signal });

    await expect(agent.executeApproved(plan, {
      approval_id: "approval-scope-drift",
      approved_commands: [{ id: "library.draft-upsert", version: "1.0.0" }],
      budget,
      bundle_digest: plan.digest,
    }, { signal: new AbortController().signal })).rejects.toThrow(/scope/iu);
    expect(effects).toBe(0);
    expect(evidence).toBe(0);
  });
});
