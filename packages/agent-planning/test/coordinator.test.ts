import { schemaPlanningSelectionFixture } from "../../../tests/support/configuration-cleanup-planning-fixtures.js";
import {
  AgentPlanningFailure,
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  agentSessionSchema,
  type AgentContextV2,
  type AgentPlanCandidateV2,
  type AgentPlanRequestV2,
  type AgentRunOptions,
  type AgentRuntimePort,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  AgentExecutionStartRetryableError,
  AgentExecutionModelUnavailableError,
  AgentPlanningCoordinator,
  canonicalSha256,
  type AgentExecutionStartPort,
  type AgentExecutionRequestNormalizerPort,
  type AgentPlanningResearchPort,
  type AgentPlanValidatorPort,
  type AgentPlanningCoordinatorDependencies,
  type PreparedAgentPlanningContext,
  type AgentSessionStore,
  type PlanValidationContext,
  type ValidatedAgentPlanBundleV1,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { executionInputValidationFailure } from "../src/execution-input-validation.js";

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
const citation = {
  chunk_id: "chunk-one",
  content_digest: "9".repeat(64),
  display_label: "Reviewed brief",
  document_id: "document-one",
  scope: { id: "launch", kind: "project" as const },
};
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
  failure: Error | undefined;
  readonly failures: Error[] = [];
  receivedCandidate: AgentPlanCandidateV2 | undefined;
  revalidateCalls = 0;
  result: ValidatedAgentPlanBundleV1 | undefined;
  stale = false;
  validateCalls = 0;

  async validate(candidateValue: AgentPlanCandidateV2): Promise<ValidatedAgentPlanBundleV1> {
    this.validateCalls += 1;
    this.receivedCandidate = candidateValue;
    const queuedFailure = this.failures.shift();
    if (queuedFailure !== undefined) throw queuedFailure;
    if (this.failure !== undefined) throw this.failure;
    return this.result ?? {
      ...bundle,
      execution_request: candidateValue.execution_request,
    } as ValidatedAgentPlanBundleV1;
  }

  async revalidateBundle(): Promise<ValidatedAgentPlanBundleV1> {
    this.revalidateCalls += 1;
    if (this.stale) throw new Error("stale bundle");
    return bundle;
  }
}

class FixtureNormalizer implements AgentExecutionRequestNormalizerPort {
  calls = 0;
  failure: Error | undefined;
  result: AgentPlanCandidateV2 | undefined;

  async normalize(candidateValue: AgentPlanCandidateV2): Promise<AgentPlanCandidateV2> {
    this.calls += 1;
    if (this.failure !== undefined) throw this.failure;
    return this.result ?? candidateValue;
  }
}

class FixtureRuntime implements AgentRuntimePort {
  calls = 0;
  context?: AgentContextV2;
  readonly options: AgentRunOptions[] = [];
  readonly result = Promise.resolve({ candidate, status: "candidate" as const });
  signal?: AbortSignal;

