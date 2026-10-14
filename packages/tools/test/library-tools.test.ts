import { describe, expect, test } from "vitest";

import {
  createLibraryToolDefinitions,
  libraryChangeRequestToolInputSchema,
  libraryDraftUpsertToolInputSchema,
  libraryReadToolInputSchema,
  ToolRegistry,
  type AgentLibraryManagementPort,
  type AgentLibraryMutationInput,
  type AgentLibraryMutationOutput,
  type ToolContext,
} from "@onepix/tools";

const projectId = `project_${"a".repeat(26)}`;
const now = "2026-08-12T00:00:00.000Z";

function context(traces: unknown[]): ToolContext {
  return {
    artifactReferences: [],
    budget: { account_id: "library-budget" },
    budgetConsumption: {
      approval_requests: 1,
      cost_microunits: 0,
      time_ms: 1_000,
      tool_calls: 1,
    },
    cancellation: {
      aborted: false,
      throwIfAborted() {},
    },
    pipelineTaskId: "task_library",
    trace: {
      async emit(value) {
        traces.push(value);
      },
    },
    useCases: {},
  };
}

function fixture(output?: AgentLibraryMutationOutput) {
  const mutations: AgentLibraryMutationInput[] = [];
  const reads: unknown[] = [];
  const port: AgentLibraryManagementPort = {
    async list(input) {
      reads.push(input);
      return Object.freeze([{
        id: "memory.brand-voice",
        kind: "memory",
        revision: 2,
        status: "active",
        updated_at: now,
      } as const]);
    },
    async mutate(input) {
      mutations.push(input);
      return output ?? {
        record_id: input.record_id,
        revision: 0,
        status: "applied",
      };
    },
  };
  return {
    definitions: createLibraryToolDefinitions(port),
    mutations,
    reads,
  };
}

function registeredFixture(output?: AgentLibraryMutationOutput) {
  const value = fixture(output);
  const registry = new ToolRegistry(value.definitions);
  return { ...value, registry };
}

describe("Agent library Tool policy", () => {
  test("publishes exact read and conditional keyed-write policies", () => {
    const { definitions } = fixture();

    expect(definitions.map((definition) => ({
      approval: definition.approval,
      id: definition.id,
      idempotency: definition.idempotency,
      sideEffect: definition.sideEffect,
      trace: definition.trace,
      version: definition.version,
    }))).toEqual([
      {
        approval: "never",
        id: "library.read",
        idempotency: "safe",
        sideEffect: "none",
        trace: "input",
        version: "1.0.0",
      },
      {
        approval: "conditional",
        id: "library.draft-upsert",
        idempotency: "keyed",
        sideEffect: "local-write",
        trace: "summary-only",
        version: "1.0.0",
      },
      {
        approval: "conditional",
        id: "library.change-request",
        idempotency: "keyed",
        sideEffect: "local-write",
        trace: "summary-only",
        version: "1.0.0",
      },
    ]);
    expect(() => new ToolRegistry(definitions)).not.toThrow();
  });

  test("keeps the three public inputs strict and excludes caller authority", () => {
    const read = {
      kind: "memory",
      limit: 20,
      scope: "global",
    } as const;
    const draft = {
      record: {
        content: "Prefer concise product copy.",
        kind: "memory",
        name: "Brand voice",
        scope: projectId,
      },
      record_id: "memory.brand-voice",
    } as const;
    const request = {
      expected_revision: 2,
      operation: "delete",
      record_id: "memory.brand-voice",
    } as const;

    expect(libraryReadToolInputSchema.parse(read)).toEqual(read);
    expect(libraryDraftUpsertToolInputSchema.parse(draft)).toEqual(draft);
    expect(libraryChangeRequestToolInputSchema.parse(request)).toEqual(request);

    for (const forbidden of [
      [libraryReadToolInputSchema, { ...read, actor: "agent" }],
      [libraryDraftUpsertToolInputSchema, { ...draft, approval_id: "approval-1" }],
      [libraryDraftUpsertToolInputSchema, { ...draft, root_path: "/tmp/private" }],
      [libraryDraftUpsertToolInputSchema, { ...draft, credential: "secret" }],
      [libraryChangeRequestToolInputSchema, { ...request, actor: "agent" }],
      [libraryChangeRequestToolInputSchema, { ...request, storage_namespace: "records" }],
    ] as const) {
      expect(() => forbidden[0].parse(forbidden[1])).toThrow();
    }
    expect(() => libraryChangeRequestToolInputSchema.parse({
      ...request,
      operation: "purge",
    })).toThrow();
    expect(() => libraryReadToolInputSchema.parse({
      ...read,
      scope: { kind: "global", project_id: projectId },
    })).toThrow();
    expect(() => libraryReadToolInputSchema.parse({
      ...read,
      scope: { kind: "project" },
    })).toThrow();
    expect(() => libraryDraftUpsertToolInputSchema.parse({
      ...draft,
      expected_revision: "0",
    })).toThrow();
  });
});

