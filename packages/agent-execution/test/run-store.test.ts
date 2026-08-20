import { describe, expect, test } from "vitest";

import {
  InMemoryAgentRunStore,
  agentRunSchema,
  type AgentRunV1,
} from "../src/index.js";

const RUN_ID = `run_${"7".repeat(32)}`;
const TASK_ID = `agtask_${"8".repeat(32)}`;

function snapshot(revision: number, summary = "Running fixture."): AgentRunV1 {
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: 1,
  };
  const specification = {
    allocated_write_paths: [],
    allowed_commands: [{ id: "fixture.read", version: "1.0.0" as const }],
    depends_on: [],
    goal: "Read one deterministic fixture.",
    id: TASK_ID,
    max_retries: 0,
    max_turns: 1,
    required_artifact_kinds: ["configuration-receipt"],
    skill: { id: "configuration-management", version: "1.0.0" as const },
    worker_role: "configuration-management-worker",
  };
  return agentRunSchema.parse({
    artifacts: [],
    created_at: "2026-08-20T00:00:00.000Z",
    request: {
      approval: {
        approval_id: "approval-run-store-test",
        approved_commands: [],
        budget,
        bundle_digest: "9".repeat(64),
      },
      autonomy: {
        allow_safe_local_reads: true,
        allow_safe_local_writes: false,
        max_parallel_workers: 1,
      },
      budget,
      goal: "Exercise the durable Agent run store.",
      learning_context: {
        admitted_commands: [{ id: "fixture.read", version: "1.0.0" }],
        configuration_facts: [],
        library_scope: { kind: "global" },
        render_styles: [],
        schema_version: 1,
        skills: [{ id: "configuration-management", version: "1.0.0" }],
        task_templates: [],
        template_bundles: [],
      },
      required_artifact_kinds: ["configuration-receipt"],
      run_id: RUN_ID,
      schema_version: 1,
      tasks: [specification],
    },
    revision,
    schema_version: 1,
    status: "running",
    summary,
    tasks: [{
      artifacts: [],
      attempts: 0,
      observations: [],
      specification,
      status: "pending",
    }],
    updated_at: "2026-08-20T00:00:00.000Z",
  });
}

describe("InMemoryAgentRunStore", () => {
  test("returns an immutable strict copy and never exposes caller mutations", async () => {
    const store = new InMemoryAgentRunStore();
    const input = snapshot(1);
    await store.put(input);

    const stored = await store.get(RUN_ID);

    expect(stored).toEqual(input);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored?.request)).toBe(true);
    expect(Object.isFrozen(stored?.tasks[0])).toBe(true);
    expect(await store.get(`run_${"0".repeat(32)}`)).toBeUndefined();
    expect(() => {
      (stored as { status: string }).status = "failed";
    }).toThrow();
    expect((await store.get(RUN_ID))?.status).toBe("running");
  });

  test("rejects invalid snapshots, lower revisions, and divergent same-revision state", async () => {
    const store = new InMemoryAgentRunStore();
    await expect(store.put({ ...snapshot(1), unexpected: true } as never))
      .rejects.toThrow("Agent run snapshot is invalid");
    await store.put(snapshot(2));
    await expect(store.put(snapshot(1))).rejects.toThrow("Agent run revision conflict");
    await expect(store.put(snapshot(2, "Divergent fixture.")))
      .rejects.toThrow("Agent run revision conflict");
    await expect(store.put(structuredClone(snapshot(2)))).resolves.toBeUndefined();
  });

  test("serializes concurrent revisions without letting an older write win", async () => {
    const store = new InMemoryAgentRunStore();
    await store.put(snapshot(1));

    await Promise.all([store.put(snapshot(2)), store.put(snapshot(3))]);

    expect((await store.get(RUN_ID))?.revision).toBe(3);
  });
});
