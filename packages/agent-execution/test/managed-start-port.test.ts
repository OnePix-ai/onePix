import { createStandardInput } from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import { templateBundleRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import {
  ManagedAgentExecutionStartPort,
  InMemoryAgentRunStore,
  noopAgentRunSettlement,
  type AgentRunEventV1,
  type AgentWorkspacePort,
} from "../src/index.js";

const template = templateBundleRefSchema.parse({
  digest: "f".repeat(64),
  id: "onepix.1080x1920.agent-managed-start",
  version: "1.0.0",
});
const selection = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;

function standardInput(text: string) {
  return createStandardInput({
    mode: "fixed",
    schema_version: 2,
    speech: { mode: "direct", selection },
    text,
    text_selection: selection,
    visual: selection,
  }, { defaultTemplate: template });
}

const executionRequest = {
  input: standardInput("Create a concise launch video."),
  kind: "standard" as const,
};

const pipelineSkillResolver = {
  resolve() {
    return {
      allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      completion_artifact_kinds: ["pipeline-task"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "script-to-video-worker",
    } as const;
  },
};

function startOptions(key: string) {
  return {
    approval: {
      approval_id: "approval-managed-test",
      budget: {
        max_approval_points: 1,
        max_cost_microunits: 100_000,
        max_time_ms: 60_000,
        max_tool_calls: 1,
      },
      bundle_digest: key,
    },
    idempotency_key: key,
  };
}

describe("managed Agent execution start", () => {
  it("routes an approved request through one manager and one worker into Pipeline start", async () => {
    const calls: unknown[] = [];
    const events: AgentRunEventV1[] = [];
    const workspaceRoots: string[] = [];
    const workspace: AgentWorkspacePort = {
      async list() { throw new Error("workspace command was not needed"); },
      async readText() { throw new Error("workspace command was not needed"); },
      async writeText() { throw new Error("workspace command was not needed"); },
    };
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending() {},
        async start(request, options) {
          calls.push({ options, request });
          return { pipeline_task_id: "task_agent_managed" };
        },
      },
      events: { emit(event) { events.push(event); } },
      skills: {
        resolve() {
          return {
            ...pipelineSkillResolver.resolve(),
            allowed_commands: [
              { id: "pipeline.execute", version: "1.0.0" },
              { id: "workspace.list", version: "1.0.0" },
              { id: "workspace.read-text", version: "1.0.0" },
              { id: "workspace.write-text", version: "1.0.0" },
            ],
          } as const;
        },
      },
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
      async workspaceForRun(runId) {
        workspaceRoots.push(runId);
        return workspace;
      },
    });

    const first = await port.start(executionRequest, startOptions("a".repeat(64)));
    const second = await port.start(executionRequest, startOptions("a".repeat(64)));

    expect(first).toEqual({ pipeline_task_id: "task_agent_managed" });
    expect(second).toEqual(first);
    expect(calls).toEqual([{
      options: {
        ...startOptions("a".repeat(64)),
        provider_invocation_scope: "agent-interactive",
      },
      request: executionRequest,
    }]);
    expect(workspaceRoots).toEqual([`run_${"d49f83e518c1e05111fe9cfa47436162"}`]);
    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "task.delegated",
      "command.started",
      "command.completed",
      "task.completed",
      "run.completed",
    ]);
  });

  it("rejects malformed idempotency keys before delegating", async () => {
    let calls = 0;
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending() {},
        async start() {
          calls += 1;
          return { pipeline_task_id: "task_unexpected" };
        },
      },
      skills: pipelineSkillResolver,
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
    });

    await expect(port.start(executionRequest, {
      ...startOptions("a".repeat(64)),
      idempotency_key: "unsafe/key",
    }))
      .rejects.toThrow("idempotency");
    expect(calls).toBe(0);
  });

  it("rejects reuse of a managed idempotency key for a different request", async () => {
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending() {},
        async start() { return { pipeline_task_id: "task_agent_managed" }; },
      },
      skills: pipelineSkillResolver,
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
    });
    const key = "9".repeat(64);
    await port.start(executionRequest, startOptions(key));
    const changed = {
      ...executionRequest,
      input: standardInput("Create a different launch video."),
    };

    await expect(port.start(changed, startOptions(key)))
      .rejects.toThrow("different request");
  });

  it("rejects a Skill policy that names an unregistered execution command", async () => {
    let calls = 0;
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending() {},
        async start() {
          calls += 1;
          return { pipeline_task_id: "task_unexpected" };
        },
      },
      skills: {
        resolve() {
          return {
            ...pipelineSkillResolver.resolve(),
            allowed_commands: [{ id: "shell.execute", version: "1.0.0" }],
          } as const;
        },
      },
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
    });

    await expect(port.start(executionRequest, startOptions("6".repeat(64))))
      .rejects.toThrow("unregistered command");
    expect(calls).toBe(0);
  });

  it("forwards retained Pipeline cleanup without starting a new Agent run", async () => {
    const keys: string[] = [];
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending(options) { keys.push(options.idempotency_key); },
        async start() { throw new Error("must not start"); },
      },
      skills: pipelineSkillResolver,
      settlement: noopAgentRunSettlement,
      store: new InMemoryAgentRunStore(),
    });

    await port.retryPending({ idempotency_key: "5".repeat(64) });

    expect(keys).toEqual(["5".repeat(64)]);
  });

  it("records batch as the real standard Pipeline instead of its execution envelope", async () => {
    const pipelines: unknown[] = [];
    const port = new ManagedAgentExecutionStartPort({
      delegate: {
        async retryPending() {},
        async start() { return { pipeline_task_id: "task_batch_agent_managed" }; },
      },
      skills: pipelineSkillResolver,
      settlement: {
        async recordCompletedRun(run) { pipelines.push(run.request.learning_context.pipeline); },
      },
      store: new InMemoryAgentRunStore(),
    });
    const request = {
      input: desktopBatchCreateInputSchema.parse({
        configuration: {
          n_scenes: 3,
          speech: { mode: "direct", selection, speed: 1, voice_id: "fixture-voice" },
          text_selection: selection,
          visual: selection,
        },
        schema_version: 2,
        topics: ["First feature", "Second feature"],
      }),
      kind: "batch" as const,
    };

    await port.start(request, startOptions("7".repeat(64)));

    expect(pipelines).toEqual([{ id: "standard", version: "1.0.0" }]);
  });
});
