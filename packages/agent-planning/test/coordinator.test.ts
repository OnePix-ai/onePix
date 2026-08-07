import {
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentPlanCandidateV2Schema,
  agentSessionSchema,
  type AgentContextV2,
  type AgentPlanRequestV2,
  type AgentRuntimePortV2,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  AgentPlanningCoordinator,
  type AgentPlanValidatorPort,
  type AgentPlanningCoordinatorDependencies,
  type AgentSessionStore,
  type PlanValidationContext,
  type ValidatedAgentPlanBundleV1,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

const now = "2026-08-05T09:00:00.000Z";
const sessionId = `agt_${"6".repeat(32)}`;
const planId = `pln_${"7".repeat(32)}`;
const targetArtifact = {
  kind: "video",
  path: "agent/agt_66666666666666666666666666666666/output.mp4",
} as const;
const budget = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 1_000,
  max_tool_calls: 1,
} as const;
const goal = agentGoalRequestSchema.parse({
  budget,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Create one deterministic fixture video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});
const plan = {
  approval_points: [],
  budget,
  capability_requirements: [],
  constraints: {},
  estimates: { approval_points: 0, cost_microunits: 0, time_ms: 100, tool_calls: 1 },
  max_steps: 1,
  pipeline: { id: "standard", version: "1.0.0" },
  schema_version: 1,
  steps: [{
    description: "Prepare the deterministic request.",
    id: "prepare-request",
    stage: "generate_content",
    tools: [{ id: "content.generate", version: "1.0.0" }],
    version: "1.0.0",
  }],
  target_artifacts: [targetArtifact],
} as const;
const candidate = agentPlanCandidateV2Schema.parse({
  citations: [],
  execution_request: { input: {}, kind: "standard" },
  model_digest: "d".repeat(64),
  plan,
  schema_version: 2,
  skill: { id: "script-to-video", version: "1.0.0" },
});
const bundle = agentPlanBundleSchema.parse({
  agent_session_id: sessionId,
  bundle_digest: "b".repeat(64),
  citations: [],
  context_digest: "c".repeat(64),
  execution_request: candidate.execution_request,
  model_digest: candidate.model_digest,
  plan,
  plan_id: planId,
  prompt_digest: "e".repeat(64),
  registry_digest: "f".repeat(64),
  schema_version: 1,
  skill: candidate.skill,
  skill_set_digest: "a".repeat(64),
  status: "awaiting_approval",
}) as ValidatedAgentPlanBundleV1;
const validation = {} as PlanValidationContext;
const prepared = {
  context: {} as AgentContextV2,
  expected_model_digest: candidate.model_digest,
  request: {} as AgentPlanRequestV2,
  validation,
};

class MemorySessionStore implements AgentSessionStore {
  beforeSave: (() => Promise<void>) | undefined;
  readonly records = new Map<string, AgentSessionV1>();

  async get(id: string): Promise<AgentSessionV1 | undefined> {
    const value = this.records.get(id);
    return value === undefined ? undefined : agentSessionSchema.parse(value);
  }

  async save(session: AgentSessionV1, expectedRevision: number | null): Promise<boolean> {
    await this.beforeSave?.();
    const current = this.records.get(session.agent_session_id);
    if (
      (expectedRevision === null && current !== undefined) ||
      (expectedRevision !== null && current?.revision !== expectedRevision)
    ) {
      return false;
    }
    this.records.set(session.agent_session_id, agentSessionSchema.parse(session));
    return true;
  }
}

class FixtureValidator implements AgentPlanValidatorPort {
  revalidateCalls = 0;
  stale = false;
  validateCalls = 0;

  async validate(): Promise<ValidatedAgentPlanBundleV1> {
    this.validateCalls += 1;
    return bundle;
  }

  async revalidateBundle(): Promise<ValidatedAgentPlanBundleV1> {
    this.revalidateCalls += 1;
    if (this.stale) throw new Error("stale bundle");
    return bundle;
  }
}

class FixtureRuntime implements AgentRuntimePortV2 {
  calls = 0;
  readonly result = Promise.resolve({ candidate, status: "candidate" as const });
  signal?: AbortSignal;

