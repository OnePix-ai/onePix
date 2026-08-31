import { describe, expect, it, vi } from "vitest";

import {
  AgentCommandRegistry,
  createWebSearchCommandDefinition,
  type AgentCommandRunContext,
} from "../src/index.js";

const taskId = `agtask_${"a".repeat(32)}` as const;
const command = { id: "web.search", version: "1.0.0" as const };
const budget = {
  max_approval_points: 1,
  max_cost_microunits: 1_000,
  max_time_ms: 30_000,
  max_tool_calls: 2,
};

function context(): AgentCommandRunContext {
  return {
    approval: {
      approval_id: "approval-web-search",
      approved_commands: [command],
      budget,
      bundle_digest: "a".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    },
    signal: new AbortController().signal,
    task: {
      allocated_write_paths: [],
      allowed_commands: [command],
      depends_on: [],
      goal: "Research onePix planning.",
      id: taskId,
      max_retries: 1,
      max_turns: 4,
      required_artifact_kinds: ["research-dossier"],
      skill: { id: "web-research", version: "1.0.0" },
      worker_role: "web-research-worker",
    },
  };
}

const resultPage = {
  fetched_at: "2026-08-30T00:00:00.000Z",
  page_digest: "b".repeat(64),
  provider_id: "aliyun-token-plan",
  query: "onePix planning",
  results: [{
    canonical_url: "https://example.com/source",
    published_at: null,
    result_id: "source_0123456789abcdef",
    snippet: "Evidence",
    title: "Source",
  }],
  schema_version: 1 as const,
};

describe("web.search Agent command", () => {
  it("executes one admitted bounded search", async () => {
    const search = { search: vi.fn(async () => resultPage) };
    const registry = new AgentCommandRegistry([createWebSearchCommandDefinition(search)]);

    await expect(registry.execute({
      command,
      command_id: `cmd_${"b".repeat(32)}`,
      input: {
        max_results: 10,
        query: "onePix planning",
        safe_search: "strict",
        schema_version: 1,
      },
      schema_version: 1,
      task_id: taskId,
    }, context())).resolves.toEqual(resultPage);
    expect(search.search).toHaveBeenCalledOnce();
  });

  it("requires the task-level external-cost approval", async () => {
    const search = { search: vi.fn(async () => resultPage) };
    const registry = new AgentCommandRegistry([createWebSearchCommandDefinition(search)]);
    const denied = context();

    await expect(registry.execute({
      command,
      command_id: `cmd_${"c".repeat(32)}`,
      input: { query: "onePix planning", schema_version: 1 },
      schema_version: 1,
      task_id: taskId,
    }, { ...denied, approval: { ...denied.approval, approved_commands: [] } }))
      .rejects.toThrow("approved command grant");
    expect(search.search).not.toHaveBeenCalled();
  });
});
