import { describe, expect, it } from "vitest";

import {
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
      library_scope: { kind: "global" as const },
      pipeline: { id: "standard", version: "1.0.0" },
      render_styles: [],
      schema_version: 1 as const,
      skills: [{ id: "script-to-video", version: "1.0.0" }],
      task_templates: [],
      template_bundles: [],
    },
    required_artifact_kinds: ["video"],
    run_id: RUN_ID,
    schema_version: 1,
    tasks: [task(FIRST_TASK_ID), task(SECOND_TASK_ID, [FIRST_TASK_ID])],
  };
}

describe("Agent execution contracts", () => {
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