  async plan(_request: AgentPlanRequestV2, context: AgentContextV2, options: { signal: AbortSignal }) {
    this.calls += 1;
    this.context = context;
    this.options.push(options);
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

function coordinatorFixture(
  runtime: AgentRuntimePort = new FixtureRuntime(),
  startImplementation?: AgentExecutionStartPort["start"],
  retryPendingImplementation?: AgentExecutionStartPort["retryPending"],
  preparedContext: PreparedAgentPlanningContext = prepared,
  activityRecord?: (input: unknown) => Promise<void>,
  research?: AgentPlanningResearchPort,
  recordValidationFailure?: (diagnostic: unknown) => void,
) {
  const sessions = new MemorySessionStore();
  const preparer = {
    failure: undefined as unknown,
    async prepare() {
      if (preparer.failure !== undefined) throw preparer.failure;
      return preparedContext;
    },
  };
  const validator = new FixtureValidator();
  const normalizer = new FixtureNormalizer();
  const starts: unknown[] = [];
  const links: unknown[] = [];
  const activities: unknown[] = [];
  const dependencies = {
    activities: {
      async record(input: unknown) {
        activities.push(input);
        await activityRecord?.(input);
      },
    },
    clock: { now: () => now },
    ids: { nextSessionId: () => sessionId },
    normalizer,
    ...(recordValidationFailure ? { recordValidationFailure } : {}),
    preparer,
    ...(research === undefined ? {} : { research }),
    runtime,
    sessions,
    start: {
      async retryPending(options) {
        await retryPendingImplementation?.(options);
      },
      async start(request, options) {
        starts.push({ options, request });
        if (startImplementation !== undefined) {
          return startImplementation(request, options);
        }
        return { pipeline_task_id: "task_started" };
      },
    },
    trace: { async append(event) { links.push(event); } },
    validation: { async current() { return validation; } },
    validator,
  } as AgentPlanningCoordinatorDependencies;
  return {
    activities,
    coordinator: new AgentPlanningCoordinator(dependencies),
    links,
    normalizer,
    preparer,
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
    expect(fixture.normalizer.calls).toBe(1);
    expect((fixture.runtime as FixtureRuntime).calls).toBe(1);
    expect(fixture.activities).toEqual([
      expect.objectContaining({
        activity_id: `${sessionId}.plan_generation`,
        agent_session_id: sessionId,
        kind: "plan_generation",
        status: "running",
      }),
      expect.objectContaining({
        activity_id: `${sessionId}.plan_generation`,
        detail: { request_count: 1 },
        kind: "plan_generation",
        status: "completed",
      }),
      expect.objectContaining({
        activity_id: `${sessionId}.plan_validation`,
        kind: "plan_validation",
        status: "running",
      }),
      expect.objectContaining({
        activity_id: `${sessionId}.plan_validation`,
        detail: { step_count: 1 },
        kind: "plan_validation",
        status: "completed",
      }),
    ]);
  });

  test("feeds verified research context into final planning before validation", async () => {
    const runtime = new FixtureRuntime();
    const researchedContext = { research: "verified" } as unknown as AgentContextV2;
    const calls: PreparedAgentPlanningContext[] = [];
    const fixture = coordinatorFixture(
      runtime,
      undefined,
      undefined,
      prepared,
      undefined,
      {
        async run(preparedValue) {
          calls.push(preparedValue);
          return {
            prepared: { ...preparedValue, context: researchedContext },
            request_count: 2,
            tool_call_count: 1,
          };
        },
      },
    );

    await fixture.coordinator.plan(goal);

    expect(calls).toEqual([prepared]);
    expect(runtime.context).toBe(researchedContext);
    expect(fixture.activities).toContainEqual(expect.objectContaining({
      detail: { request_count: 3 },
      kind: "plan_generation",
      status: "completed",
    }));
  });

  test("updates retained Knowledge with only citations used by the validated plan", async () => {
    const unsafeCitation = { ...citation, display_label: "/private/brief.md" };
    const preparedWithReport: PreparedAgentPlanningContext = {
      ...prepared,
      context_report: {
        knowledge: {
          citations: [unsafeCitation, { ...citation, chunk_id: "chunk-two" }],
          retained_count: 2,
          retrieved_count: 3,
        },
        skills: [],
        tools: [],
      },
    };
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      undefined,
      undefined,
      preparedWithReport,
    );
    fixture.validator.result = {
      ...bundle,
      citations: [unsafeCitation],
    } as ValidatedAgentPlanBundleV1;

    await fixture.coordinator.plan(goal);

    expect(fixture.activities).toContainEqual(expect.objectContaining({
      activity_id: `${sessionId}.knowledge_retrieval`,
      detail: {
        citations: [{ ...unsafeCitation, display_label: "Referenced source" }],
        cited_count: 1,
        retained_count: 2,
        retrieved_count: 3,
      },
      kind: "knowledge_retrieval",
      status: "completed",
    }));
  });

  test("records task start only after an approved plan actually launches", async () => {
    const fixture = coordinatorFixture();
    await fixture.coordinator.plan(goal);
    await fixture.coordinator.approveAndStart(approval());

    expect(fixture.activities.slice(-2)).toEqual([
      expect.objectContaining({
        activity_id: `${sessionId}.task_start`,
        kind: "task_start",
        status: "running",
      }),
      expect.objectContaining({
        activity_id: `${sessionId}.task_start`,
        detail: { pipeline_task_id: "task_started" },
        kind: "task_start",
        status: "completed",
      }),
    ]);
  });

  test("normalizes exactly once before validating and persisting the candidate", async () => {
    const fixture = coordinatorFixture();
    const normalizedCandidate = agentPlanCandidateV2Schema.parse({
      ...candidate,
      execution_request: {
        input: { normalized: true },
        kind: "standard",
      },
    });
    fixture.normalizer.result = normalizedCandidate;

    const session = await fixture.coordinator.plan(goal);

    expect(fixture.normalizer.calls).toBe(1);
    expect(fixture.validator.receivedCandidate).toEqual(normalizedCandidate);
    expect(session.bundle?.execution_request).toEqual(
      normalizedCandidate.execution_request,
    );
    expect(session.bundle?.execution_request).not.toEqual(
      candidate.execution_request,
    );
  });

