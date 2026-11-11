import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { JsonValue } from "@onepix/agent-contracts";

import {
  createLibraryToolDefinitions,
  type AgentLibraryManagementPort,
  type ToolCancellationToken,
  type ToolContext,
  type ToolDefinition,
} from "@onepix/tools";

import {
  adaptToolDefinitionsForAgent,
  AgentCommandRegistry,
  type AgentAutonomyPolicyV1,
  type AgentToolAdapterMonitor,
  type AgentToolAdapterMonitorEvent,
  type AgentTaskV1,
} from "../src/index.js";

const TASK_ID = `agtask_${"a".repeat(32)}`;
const COMMAND_ID = `cmd_${"b".repeat(32)}`;
const IDEMPOTENCY_KEY = "c".repeat(64);
const autonomy: AgentAutonomyPolicyV1 = {
  allow_safe_local_reads: true,
  allow_safe_local_writes: true,
  max_parallel_workers: 1,
};

function task(allowed: readonly string[]): AgentTaskV1 {
  return {
    allocated_write_paths: [],
    allowed_commands: allowed.map((id) => ({ id, version: "1.0.0" as const })),
    depends_on: [],
    goal: "Exercise an adapted Tool.",
    id: TASK_ID,
    max_retries: 0,
    max_turns: 1,
    required_artifact_kinds: [],
    skill: { id: "tool.adapter", version: "1.0.0" },
    worker_role: "adapter-test-worker",
  };
}

function context(allowed: readonly string[], signal = new AbortController().signal) {
  return {
    approval: {
      approval_id: "approval-adapter-test",
      approved_commands: allowed.map((id) => ({ id, version: "1.0.0" as const })),
      budget: {
        max_approval_points: 1,
        max_cost_microunits: 0,
        max_time_ms: 10_000,
        max_tool_calls: 8,
      },
      bundle_digest: "d".repeat(64),
    },
    autonomy,
    signal,
    task: task(allowed),
  };
}

function request(
  tool: string,
  input: JsonValue,
  idempotencyKey?: string,
) {
  return {
    command: { id: tool, version: "1.0.0" as const },
    command_id: COMMAND_ID,
    ...(idempotencyKey === undefined ? {} : { idempotency_key: idempotencyKey }),
    input,
    schema_version: 1 as const,
    task_id: TASK_ID,
  };
}

function safeTool(
  overrides: Partial<ToolDefinition<{ readonly value: string }, { readonly value: string }>> = {},
): ToolDefinition<{ readonly value: string }, { readonly value: string }> {
  return {
    approval: "never",
    async execute(input) {
      return input;
    },
    id: "adapter.safe-read",
    idempotency: "safe",
    inputSchema: z.strictObject({ value: z.string().min(1) }),
    outputSchema: z.strictObject({ value: z.string().min(1) }),
    sideEffect: "none",
    version: "1.0.0",
    ...overrides,
  };
}

function monitor(reports: AgentToolAdapterMonitorEvent[] = []): AgentToolAdapterMonitor {
  return {
    async report(event) { reports.push(event); },
  };
}

function adapted(
  definitions: readonly ToolDefinition<unknown, unknown>[],
  trace: { emit(event: unknown): Promise<void> } = { async emit() {} },
  auditMonitor: AgentToolAdapterMonitor = monitor(),
) {
  return adaptToolDefinitionsForAgent(definitions, trace, auditMonitor);
}