  async plan(_request: AgentPlanRequestV2, _context: AgentContextV2, options: { signal: AbortSignal }) {
    this.calls += 1;
    this.signal = options.signal;
    return this.result;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function coordinatorFixture(runtime: AgentRuntimePortV2 = new FixtureRuntime()) {
  const sessions = new MemorySessionStore();
  const validator = new FixtureValidator();
  const starts: unknown[] = [];
  const links: unknown[] = [];
  const dependencies: AgentPlanningCoordinatorDependencies = {
    clock: { now: () => now },
    ids: { nextSessionId: () => sessionId },
    preparer: { async prepare() { return prepared; } },
    runtime,
    sessions,
    start: {
      async start(request, options) {
        starts.push({ options, request });
        return { pipeline_task_id: "task_started" };
      },
    },
    trace: { async append(event) { links.push(event); } },
    validation: { async current() { return validation; } },
    validator,
  };
  return {
    coordinator: new AgentPlanningCoordinator(dependencies),
    links,
    runtime,
    sessions,
    starts,
    validator,
  };
}

function approval(overrides: Record<string, unknown> = {}) {
  return agentApprovalDecisionV1Schema.parse({
    agent_session_id: sessionId,
    approval_id: "approval-1",
    budget,
    bundle_digest: bundle.bundle_digest,
    context_digest: bundle.context_digest,
    decision: "approved",
    plan_id: planId,
    schema_version: 1,
    ...overrides,
  });
}

describe("AgentPlanningCoordinator", () => {
  test("plans one candidate into an awaiting-approval session", async () => {
    const fixture = coordinatorFixture();
    const session = await fixture.coordinator.plan(goal);
    expect(session).toMatchObject({ bundle, revision: 3, status: "awaiting_approval" });
    expect(fixture.validator.validateCalls).toBe(1);
    expect((fixture.runtime as FixtureRuntime).calls).toBe(1);
  });

  test("cancels planning and ignores late model output", async () => {
    const pending = deferred<{ candidate: typeof candidate; status: "candidate" }>();
    const started = deferred<void>();
    const runtime: AgentRuntimePortV2 = {
      async plan(_request, _context, options) {
        started.resolve();
        expect(options.signal.aborted).toBe(false);
        const result = await pending.promise;
        expect(options.signal.aborted).toBe(true);
        return result;
      },
    };
    const fixture = coordinatorFixture(runtime);
    const planning = fixture.coordinator.plan(goal);
    await started.promise;
    const cancelled = await fixture.coordinator.cancel(sessionId);
    pending.resolve({ candidate, status: "candidate" });

    expect(cancelled.status).toBe("cancelled");
    await expect(planning).resolves.toMatchObject({ status: "cancelled" });
    expect(fixture.validator.validateCalls).toBe(0);
  });

  test("aborts in-flight planning and rejects new plans after disposal", async () => {
    const pending = deferred<{ candidate: typeof candidate; status: "candidate" }>();
    const started = deferred<AbortSignal>();
    const runtime: AgentRuntimePortV2 = {
      async plan(_request, _context, options) {
        started.resolve(options.signal);
        return pending.promise;
      },
    };
    const fixture = coordinatorFixture(runtime);
    const planning = fixture.coordinator.plan(goal);
    const signal = await started.promise;

    fixture.coordinator.dispose();

    expect(signal.aborted).toBe(true);
    pending.resolve({ candidate, status: "candidate" });
    await expect(planning).resolves.toMatchObject({ status: "planning" });
    expect(fixture.validator.validateCalls).toBe(0);
    await expect(fixture.coordinator.plan(goal)).rejects.toThrow("agent_coordinator_disposed");
  });

  test("owns the planning controller before the initial session write completes", async () => {
    const saveStarted = deferred<void>();
    const releaseSave = deferred<void>();
    const fixture = coordinatorFixture();
    fixture.sessions.beforeSave = async () => {
      saveStarted.resolve();
      await releaseSave.promise;
    };
    const planning = fixture.coordinator.plan(goal);
    await saveStarted.promise;

    fixture.coordinator.dispose();
    releaseSave.resolve();

    await expect(planning).resolves.toMatchObject({ status: "idle" });
    expect((fixture.runtime as FixtureRuntime).calls).toBe(0);
  });

  test("claims approval once and starts exactly one deterministic task", async () => {
    const fixture = coordinatorFixture();
    await fixture.coordinator.plan(goal);
    const decisions = await Promise.allSettled([
      fixture.coordinator.approveAndStart(approval()),
      fixture.coordinator.approveAndStart(approval({ approval_id: "approval-2" })),
    ]);

    expect(decisions.every((result) => result.status === "fulfilled")).toBe(true);
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.links).toHaveLength(1);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({
      pipeline_task_id: "task_started",
      status: "started",
    });
  });

  test("rejects stale approval binding before start", async () => {
    const fixture = coordinatorFixture();
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.approveAndStart(approval({
      context_digest: "0".repeat(64),
    }))).rejects.toThrow(/context/i);
    expect(fixture.starts).toHaveLength(0);
  });

  test("replays the persisted bundle without another runtime call and marks drift stale", async () => {
    const runtime = new FixtureRuntime();
    const fixture = coordinatorFixture(runtime);
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.replay(sessionId)).resolves.toEqual(bundle);
    expect(runtime.calls).toBe(1);
    expect(fixture.validator.revalidateCalls).toBe(1);

    fixture.validator.stale = true;
    await expect(fixture.coordinator.replay(sessionId)).rejects.toThrow(/stale/i);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({ status: "stale" });
    expect(runtime.calls).toBe(1);
  });

  test("rejects an awaiting plan without starting execution", async () => {
    const fixture = coordinatorFixture();
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.reject(sessionId)).resolves.toMatchObject({ status: "rejected" });
    expect(fixture.starts).toHaveLength(0);
  });
});