describe("Agent library Tool execution", () => {
  test("reads only bounded summaries in the requested scope", async () => {
    const { reads, registry } = registeredFixture();
    const definition = registry.resolve({ id: "library.read", version: "1.0.0" });
    const input = definition?.inputSchema.parse({
      kind: "memory",
      limit: 20,
      scope: projectId,
    });

    await expect(definition?.execute(input, context([]))).resolves.toEqual({
      records: [{
        id: "memory.brand-voice",
        kind: "memory",
        revision: 2,
        status: "active",
        updated_at: now,
      }],
    });
    expect(reads).toEqual([{
      kind: "memory",
      limit: 20,
      scope: { kind: "project", project_id: projectId },
    }]);
  });

  test("forces draft-upsert and emits only a content-free write trace", async () => {
    const { mutations, registry } = registeredFixture();
    const traces: unknown[] = [];
    const definition = registry.resolve({ id: "library.draft-upsert", version: "1.0.0" });
    const input = definition?.inputSchema.parse({
      record: {
        content: "private editorial preference",
        kind: "memory",
        name: "Editorial preference",
        scope: "global",
      },
      record_id: "memory.editorial-preference",
    });

    await expect(definition?.execute(input, context(traces))).resolves.toEqual({
      record_id: "memory.editorial-preference",
      revision: 0,
      status: "applied",
    });
    expect(mutations).toEqual([{
      expected_revision: null,
      operation: "draft-upsert",
      record: {
        content: "private editorial preference",
        kind: "memory",
        name: "Editorial preference",
        scope: { kind: "global" },
      },
      record_id: "memory.editorial-preference",
    }]);
    expect(traces).toEqual([{
      operation: "draft-upsert",
      record_id: "memory.editorial-preference",
      status: "applied",
      tool_operation: "library.draft-upsert",
    }]);
    expect(JSON.stringify(traces)).not.toContain("private editorial preference");
  });

  test.each(["delete", "disable", "restore", "activate"] as const)(
    "returns a human approval projection for %s without accepting proof from the model",
    async (operation) => {
      const { mutations, registry } = registeredFixture({
        approval_id: `approval-${operation}`,
        status: "approval_required",
      });
      const definition = registry.resolve({ id: "library.change-request", version: "1.0.0" });
      const input = definition?.inputSchema.parse({
        expected_revision: 3,
        operation,
        record_id: "skill.storyboard",
      });

      await expect(definition?.execute(input, context([]))).resolves.toEqual({
        approval_id: `approval-${operation}`,
        status: "approval_required",
      });
      expect(mutations).toEqual([{
        expected_revision: 3,
        operation,
        record_id: "skill.storyboard",
      }]);
    },
  );

  test("preserves an applied deletion receipt through the Tool boundary without a live resource revision", async () => {
    const { registry } = registeredFixture({
      deleted: true,
      record_id: "memory.outdated",
      status: "applied",
    });
    const definition = registry.resolve({ id: "library.change-request", version: "1.0.0" });
    const input = definition!.inputSchema.parse({
      expected_revision: 3,
      operation: "delete",
      record_id: "memory.outdated",
    });
    const traces: unknown[] = [];
    await expect(definition!.execute(input, context(traces))).resolves.toEqual({
      deleted: true,
      record_id: "memory.outdated",
      status: "applied",
    });
    expect(traces).toEqual([{
      operation: "delete",
      record_id: "memory.outdated",
      status: "applied",
      tool_operation: "library.change-request",
    }]);
  });

  test.each([
    ["oversized Memory", {
      record: {
        content: "x".repeat(32_769),
        kind: "memory",
        name: "Oversized",
        scope: "global",
      },
      record_id: "memory.oversized",
    }],
    ["multibyte-overflow Memory", {
      record: {
        content: "界".repeat(10_923),
        kind: "memory",
        name: "Multibyte overflow",
        scope: "global",
      },
      record_id: "memory.multibyte-overflow",
    }],
    ["credential-bearing Memory", {
      record: {
        content: "Authorization: Bearer private-library-token",
        kind: "memory",
        name: "Credentials",
        scope: "global",
      },
      record_id: "memory.credentials",
    }],
    ["executable Skill field", {
      record: {
        kind: "skill",
        manifest: {
          allowed_tools: [],
          code: "require('node:fs')",
          id: "unsafe.skill",
          input_schema: { type: "string" },
          instructions: "Unsafe",
          output_schema: { type: "string" },
          schema_version: 1,
          version: "1.0.0",
        },
        scope: "global",
      },
      record_id: "skill.unsafe",
    }],
    ["filesystem-bearing Skill field", {
      record: {
        kind: "skill",
        manifest: {
          allowed_tools: [],
          id: "unsafe.skill",
          input_schema: { type: "string" },
          instructions: "Unsafe",
          output_schema: { type: "string" },
          root_path: "/tmp/private",
          schema_version: 1,
          version: "1.0.0",
        },
        scope: "global",
      },
      record_id: "skill.unsafe",
    }],
  ] as const)("rejects %s before the mutation port", async (_label, rawInput) => {
    const { mutations, registry } = registeredFixture();
    const definition = registry.resolve({ id: "library.draft-upsert", version: "1.0.0" });
    let parsed: unknown;
    try {
      parsed = definition?.inputSchema.parse(rawInput);
    } catch {
      parsed = rawInput;
    }

    await expect(definition?.execute(parsed, context([]))).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
      message: "Library Tool input is invalid",
      retryable: false,
    });
    expect(mutations).toEqual([]);
  });
});