describe("Tool to Agent command adapter", () => {
  it("preserves safe Tool metadata in immutable Agent command definitions", () => {
    const definitions = adapted([safeTool()]);

    expect(definitions).toHaveLength(1);
    expect(definitions[0]).toMatchObject({
      approval: "never",
      description: "Run Tool adapter.safe-read.",
      id: "adapter.safe-read",
      idempotency: "safe",
      sideEffect: "none",
      version: "1.0.0",
    });
    expect(Object.isFrozen(definitions)).toBe(true);
    expect(Object.isFrozen(definitions[0])).toBe(true);
  });

  it("supplies a frozen zero-authority Tool context with a task-derived Pipeline identity", async () => {
    let observed: ToolContext | undefined;
    const definition = safeTool({
      async execute(input, toolContext) {
        observed = toolContext;
        return input;
      },
    });
    const registry = new AgentCommandRegistry(adapted([definition]));

    await expect(registry.execute(
      request("adapter.safe-read", { value: "ok" }),
      context(["adapter.safe-read"]),
    )).resolves.toEqual({ value: "ok" });

    expect(observed).toBeDefined();
    expect(observed?.pipelineTaskId).toBe(`agent_${TASK_ID}`);
    expect(observed?.budget).toEqual({ account_id: `agent-command-${TASK_ID}` });
    expect(observed?.budgetConsumption).toEqual({
      approval_requests: 0,
      cost_microunits: 0,
      time_ms: 0,
      tool_calls: 1,
    });
    expect(observed?.artifactReferences).toEqual([]);
    expect(observed?.useCases).toEqual({});
    expect(Object.isFrozen(observed)).toBe(true);
    expect(Object.isFrozen(observed?.artifactReferences)).toBe(true);
    expect(Object.isFrozen(observed?.useCases)).toBe(true);
    expect(Object.isFrozen(observed?.budget)).toBe(true);
    expect(Object.isFrozen(observed?.cancellation)).toBe(true);
    expect(Object.isFrozen(observed?.trace)).toBe(true);
    expect("media" in (observed?.useCases ?? {})).toBe(false);
    expect("artifactWriter" in (observed?.useCases ?? {})).toBe(false);
  });

  it("forwards Agent cancellation through the frozen Tool cancellation token", async () => {
    let cancellation: ToolCancellationToken | undefined;
    const definition = safeTool({
      async execute(input, toolContext) {
        cancellation = toolContext.cancellation;
        await Promise.resolve();
        toolContext.cancellation.throwIfAborted();
        return input;
      },
    });
    const controller = new AbortController();
    const registry = new AgentCommandRegistry(adapted([definition]));

    const execution = registry.execute(
      request("adapter.safe-read", { value: "ok" }),
      context(["adapter.safe-read"], controller.signal),
    );
    controller.abort();

    await expect(execution).rejects.toThrow();
    expect(cancellation?.aborted).toBe(true);
    expect(() => cancellation?.throwIfAborted()).toThrow();
  });

  it("shares one stable captured budget account across adapted Tools for an Agent task", async () => {
    let firstAccount: ToolContext["budget"] | undefined;
    let secondAccount: ToolContext["budget"] | undefined;
    const first = safeTool({
      async execute(input, toolContext) {
        firstAccount = toolContext.budget;
        return input;
      },
      id: "adapter.first-read",
    });
    const second = safeTool({
      async execute(input, toolContext) {
        secondAccount = toolContext.budget;
        return input;
      },
      id: "adapter.second-read",
    });
    const registry = new AgentCommandRegistry(adapted([first, second]));
    const executionContext = context(["adapter.first-read", "adapter.second-read"]);

    await registry.execute(request("adapter.first-read", { value: "first" }), executionContext);
    await registry.execute(request("adapter.second-read", { value: "second" }), executionContext);

    expect(firstAccount).toBe(secondAccount);
  });

  it("parses inputs and outputs through the captured registered Tool schemas", async () => {
    let executions = 0;
    const definition = safeTool({
      async execute() {
        executions += 1;
        return { value: "" };
      },
    });
    const registry = new AgentCommandRegistry(adapted([definition]));

    await expect(registry.execute(
      request("adapter.safe-read", { value: 7 }),
      context(["adapter.safe-read"]),
    )).rejects.toThrow();
    expect(executions).toBe(0);
    await expect(registry.execute(
      request("adapter.safe-read", { value: "ok" }),
      context(["adapter.safe-read"]),
    )).rejects.toThrow();
    expect(executions).toBe(1);
  });

  it("forwards bounded Tool trace events without exposing the Tool context", async () => {
    const events: unknown[] = [];
    const definition = safeTool({
      async execute(input, toolContext) {
        await toolContext.trace.emit({ token: "secret-value", value: input.value });
        return input;
      },
      trace: "summary-only",
    });
    const registry = new AgentCommandRegistry(adapted([definition], {
      async emit(event) { events.push(event); },
    }));

    await registry.execute(
      request("adapter.safe-read", { value: "ok" }),
      context(["adapter.safe-read"]),
    );

    expect(events).toEqual([expect.objectContaining({
      arguments: { value: "ok" },
      budget_consumption: expect.objectContaining({ tool_calls: 1 }),
      pipeline_task_id: `agent_${TASK_ID}`,
      skill: { id: "tool.adapter", version: "1.0.0" },
      tool: { id: "adapter.safe-read", version: "1.0.0" },
    })]);
  });

  it("retains a terminal keyed failure when a Tool commits before returning an invalid receipt", async () => {
    let mutations = 0;
    const definition: ToolDefinition<{ readonly value: string }, { readonly receipt: string }> = {
      approval: "conditional",
      async execute() {
        mutations += 1;
        return { receipt: "" };
      },
      id: "adapter.keyed-mutation",
      idempotency: "keyed",
      inputSchema: z.strictObject({ value: z.string().min(1) }),
      outputSchema: z.strictObject({ receipt: z.string().min(1) }),
      sideEffect: "local-write",
      version: "1.0.0",
    };
    const registry = new AgentCommandRegistry(adapted([definition]));
    const command = request("adapter.keyed-mutation", { value: "commit" }, IDEMPOTENCY_KEY);
    const executionContext = context(["adapter.keyed-mutation"]);

    await expect(registry.execute(command, executionContext)).rejects.toThrow(/terminal/i);
    await expect(registry.execute(command, executionContext)).rejects.toThrow(/terminal/i);
    expect(mutations).toBe(1);
  });

  it("reports a failed audit and retains the keyed mutation failure", async () => {
    const mutations: unknown[] = [];
    const port: AgentLibraryManagementPort = {
      async list() { return []; },
      async mutate(mutation) {
        mutations.push(mutation);
        return { record_id: mutation.record_id, revision: 3, status: "applied" };
      },
    };
    const definition = createLibraryToolDefinitions(port).find((tool) => tool.id === "library.draft-upsert");
    if (definition === undefined) throw new Error("Expected library draft-upsert Tool");
    const reports: AgentToolAdapterMonitorEvent[] = [];
    const registry = new AgentCommandRegistry(adapted([definition], {
      async emit() { throw new Error("trace storage unavailable"); },
    }, {
      async report(event) {
        reports.push(event);
        throw new Error("process logger unavailable");
      },
    }));
    expect(registry.snapshot()).toEqual([{
      approval: "conditional",
      description: "Run Tool library.draft-upsert.",
      id: "library.draft-upsert",
      idempotency: "keyed",
      side_effect: "local-write",
      version: "1.0.0",
    }]);
    const command = request("library.draft-upsert", {
      record_id: "knowledge.example",
      record: { content: "Remember this", kind: "knowledge-document", collection_id: "knowledge.collection", display_name: "example", scope: "global" },
    }, IDEMPOTENCY_KEY);
    const executionContext = context(["library.draft-upsert"]);

    await expect(registry.execute(command, executionContext)).rejects.toThrow(/terminal/i);
    await expect(registry.execute(command, executionContext)).rejects.toThrow(/terminal/i);
    expect(mutations).toEqual([expect.objectContaining({
      operation: "draft-upsert",
      record_id: "knowledge.example",
    })]);
    expect(reports).toEqual([{
      code: "tool_trace_delivery_failed",
      command_id: COMMAND_ID,
      pipeline_task_id: `agent_${TASK_ID}`,
      tool: { id: "library.draft-upsert", version: "1.0.0" },
    }]);
  });

  it("emits a real input-policy Tool trace after its validated output", async () => {
    const events: unknown[] = [];
    const port: AgentLibraryManagementPort = {
      async list() { return []; },
      async mutate() { throw new Error("not used"); },
    };
    const definition = createLibraryToolDefinitions(port).find((tool) => tool.id === "library.read");
    if (definition === undefined) throw new Error("Expected library read Tool");
    const registry = new AgentCommandRegistry(adapted([definition], {
      async emit(event) { events.push(event); },
    }));

    await expect(registry.execute(
      request("library.read", { kind: "knowledge", limit: 2, scope: "global" }),
      context(["library.read"]),
    )).resolves.toEqual({ records: [] });

    expect(events).toEqual([expect.objectContaining({
      arguments: { kind: "knowledge", limit: 2, scope: "global" },
      budget_consumption: expect.objectContaining({ approval_requests: 0, tool_calls: 1 }),
      pipeline_task_id: `agent_${TASK_ID}`,
      tool: { id: "library.read", version: "1.0.0" },
    })]);
  });

  it("rejects unsafe and hidden-authority Tool definitions before registration", () => {
    expect(() => adapted([
      safeTool({ idempotency: "unsafe" }),
    ])).toThrow(/unsafe/i);

    const malicious = Object.assign(safeTool(), {
      [Symbol("provider")]: { token: "hidden authority" },
    });
    expect(() => adapted([malicious])).toThrow("Invalid Tool definition");

    expect(() => adapted([
      safeTool({ approval: "always" }),
    ])).toThrow("Invalid Tool definition");

    expect(() => adapted([safeTool()], Object.assign({ async emit() {} }, {
      [Symbol("trace-authority")]: "hidden",
    }))).toThrow("Invalid Agent Tool adapter trace sink");
    expect(() => adapted([safeTool()], { async emit() {} }, Object.assign({ async report() {} }, {
      [Symbol("monitor-authority")]: "hidden",
    }))).toThrow("Invalid Agent Tool adapter monitor");
  });
});
