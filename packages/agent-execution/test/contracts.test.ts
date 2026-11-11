import { describe, expect, it } from "vitest";

import {
  agentLearningContextSchema,
  agentTaskSchema,
  agentApprovalGrantSchema,
  managerDecisionSchema,
  parseAgentRunRequest,
  type AgentTaskV1,
  workerDecisionSchema,
} from "../src/index.js";

const RUN_ID = `run_${"a".repeat(32)}`;
const FIRST_TASK_ID = `agtask_${"b".repeat(32)}`;
const SECOND_TASK_ID = `agtask_${"c".repeat(32)}`;

function task(id: string, dependsOn: readonly string[] = []): AgentTaskV1 {
  return {
    allocated_write_paths: [],
    allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
    depends_on: [...dependsOn],
    goal: `Complete ${id}`,
    id,
    max_retries: 1,
    max_turns: 4,
    required_artifact_kinds: ["video"],
    skill: { id: "script-to-video", version: "1.0.0" },
    worker_role: "script-to-video-worker",
  };
}

function request() {
  const budget = {
    max_approval_points: 2,
    max_cost_microunits: 100_000,
    max_time_ms: 120_000,
    max_tool_calls: 12,
  };
  return {
    approval: {
      approval_id: "approval-contract-test",
      approved_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      budget,
      bundle_digest: "d".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: true,
      max_parallel_workers: 2,
    },
    budget,
    goal: "Create and verify a launch video.",
    learning_context: {
      admitted_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      configuration_facts: [],
      library_scope: { kind: "global" as const },
      pipeline: { id: "standard", version: "1.0.0" },
      render_styles: [],
      schema_version: 1 as const,
      skills: [{ id: "script-to-video", version: "1.0.0" }],
      template_bundles: [],
    },
    required_artifact_kinds: ["video"],
    run_id: RUN_ID,
    schema_version: 1,
    tasks: [task(FIRST_TASK_ID), task(SECOND_TASK_ID, [FIRST_TASK_ID])],
  };
}