  test.each(["distinct", "identical"] as const)("bounds real planner feedback for an ambiguous continuous-shot voice pin with %s role voices", async voices => {
    const { productionFixture, digest } = await import("../../application/test/production-snapshot-fixture.js");
    const { productionAuthoringFixture } = await import("../../application/test/production-authoring-fixture.js");
    const { shortDramaPipelineInputSchema } = await import("@onepix/application");
    const { creationPlanningWorkSnapshot, PlanValidator } = await import("@onepix/agent-planning");
    const { createAgentCreationReviewedDataset } = await import("./fixtures/agent-creation-cases.js");
    const reviewed = (await createAgentCreationReviewedDataset()).valid_cases[0]!;
    const document = productionFixture().document, input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
    if (input.screenplay.kind !== "inline") throw Error("Inline canonical fixture required");
    const voice = input.characters[0]!.voice!, invariant = input.asset_preparation.plan.assets[0]!.definition.invariants[0]!.value;
    if (voices === "identical") input.characters[1]!.voice = structuredClone(voice);
    input.screenplay.value.scenes[0]!.utterances.push({ ...input.screenplay.value.scenes[0]!.utterances[0]!, utterance_id: "line_A_return", text: "第三句仍属于原角色。" });
    input.shots[0]!.dialogue_cues = ["line_A", "line_B", "line_A_return"].map(utterance_id => ({ utterance_id, delivery: "on_screen" as const }));
    input.shots[0]!.speaker_targets = [{ slot: "left", instance_id: "person_A" }, { slot: "right", instance_id: "person_B" }];
    for (const shot of input.shots.slice(1)) { shot.dialogue_cues = []; shot.speaker_targets = []; }
    document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [{ id: "original_speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true }], requirements: [
      { id: "lead", kind: "character", shot_ids: ["S1"], invariants: invariant, visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["A"] } },
    ] };
    document.shots[0]!.continuity = { visuals: [], voice_pin_id: "original_speaker" };
    input.work = { id: document.id, revision: document.revision, digest: digest(document) };
    const snapshot = await creationPlanningWorkSnapshot(document), original = structuredClone({ document, input });
    const pipeline = { id: "short-drama", version: "1.0.0" as const };
    const request = agentPlanRequestV2Schema.parse({ ...reviewed.request, agent_session_id: sessionId, pipeline, constraints: { creation_work: snapshot! } });
    const context = { ...reviewed.context, agent_session_id: sessionId, available_pipelines: [pipeline] };
    context.registry_digest = await canonicalSha256({ capability_catalog: context.capability_catalog, pipelines: context.available_pipelines, skills: context.available_skills, tools: context.available_tools });
    const { context_digest: _oldDigest, ...contextBody } = context;
    context.context_digest = await canonicalSha256(contextBody);
    const nativeCandidate = agentPlanCandidateV2Schema.parse({ ...reviewed.candidate, execution_request: { kind: "short-drama", input }, plan: { ...reviewed.candidate.plan, pipeline, constraints: request.constraints } });
    const actualValidation = { context, request, expected_model_digest: nativeCandidate.model_digest };
    const runOptions: AgentRunOptions[] = [], observations: unknown[] = [];
    const runtime: AgentRuntimePort = { plan: async (_request, _context, options) => { runOptions.push(options); return { candidate: nativeCandidate, status: "candidate" }; } };
    const fixture = coordinatorFixture(runtime, undefined, undefined, { context, request, expected_model_digest: nativeCandidate.model_digest, validation: actualValidation }, undefined, undefined, event => observations.push(event));
    fixture.validator.validate = value => new PlanValidator().validate(value, actualValidation);
    const result = await fixture.coordinator.plan(goal);
    const feedback = { schema_version: 1, boundary: "validation", kind: "guard", guard: "native_continuity_voice_pin_ambiguous", shot_number: 1 };
    expect(result).toMatchObject({ status: "failed", error: { code: "invalid_model_output", diagnostic: { reason: "model_output_schema_mismatch", planning_feedback: feedback } } });
    expect(runOptions).toHaveLength(2);
    expect(runOptions[1]).toMatchObject({ validation_retry: "model_output_schema_mismatch", planning_feedback: feedback });
    expect(observations).toEqual([1, 2].map(attempt => ({ ...feedback, agent_session_id: sessionId, attempt })));
    expect(result.goal_request.budget).toEqual(goal.budget);
    expect(fixture.starts).toEqual([]);
    expect({ document, input }).toEqual(original);
  });

  test("retries a schema-valid model candidate after deterministic validation rejects it", async () => {
    const runtime = new FixtureRuntime();
    const fixture = coordinatorFixture(runtime);
    fixture.validator.failures.push(new Error("Candidate constraints do not match the planning request"));

    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({
      bundle,
      status: "awaiting_approval",
    });

    expect(runtime.calls).toBe(2);
    expect(fixture.normalizer.calls).toBe(2);
    expect(fixture.validator.validateCalls).toBe(2);
    expect(runtime.options[1]).toMatchObject({
      validation_retry: "model_output_schema_mismatch",
      planning_feedback: { schema_version: 1, boundary: "validation", kind: "guard", guard: "candidate_constraints_mismatch" },
    });
  });

  test.each([
    ["Planning must preserve original locked stable shot identities", "locked_shot_identity_mismatch"],
    ["Planning must preserve the original locked shot frame clock", "locked_shot_clock_mismatch"],
    ["Candidate constraints do not match the planning request", "candidate_constraints_mismatch"],
    ["Candidate Tool is not registered: private-secret-tool@secret", "tool_not_registered"],
    ["Planning must use short-drama to realize required continuity preparation", "required_continuity_pipeline_mismatch"],
    ["Planning must preserve original continuity shot identities in the native recipe", "native_continuity_shot_identity_mismatch"],
    ["Planning must preserve the original work reference", "native_work_identity_mismatch"],
    ["Planning must preserve original locked continuity shot identities", "locked_continuity_shot_identity_mismatch"],
    ["Planning must preserve conditioned generation for required continuity inputs", "continuity_generation_required"],
  ])("records only a finite validation guard for %s", async (message, guard) => {
    const records: unknown[] = [];
    const fixture = coordinatorFixture(undefined, undefined, undefined, prepared, undefined, undefined, event => records.push(event));
    fixture.validator.failures.push(Error(message));
    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({ status: "awaiting_approval" });
    expect(records).toEqual([{ schema_version: 1, agent_session_id: sessionId, attempt: 1, boundary: "validation", kind: "guard", guard }]);
    expect(JSON.stringify(records)).not.toContain("private-secret");
  });

  test("records schema-owned paths without Zod messages, arbitrary keys, rejected values or stacks", async () => {
    const secret = "sk-private-secret-candidate";
    const records: unknown[] = [];
    const fixture = coordinatorFixture(undefined, undefined, undefined, prepared, undefined, undefined, event => records.push(event));
    fixture.validator.failures.push(new z.ZodError([{ code: "custom", path: ["execution_request", "input", "authoring", "shots", 0, secret], message: secret, params: { value: secret } }, { code: "custom", path: ["execution_request", "input", "video", "dialogue_route"], message: secret }]));
    await fixture.coordinator.plan(goal);
    expect(records).toEqual([{ schema_version: 1, agent_session_id: sessionId, attempt: 1, boundary: "validation", kind: "validation", issues: [{ code: "custom", path: ["execution_request", "input", "authoring", "shots", 0, "field"] }, { code: "custom", path: ["execution_request", "input", "video", "dialogue_route"] }] }]);
    expect(JSON.stringify(records)).not.toContain(secret);
  });

  test("classifies unknown normalizer errors as internal without repeating model generation", async () => {
    const records: unknown[] = [];
    const fixture = coordinatorFixture(undefined, undefined, undefined, prepared, undefined, undefined, event => records.push(event));
    fixture.normalizer.failure = Error("sk-secret-unknown https://secret.example/token");
    const session = await fixture.coordinator.plan(goal);
    expect(session).toMatchObject({ status: "failed", error: { code: "internal_error", diagnostic: { reason: "unexpected_internal_failure", planning_feedback: { schema_version: 1, boundary: "normalization", kind: "unexpected" } } } });
    expect(records).toEqual([{ schema_version: 1, agent_session_id: sessionId, attempt: 1, boundary: "normalization", kind: "unexpected" }]);
    expect((fixture.runtime as FixtureRuntime).calls).toBe(1);
    expect(JSON.stringify(records)).not.toContain("secret");
    expect(JSON.stringify(session)).not.toContain("secret");
  });

  test("feeds preserved execution input issues into the existing retry and persists them on exhaustion", async () => {
    const runtime = new FixtureRuntime();
    const fixture = coordinatorFixture(runtime);
    const error = new z.ZodError([{ code: "invalid_type", expected: "array", path: ["authoring", "shots"], message: "private rejected value" }]);
    fixture.normalizer.failure = executionInputValidationFailure(error, ["input"]);
    const session = await fixture.coordinator.plan(goal);
    const feedback = { schema_version: 1, boundary: "normalization", kind: "validation", issues: [{ code: "invalid_type", expected_type: "array", path: ["execution_request", "input", "authoring", "shots"] }] };
    expect(runtime.options[1]).toMatchObject({ planning_feedback: feedback, input_repair_candidate: candidate });
    expect(session).toMatchObject({ status: "failed", error: { diagnostic: { planning_feedback: feedback } } });
    expect(runtime.calls).toBe(2);
    expect(JSON.stringify(session)).not.toContain("private rejected");
  });

  test.each(["field", "guard", "newer", "disabled"] as const)("retains relevant %s feedback when planning fails after deterministic rejection", async (kind) => {
    const field = {
      schema_version: 1 as const, boundary: "validation" as const, kind: "validation" as const,
      issues: [{ code: "invalid_type" as const, expected_type: "array" as const, path: ["execution_request", "input", "authoring", "shots"] }],
    };
    const guard = { schema_version: 1 as const, boundary: "validation" as const, kind: "guard" as const, guard: "candidate_constraints_mismatch" as const };
    const newer = { schema_version: 1 as const, boundary: "execution_input" as const, kind: "validation" as const, issues: [{ code: "invalid_value" as const, path: ["execution_request", "input", "template"] }] };
    const provider = new AgentPlanningFailure({
      code: "provider_error", retryable: false, diagnostic: {
        schema_version: 1, stage: "model_planning", reason: "provider_timeout",
        ...(kind === "newer" ? { planning_feedback: newer } : {}),
      },
    });
    const calls: AgentRunOptions[] = [];
    const fixture = coordinatorFixture({ async plan(_request, _context, options) {
      calls.push(options);
      if (calls.length === 1) return { status: "candidate", candidate };
      if (kind === "disabled") return { status: "disabled", reason: "agent_disabled" };
      throw provider;
    } });
    fixture.validator.failures.push(kind === "guard" || kind === "disabled"
      ? Error("Candidate constraints do not match the planning request")
      : new z.ZodError([{ code: "invalid_type", expected: "array", path: field.issues[0]!.path, message: "private candidate" }]));
    const expected = {
      code: kind === "disabled" ? "agent_disabled" : "provider_error",
      retryable: false,
      diagnostic: {
        schema_version: 1, stage: "model_planning", reason: kind === "disabled" ? "agent_unavailable" : "provider_timeout",
        planning_feedback: kind === "newer" ? newer : kind === "field" ? field : guard,
      },
    };
    const session = await fixture.coordinator.plan(goal);
    expect(session).toMatchObject({ status: "failed", error: expected });
    expect(fixture.activities.at(-1)).toMatchObject({ kind: "plan_generation", status: "failed", error: expected });
    expect(JSON.stringify(session)).not.toContain("private candidate");
    expect(fixture.validator.validateCalls).toBe(1);
    expect(calls).toHaveLength(2);
    expect(fixture.starts).toEqual([]);
  });

  test("a failing diagnostic sink cannot change the successful existing validation retry", async () => {
    let writes = 0;
    const fixture = coordinatorFixture(undefined, undefined, undefined, prepared, undefined, undefined, () => { writes++; throw Error("diagnostic_store_unavailable"); });
    fixture.validator.failures.push(Error("Candidate constraints do not match the planning request"));
    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({ status: "awaiting_approval" });
    expect(writes).toBe(1);
  });

  test("does not repeat provider-managed planning tools after deterministic validation rejects", async () => {
    const runtime = new FixtureRuntime();
    const fixture = coordinatorFixture(runtime, undefined, undefined, {
      ...prepared,
      request: {
        ...prepared.request,
        managed_tools: { max_calls: 1, tools: ["web_search"] },
      },
    });
    fixture.validator.failures.push(new Error("Candidate constraints do not match the planning request"));

    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({
      error: {
        code: "invalid_model_output",
        diagnostic: { reason: "model_output_schema_mismatch" },
      },
      status: "failed",
    });
    expect(runtime.calls).toBe(1);
  });

  test("persists only the closed missing capability when execution validation fails", async () => {
    const fixture = coordinatorFixture();
    fixture.validator.failure = new AgentExecutionModelUnavailableError("speech");

    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({
      error: {
        capability: "speech",
        code: "execution_model_unavailable",
        diagnostic: {
          reason: "execution_model_unavailable",
          schema_version: 1,
          stage: "plan_validation",
        },
        retryable: false,
      },
      status: "failed",
    });
  });

  test("preserves a typed assembly failure diagnostic", async () => {
    const fixture = coordinatorFixture();
    fixture.preparer.failure = new AgentPlanningFailure({
      code: "unavailable",
      diagnostic: {
        reason: "agent_unavailable",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    });

    expect((await fixture.coordinator.plan(goal)).error).toEqual({
      code: "unavailable",
      diagnostic: {
        reason: "agent_unavailable",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    });
  });

  test("uses a closed assembly fallback without persisting thrown secrets", async () => {
    const fixture = coordinatorFixture();
    fixture.preparer.failure = new Error("assembly leaked sk-secret-value");

    const session = await fixture.coordinator.plan(goal);
    expect(session.error).toEqual({
      code: "internal_error",
      diagnostic: {
        reason: "unexpected_internal_failure",
        schema_version: 1,
        stage: "context_assembly",
      },
      retryable: true,
    });
    expect(JSON.stringify(session)).not.toContain("sk-secret-value");
  });

  test("uses the closed Provider fallback for an untyped runtime error", async () => {
    const fixture = coordinatorFixture({
      async plan() { throw new Error("provider leaked sk-secret-value"); },
    });

    const session = await fixture.coordinator.plan(goal);
    expect(session.error).toEqual({
      code: "provider_error",
      diagnostic: {
        reason: "provider_request_failed",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    });
    expect(JSON.stringify(session)).not.toContain("sk-secret-value");
    expect(fixture.activities.at(-1)).toEqual(expect.objectContaining({
      error: session.error,
      kind: "plan_generation",
      status: "failed",
    }));
  });

  test("does not let an activity sink failure replace the planning result", async () => {
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      undefined,
      undefined,
      prepared,
      async () => { throw new Error("activity_store_failed"); },
    );

    await expect(fixture.coordinator.plan(goal)).resolves.toMatchObject({
      bundle,
      status: "awaiting_approval",
    });
  });

  test("uses the closed internal fallback for an unknown validator failure", async () => {
    const fixture = coordinatorFixture();
    fixture.validator.failure = new Error("candidate leaked sk-secret-value");

    expect((await fixture.coordinator.plan(goal)).error).toEqual({
      code: "internal_error",
      diagnostic: {
        reason: "unexpected_internal_failure",
        schema_version: 1,
        stage: "plan_validation",
        planning_feedback: { schema_version: 1, boundary: "validation", kind: "unexpected" },
      },
      retryable: true,
    });
  });

  test("cancels planning and ignores late model output", async () => {
    const pending = deferred<{ candidate: typeof candidate; status: "candidate" }>();
    const started = deferred<void>();
    let releases = 0;
    const runtime: AgentRuntimePort = {
      async plan(_request, _context, options) {
        started.resolve();
        expect(options.signal.aborted).toBe(false);
        const result = await pending.promise;
        expect(options.signal.aborted).toBe(true);
        return result;
      },
    };
    const fixture = coordinatorFixture(runtime, undefined, undefined, {
      ...prepared,
      release() { releases += 1; },
      runtime,
    });
    const planning = fixture.coordinator.plan(goal);
    await started.promise;
    const cancelled = await fixture.coordinator.cancel(sessionId);
    pending.resolve({ candidate, status: "candidate" });

    expect(cancelled.status).toBe("cancelled");
    await expect(planning).resolves.toMatchObject({ status: "cancelled" });
    expect(fixture.validator.validateCalls).toBe(0);
    expect(releases).toBe(1);
    expect(fixture.activities.at(-1)).toEqual(expect.objectContaining({
      kind: "plan_generation",
      status: "interrupted",
    }));
  });

  test("aborts in-flight planning and rejects new plans after disposal", async () => {
    const pending = deferred<{ candidate: typeof candidate; status: "candidate" }>();
    const started = deferred<AbortSignal>();
    const runtime: AgentRuntimePort = {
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

  test("starts the immutable reviewed bundle even when new authoring normalization becomes unavailable", async () => {
    const fixture=coordinatorFixture(),planned=await fixture.coordinator.plan(goal),original=structuredClone(planned.bundle!.execution_request);
    fixture.normalizer.failure=Error("authoring owner no longer available");
    await expect(fixture.coordinator.approveAndStart(approval())).resolves.toMatchObject({status:"started"});
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.starts[0]).toMatchObject({request:original});
  });

  test("claims approval once and starts exactly one deterministic task", async () => {
    const fixture = coordinatorFixture();
    await fixture.coordinator.plan(goal);
    const decisions = await Promise.allSettled([
      fixture.coordinator.approveAndStart(approval()),
      fixture.coordinator.approveAndStart(approval({ approval_id: "approval-2" })),
    ]);

    expect(decisions.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.starts[0]).toMatchObject({
      options: {
        approval: {
          agent_session_id: sessionId,
          approval_id: "approval-1",
          bundle_digest: bundle.bundle_digest,
          context_digest: bundle.context_digest,
          plan_id: bundle.plan_id,
        },
      },
    });
    expect(fixture.links).toHaveLength(1);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({
      pipeline_task_id: "task_started",
      status: "started",
    });
    await expect(fixture.coordinator.approveAndStart(approval({
      approval_id: "approval-2",
    }))).rejects.toThrow(/approval ID/i);
  });

  test("does not append a trace when another transition wins completion persistence", async () => {
    let fixture!: ReturnType<typeof coordinatorFixture>;
    fixture = coordinatorFixture(new FixtureRuntime(), async () => {
      const starting = await fixture.sessions.get(sessionId);
      if (starting === undefined) throw new Error("missing starting session");
      const { approval_id: _approvalId, ...cancelled } = starting;
      fixture.sessions.records.set(sessionId, agentSessionSchema.parse({
        ...cancelled,
        revision: starting.revision + 1,
        status: "cancelled",
        updated_at: now,
      }));
      return { pipeline_task_id: "task_lost_completion_cas" };
    });
    await fixture.coordinator.plan(goal);

    await expect(fixture.coordinator.approveAndStart(approval())).resolves.toMatchObject({
      status: "cancelled",
    });

    expect(fixture.starts).toHaveLength(1);
    expect(fixture.links).toHaveLength(0);
  });

  test("re-enters a typed retryable start and coalesces exact concurrent approvals", async () => {
    const retryEntered = deferred<void>();
    const retryRelease = deferred<void>();
    let attempts = 0;
    let cleanupAttempts = 0;
    let retryValidated = false;
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      async () => {
        attempts += 1;
        if (attempts === 1) throw new AgentExecutionStartRetryableError();
        if (!retryValidated) throw new Error("start bypassed stale validation");
        retryEntered.resolve();
        await retryRelease.promise;
        return { pipeline_task_id: "task_retried" };
      },
      async () => {
        cleanupAttempts += 1;
      },
    );
    await fixture.coordinator.plan(goal);

    const firstFailure = await captureFailure(
      fixture.coordinator.approveAndStart(approval()),
    );
    expect(firstFailure).toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(firstFailure.cause).toBeUndefined();
    expect(firstFailure.message).toBe("agent_execution_start_retryable");
    expect(firstFailure.stack).toBe(
      "AgentExecutionStartRetryableError: agent_execution_start_retryable",
    );
    expect(JSON.stringify(firstFailure)).toBe("{}");
    const starting = await fixture.sessions.get(sessionId);
    expect(starting).toMatchObject({ status: "starting" });
    expect(starting).not.toHaveProperty("error");

    await expect(fixture.coordinator.approveAndStart(approval({
      approval_id: "approval-2",
    }))).rejects.toThrow(/approval ID/i);
    expect(attempts).toBe(1);
    expect(cleanupAttempts).toBe(0);

    fixture.validator.stale = true;
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toThrow(/stale/i);
    expect(attempts).toBe(1);
    expect(cleanupAttempts).toBe(1);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({ status: "starting" });
    fixture.validator.stale = false;
    retryValidated = true;

    const firstRetry = fixture.coordinator.approveAndStart(approval());
    const concurrentRetry = fixture.coordinator.approveAndStart(approval({
      approval_id: "approval-2",
    }));
    await retryEntered.promise;
    await expect(fixture.coordinator.approveAndStart(approval({
      context_digest: "0".repeat(64),
    }))).rejects.toThrow(/binding/i);
    expect(attempts).toBe(2);
    expect(cleanupAttempts).toBe(2);
    expect(fixture.starts).toHaveLength(2);
    retryRelease.resolve();

    await expect(concurrentRetry).rejects.toThrow(/binding/i);
    const retried = await firstRetry;
    expect(retried).toEqual(
      expect.objectContaining({ pipeline_task_id: "task_retried", status: "started" }),
    );
    expect(fixture.links).toHaveLength(1);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({
      pipeline_task_id: "task_retried",
      status: "started",
    });
  });

  test("drains retained cleanup before cancelling a retryable starting session", async () => {
    let cleanupAttempts = 0;
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      async () => {
        throw new AgentExecutionStartRetryableError();
      },
      async () => {
        cleanupAttempts += 1;
      },
    );
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    await expect(fixture.coordinator.cancel(sessionId)).resolves.toMatchObject({
      status: "cancelled",
    });

    expect(cleanupAttempts).toBe(1);
    expect(fixture.starts).toHaveLength(1);
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toThrow(/cannot start from cancelled/i);
  });

  test("serializes cancellation with successful cleanup and prevents a late start", async () => {
    const cleanupEntered = deferred<void>();
    const cleanupRelease = deferred<void>();
    let cleanupAttempts = 0;
    let startAttempts = 0;
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      async () => {
        startAttempts += 1;
        if (startAttempts === 1) throw new AgentExecutionStartRetryableError();
        return { pipeline_task_id: "task_started_too_late" };
      },
      async () => {
        cleanupAttempts += 1;
        if (cleanupAttempts === 1) {
          cleanupEntered.resolve();
          await cleanupRelease.promise;
        }
      },
    );
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    const retry = fixture.coordinator.approveAndStart(approval());
    await cleanupEntered.promise;
    const cancellation = fixture.coordinator.cancel(sessionId);
    cleanupRelease.resolve();

    await expect(retry).resolves.toMatchObject({ status: "starting" });
    await expect(cancellation).resolves.toMatchObject({ status: "cancelled" });
    expect(cleanupAttempts).toBe(2);
    expect(startAttempts).toBe(1);
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.links).toHaveLength(0);
  });

  test("keeps cleanup reachable when cancellation overlaps retryable failure", async () => {
    const cleanupEntered = deferred<void>();
    const cleanupRelease = deferred<void>();
    let cleanupAttempts = 0;
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      async () => {
        throw new AgentExecutionStartRetryableError();
      },
      async () => {
        cleanupAttempts += 1;
        if (cleanupAttempts === 1) {
          cleanupEntered.resolve();
          await cleanupRelease.promise;
        }
        if (cleanupAttempts < 3) throw new AgentExecutionStartRetryableError();
      },
    );
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    const retry = fixture.coordinator.approveAndStart(approval());
    await cleanupEntered.promise;
    const cancellation = fixture.coordinator.cancel(sessionId);
    cleanupRelease.resolve();

    await expect(retry).rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    await expect(cancellation).rejects.toBeInstanceOf(AgentExecutionStartRetryableError);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({ status: "starting" });
    expect(cleanupAttempts).toBe(2);
    expect(fixture.starts).toHaveLength(1);

    await expect(fixture.coordinator.cancel(sessionId)).resolves.toMatchObject({
      status: "cancelled",
    });
    expect(cleanupAttempts).toBe(3);
  });

  test("reports terminal retained cleanup while completing cancellation", async () => {
    const cleanupFailure = new Error("terminal cleanup failure");
    let cleanupAttempts = 0;
    const fixture = coordinatorFixture(
      new FixtureRuntime(),
      async () => {
        throw new AgentExecutionStartRetryableError();
      },
      async () => {
        cleanupAttempts += 1;
        throw cleanupFailure;
      },
    );
    await fixture.coordinator.plan(goal);
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toBeInstanceOf(AgentExecutionStartRetryableError);

    await expect(fixture.coordinator.cancel(sessionId)).rejects.toBe(cleanupFailure);

    expect(cleanupAttempts).toBe(1);
    expect(await fixture.sessions.get(sessionId)).toMatchObject({ status: "cancelled" });
    await expect(fixture.coordinator.approveAndStart(approval()))
      .rejects.toThrow(/cannot start from cancelled/i);
  });

  test("keeps an unclassified execution-start failure terminal", async () => {
    const primary = new Error("ordinary start failure");
    const fixture = coordinatorFixture(new FixtureRuntime(), async () => {
      throw primary;
    });
    await fixture.coordinator.plan(goal);

    await expect(fixture.coordinator.approveAndStart(approval())).rejects.toBe(primary);

    expect(await fixture.sessions.get(sessionId)).toMatchObject({
      error: {
        code: "internal_error",
        diagnostic: {
          reason: "unexpected_internal_failure",
          schema_version: 1,
          stage: "task_start",
        },
        retryable: true,
      },
      status: "failed",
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

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error("expected Error rejection");
  }
  throw new Error("expected promise rejection");
}

test("claims an original admitted planning session before prepare and preserves submitted identity when final goal differs", async () => {
  const runtime = new FixtureRuntime();
  const fixture = coordinatorFixture(runtime);
  const originalRequest = {
    kind: "agent_plan" as const, schema_version: 1 as const, plan_operation_id: "original_plan",
    request: goal, workspace: { display_title: "Original plan", output_policy: "global" as const },
  };
  const admission = {
    schema_version: 1 as const,
    submitted_goal: goal,
    submitted_goal_digest: await canonicalSha256(goal),
    host_selection: schemaPlanningSelectionFixture(originalRequest),
    original_request: originalRequest,
  };
  const claim = await fixture.coordinator.claimPlanningSession(sessionId, goal, admission);
  expect(claim.created).toBe(true);
  expect(claim.session).toMatchObject({status:"idle",goal_request:goal,planning_admission:admission});
  expect(runtime.calls).toBe(0);
  fixture.preparer.failure = new Error("Original prepare sentinel");
  const finalGoal = {...goal, source_guidance_context: {scope: {kind: "global" as const}, attachment_selection: {owner_id: admission.host_selection.owner_id, plan_operation_id: admission.host_selection.plan_operation_id, selection_digest: admission.host_selection.selection_digest}}};
  const result = await fixture.coordinator.planClaimed(sessionId, finalGoal);
  expect(result.status).toBe("failed");
  expect(result.planning_admission).toEqual(admission);
  expect(result.goal_request).toEqual(finalGoal);
  expect(result.authoritative_goal_digest).toMatch(/^[a-f0-9]{64}$/u);
  const duplicate = await fixture.coordinator.claimPlanningSession(sessionId, goal, admission);
  expect(duplicate.created).toBe(false);
  expect(duplicate.session).toEqual(result);
  await expect(fixture.coordinator.claimPlanningSession(sessionId, {...goal,goal:"Changed original"}, admission))
    .rejects.toThrow("planning_original_request_conflict");
  await expect(fixture.coordinator.planClaimed(sessionId, finalGoal))
    .rejects.toThrow("planning_original_session_not_claimable");
  expect(runtime.calls).toBe(0);
});


test("known availability refusal cannot settle a foreign admission or a session that already attempted preparation", async () => {
  const fixture = coordinatorFixture();
  const original = { kind: "agent_plan" as const, schema_version: 1 as const,
    plan_operation_id: "original_refusal", workspace: { display_title: "Original", output_policy: "global" as const }, request: goal };
  const admission = { schema_version: 1 as const, host_selection: schemaPlanningSelectionFixture(original),
    original_request: original, submitted_goal: goal, submitted_goal_digest: await canonicalSha256(goal) };
  const claim = await fixture.coordinator.claimPlanningSession(sessionId, goal, admission);
  await expect(fixture.coordinator.refuseClaimedPlanningSession(sessionId, {
    ...admission, host_selection: { ...admission.host_selection, owner_id: "foreign_owner" },
  })).rejects.toThrow();
  expect(await fixture.sessions.get(sessionId)).toEqual(claim.session);
  const result = await fixture.coordinator.refuseClaimedPlanningSession(sessionId, admission);
  expect(result).toMatchObject({ status: "failed", error: { code: "unavailable", diagnostic: { reason: "agent_unavailable" } } });
  expect(result.goal_request).toEqual(goal);
  expect(result.planning_admission).toEqual(admission);
  await expect(fixture.coordinator.refuseClaimedPlanningSession(sessionId, admission)).rejects.toThrow("planning_original_session_not_claimable");
  const second = coordinatorFixture();
  await second.coordinator.claimPlanningSession(sessionId, goal, admission);
  second.preparer.failure = Error("Already attempted original preparation");
  const preparedFailure = await second.coordinator.planClaimed(sessionId, goal);
  await expect(second.coordinator.refuseClaimedPlanningSession(sessionId, admission)).rejects.toThrow("planning_original_session_not_claimable");
  expect(await second.sessions.get(sessionId)).toEqual(preparedFailure);
});
