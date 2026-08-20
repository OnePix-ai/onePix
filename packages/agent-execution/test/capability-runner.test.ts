import { z } from "zod";
import { describe, expect, test } from "vitest";

import { createAgentConfigurationPlan } from "@onepix/agent-contracts";
import {
  AgentCapabilityRunner,
  AgentCommandRegistry,
  InMemoryAgentRunStore,
  noopAgentRunSettlement,
  type AgentApprovalGrantV1,
  type AgentCommandDefinition,
} from "../src/index.js";

const FIRST = `cfgstep_${"1".repeat(32)}`;
const SECOND = `cfgstep_${"2".repeat(32)}`;
const CATALOG = "a".repeat(64);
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
  const changeRequest: AgentCommandDefinition<{ value: string }, Receipt> = {
    approval: "conditional",
    description: "Register a library change request.",
    async execute(input, context) {
      calls.push({ id: "library.change-request", input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { approval_id: "approval.library-change", status: "approval_required" };
    },
    id: "library.change-request",
    idempotency: "keyed",
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.discriminatedUnion("status", [
      z.object({ approval_id: z.string(), status: z.literal("approval_required") }).strict(),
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
  return [make("task-template.create"), make("library.draft-upsert"), changeRequest, list] as const;
}

async function plan() {
  return createAgentConfigurationPlan({
    budget,
    catalog_digest: CATALOG,
    goal: "Execute two dependency-ordered configuration writes.",
    schema_version: 1,
    steps: [
      { command: { id: "task-template.create", version: "1.0.0" }, depends_on: [], input: { value: "template.one" }, step_id: FIRST },
      { command: { id: "library.draft-upsert", version: "1.0.0" }, depends_on: [FIRST], input: { value: "memory.one" }, step_id: SECOND },
    ],
  });
}

function approval(digest: string, commands = ["task-template.create", "library.draft-upsert"]): AgentApprovalGrantV1 {
  return {
    approval_id: "approval-configuration-runner",
    approved_commands: commands.map((id) => ({ id, version: "1.0.0" as const })),
    budget,
    bundle_digest: digest,
  };
}

function runner(options: {
  catalog?: string;
  corruptReceipt?: boolean;
  learningScope?: { readonly library_scope: "global" | `project_${string}`; readonly project_id?: `project_${string}` };
  semanticFailure?: boolean;
} = {}) {
  const calls: { id: string; input: unknown; key?: string }[] = [];
  const catalogReads: string[] = [];
  const registered = definitions(calls);
  if (options.corruptReceipt === true) {
    registered[0].execute = async (input, context) => {
      calls.push({ id: registered[0].id, input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { status: "applied" } as never;
    };
  }
  if (options.semanticFailure === true) {
    registered[0].execute = async (input, context) => {
      calls.push({ id: registered[0].id, input, ...(context.request.idempotency_key === undefined ? {} : { key: context.request.idempotency_key }) });
      return { record_id: input.value, status: "conflict" };
    };
  }
  return {
    calls,
    catalogReads,
    value: new AgentCapabilityRunner({
      catalog: { async currentDigest(expectedDigest) {
        catalogReads.push(expectedDigest);
        return options.catalog ?? CATALOG;
      }, async learningScope() { return options.learningScope ?? { library_scope: "global" as const }; } },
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
    }),
  };
}

describe("AgentCapabilityRunner", () => {
  test("registration is inert and exact approval rejects both missing and extra command authority", async () => {
    const frozen = await plan();
    const harness = runner();
    expect(harness.calls).toEqual([]);
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest, ["task-template.create"]),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/exact command set/iu);
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest, ["task-template.create", "library.draft-upsert", "render-style.remove"]),
      { signal: new AbortController().signal },
    )).rejects.toThrow(/exact command set/iu);
    expect(harness.calls).toEqual([]);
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
      { id: "task-template.create", input: { value: "template.one" } },
      { id: "library.draft-upsert", input: { value: "memory.one" } },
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
    const harness = runner({ catalog: "f".repeat(64) });
    await expect(harness.value.executeApproved(
      frozen,
      approval(frozen.digest),
      { signal: new AbortController().signal },
    )).resolves.toEqual({ reason: "catalog_changed", status: "replan_required" });
    expect(harness.calls).toEqual([]);
  });

  test("prevalidates every frozen input before the catalog read or any mutation", async () => {
    const frozen = await createAgentConfigurationPlan({
      budget,
      catalog_digest: CATALOG,
      goal: "Reject a later invalid step before executing the valid first step.",
      schema_version: 1,
      steps: [
        { command: { id: "task-template.create", version: "1.0.0" }, depends_on: [], input: { value: "template.one" }, step_id: FIRST },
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
    expect(harness.calls[0]?.id).toBe("task-template.create");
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
    expect(harness.calls.map(({ id }) => id)).toEqual(["task-template.create"]);
  });

  test("accepts a registered library change request as a completed receipt", async () => {
    const base = await plan();
    const candidate = {
      budget: { ...budget, max_tool_calls: 1 },
      catalog_digest: base.catalog_digest,
      goal: "Register a destructive library change for later library approval.",
      schema_version: 1 as const,
      steps: [{
        command: { id: "library.change-request", version: "1.0.0" as const },
        depends_on: [],
        input: { value: "memory.one" },
        step_id: FIRST,
      }],
    };
    const frozen = await createAgentConfigurationPlan(candidate);
    const harness = runner();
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
        async currentDigest() { return CATALOG; },
        async learningScope() { return { library_scope: "global" as const }; },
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

  test("rejects a catalog learning scope whose project identity is not exact", async () => {
    const frozen = await plan();
    const harness = runner({
      learningScope: {
        library_scope: `project_${"a".repeat(26)}`,
        project_id: `project_${"b".repeat(26)}`,
      },
    });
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