describe("Agent execution contracts", () => {
  it("accepts only bounded typed configuration facts for the complete command matrix", () => {
    const projectId = `project_${"p".repeat(26)}`;
    const renderStyleId = `render_style_${"r".repeat(26)}`;
    const scope = { kind: "project" as const, project_id: projectId };
    const facts = [
      { command: "render-style.list" },
      { base_bundle: { digest: "a".repeat(64), id: "onepix.16x9.review", version: "1.0.0" }, command: "render-style.create" },
      { command: "render-style.update", expected_revision: 4, render_style_id: renderStyleId },
      { command: "render-style.remove", expected_revision: 4, render_style_id: renderStyleId },
      { command: "library.read", library_kind: "knowledge", scope },
      { command: "library.draft-upsert", expected_revision: null, record_id: "knowledge.review", record_kind: "knowledge-document", scope },
      { command: "library.change-request", expected_revision: 5, library_kind: "knowledge", operation: "disable", record_id: "knowledge.review", scope },
    ] as const;
    const parsed = agentLearningContextSchema.parse({
      ...request().learning_context,
      admitted_commands: facts.map((fact) => ({ id: fact.command, version: "1.0.0" as const })),
      configuration_facts: facts,
      library_scope: scope,
      pipeline: undefined,
    });
    expect(parsed.configuration_facts).toEqual(facts);
    expect(Object.isFrozen(parsed.configuration_facts)).toBe(true);
    expect(() => agentLearningContextSchema.parse({
      ...parsed,
      configuration_facts: [{
        ...facts[5],
        content: "raw body must never enter learning evidence",
      }],
    })).toThrow();
    expect(() => agentLearningContextSchema.parse({
      ...parsed,
      configuration_facts: [facts[4], facts[4]],
    })).toThrow(/duplicate/iu);
    expect(() => agentLearningContextSchema.parse({
      ...parsed,
      configuration_facts: [{
        ...facts[4],
        scope: { kind: "global" },
      }],
    })).toThrow(/scope/iu);
    expect(() => agentLearningContextSchema.parse({
      ...parsed,
      configuration_facts: facts.slice(0, -1),
    })).toThrow(/exact/iu);
    expect(() => agentLearningContextSchema.parse({
      ...request().learning_context,
      admitted_commands: [
        ...request().learning_context.admitted_commands,
        { id: "render-style.list", version: "1.0.0" },
      ],
      configuration_facts: [{ command: "render-style.list" }],
    })).toThrow(/pipeline/iu);
  });

  it("accepts a bounded acyclic manager/worker run", () => {
    const parsed = parseAgentRunRequest(request());

    expect(parsed.run_id).toBe(RUN_ID);
    expect(parsed.tasks.map((entry) => entry.id)).toEqual([FIRST_TASK_ID, SECOND_TASK_ID]);
  });

  it("rejects dependency cycles and unknown dependencies", () => {
    const cyclic = request();
    cyclic.tasks = [task(FIRST_TASK_ID, [SECOND_TASK_ID]), task(SECOND_TASK_ID, [FIRST_TASK_ID])];
    expect(() => parseAgentRunRequest(cyclic)).toThrow("cycle");

    const missing = request();
    missing.tasks = [task(FIRST_TASK_ID, [`agtask_${"d".repeat(32)}`])];
    expect(() => parseAgentRunRequest(missing)).toThrow("unknown dependency");
  });

  it("rejects duplicate task IDs, unknown fields, and unsafe write paths", () => {
    const duplicate = request();
    duplicate.tasks = [task(FIRST_TASK_ID), task(FIRST_TASK_ID)];
    expect(() => parseAgentRunRequest(duplicate)).toThrow("duplicate");

    expect(() => parseAgentRunRequest({ ...request(), shell: true })).toThrow();

    const unsafe = request();
    unsafe.tasks = [{ ...task(FIRST_TASK_ID), allocated_write_paths: ["../escape.json"] }];
    expect(() => parseAgentRunRequest(unsafe)).toThrow();
  });

  it("rejects a run whose budget is broader than its root approval", () => {
    const widened = request();
    widened.budget = { ...widened.budget, max_tool_calls: widened.budget.max_tool_calls + 1 };
    expect(() => parseAgentRunRequest(widened)).toThrow("approval grant");
  });

  it("rejects non-JSON command payloads", () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(() => workerDecisionSchema.parse({
      request: {
        command: { id: "pipeline.execute", version: "1.0.0" },
        command_id: `cmd_${"e".repeat(32)}`,
        input: cyclic,
        schema_version: 1,
        task_id: FIRST_TASK_ID,
      },
      schema_version: 1,
      type: "command",
    })).toThrow();
  });

  it("keeps manager and worker decisions closed and role-specific", () => {
    expect(managerDecisionSchema.parse({
      reason: "Ready dependency",
      schema_version: 1,
      task_id: FIRST_TASK_ID,
      type: "delegate",
    }).type).toBe("delegate");
    expect(workerDecisionSchema.parse({
      request: {
        command: { id: "pipeline.execute", version: "1.0.0" },
        command_id: `cmd_${"e".repeat(32)}`,
        idempotency_key: "f".repeat(64),
        input: { kind: "standard", input: {} },
        schema_version: 1,
        task_id: FIRST_TASK_ID,
      },
      schema_version: 1,
      type: "command",
    }).type).toBe("command");
    expect(() => managerDecisionSchema.parse({
      reason: "Escalate authority",
      schema_version: 1,
      task_id: FIRST_TASK_ID,
      type: "delegate",
      tools: ["shell"],
    })).toThrow();
  });
});

it("keeps task and approval command capacity aligned with the bounded creation tool catalog",()=>{
 const commands=Array.from({length:128},(_,index)=>({id:`resources.read-${index}`,version:"1.0.0" as const}));
 expect(agentTaskSchema.parse({...task(FIRST_TASK_ID),allowed_commands:commands}).allowed_commands).toHaveLength(128);
 expect(agentApprovalGrantSchema.parse({...request().approval,approved_commands:commands}).approved_commands).toHaveLength(128);
 const excess=[...commands,{id:"resources.over-limit",version:"1.0.0"}];
 expect(()=>agentTaskSchema.parse({...task(FIRST_TASK_ID),allowed_commands:excess})).toThrow();
 expect(()=>agentApprovalGrantSchema.parse({...request().approval,approved_commands:excess})).toThrow();
 expect(()=>agentTaskSchema.parse({...task(FIRST_TASK_ID),allowed_commands:[commands[0],commands[0]]})).toThrow(/duplicate/u);
});
