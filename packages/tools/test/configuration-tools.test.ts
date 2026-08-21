import { describe, expect, test, vi } from "vitest";

import {
  createConfigurationToolDefinitions,
  renderStyleListToolInputSchema,
  ToolRegistry,
  type AgentConfigurationManagementPort,
  type AgentRenderStyleCatalogV2,
  type ToolCancellationToken,
  type ToolContext,
} from "@onepix/tools";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  templateBundleRefSchema,
  type RenderStyleCreateInputV2,
  type RenderStyleRecordV2,
  type RenderStyleRemoveInputV2,
  type RenderStyleUpdateInputV2,
} from "@onepix/domain";

const renderStyleId = `render_style_${"c".repeat(26)}`;
const timestamp = "2026-08-20T00:00:00.000Z";
const bundle = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.320x180.test",
  version: "1.0.0",
});
const builtin = Object.freeze({
  bundle,
  canvas: { dpr: 1 as const, height: 180, width: 320 },
  category: "image" as const,
  compatible_inputs: ["image"] as ("image" | "video")[],
  display_name: "Test builtin",
  summary: "A safe builtin.",
  tags: ["editorial"],
  visual_traits: ["warm"],
});

const renderStyleCreate = {
  base_bundle: bundle,
  description: "A restrained style.",
  display_name: "Restrained",
  intent: defaultRenderStyleIntent,
  spec: defaultRenderStyleSpec,
} as const satisfies RenderStyleCreateInputV2;

function renderStyleRecord(
  input: RenderStyleCreateInputV2,
  revision = 0,
): RenderStyleRecordV2 {
  return {
    ...input,
    bundle,
    created_at: timestamp,
    render_style_id: renderStyleId,
    revision,
    schema_version: 2,
    updated_at: timestamp,
  };
}

function context(
  cancellation: ToolCancellationToken = {
    aborted: false,
    throwIfAborted() {},
  },
  emit: (value: unknown) => Promise<void> = async () => undefined,
): ToolContext {
  return {
    artifactReferences: [],
    budget: { account_id: "configuration-budget" },
    budgetConsumption: {
      approval_requests: 1,
      cost_microunits: 0,
      time_ms: 1_000,
      tool_calls: 1,
    },
    cancellation,
    pipelineTaskId: "task_configuration",
    trace: { emit },
    useCases: {},
  };
}

class InMemoryConfigurationPort implements AgentConfigurationManagementPort {
  readonly renderStyles = new Map<string, RenderStyleRecordV2>();

  async listRenderStyles(
    cancellation: ToolCancellationToken,
  ): Promise<AgentRenderStyleCatalogV2> {
    cancellation.throwIfAborted();
    return { builtins: [builtin], managed: [...this.renderStyles.values()] };
  }

  async createRenderStyle(
    input: RenderStyleCreateInputV2,
    cancellation: ToolCancellationToken,
  ) {
    cancellation.throwIfAborted();
    const record = renderStyleRecord(input);
    this.renderStyles.set(record.render_style_id, record);
    return record;
  }

  async updateRenderStyle(
    input: RenderStyleUpdateInputV2,
    cancellation: ToolCancellationToken,
  ) {
    cancellation.throwIfAborted();
    const current = this.renderStyles.get(input.render_style_id);
    if (current === undefined || current.revision !== input.expected_revision) {
      throw new Error("REVISION_CONFLICT");
    }
    const { expected_revision: _expectedRevision, ...replacement } = input;
    const record = {
      ...current,
      ...replacement,
      revision: current.revision + 1,
      updated_at: timestamp,
    };
    this.renderStyles.set(record.render_style_id, record);
    return record;
  }

  async removeRenderStyle(
    input: RenderStyleRemoveInputV2,
    cancellation: ToolCancellationToken,
  ) {
    cancellation.throwIfAborted();
    const current = this.renderStyles.get(input.render_style_id);
    if (current === undefined || current.revision !== input.expected_revision) {
      throw new Error("REVISION_CONFLICT");
    }
    this.renderStyles.delete(input.render_style_id);
    return { removed: true } as const;
  }

  asPort(): AgentConfigurationManagementPort {
    return Object.freeze({
      createRenderStyle: this.createRenderStyle.bind(this),
      listRenderStyles: this.listRenderStyles.bind(this),
      removeRenderStyle: this.removeRenderStyle.bind(this),
      updateRenderStyle: this.updateRenderStyle.bind(this),
    });
  }
}

function definition(id: string, port = new InMemoryConfigurationPort().asPort()) {
  const resolved = new ToolRegistry(createConfigurationToolDefinitions(port))
    .resolve({ id, version: "1.0.0" });
  if (resolved === undefined) throw new Error(`Missing ${id}`);
  return resolved;
}

describe("Agent render-style Tool policy", () => {
  test("publishes exactly one safe read and three conditional revision-aware writes", () => {
    const definitions = createConfigurationToolDefinitions(
      new InMemoryConfigurationPort().asPort(),
    );
    expect(definitions.map(({
      approval,
      id,
      idempotency,
      sideEffect,
      trace,
      version,
    }) => ({ approval, id, idempotency, sideEffect, trace, version }))).toEqual([
      { approval: "never", id: "render-style.list", idempotency: "safe", sideEffect: "none", trace: "input", version: "1.0.0" },
      { approval: "conditional", id: "render-style.create", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "render-style.update", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "render-style.remove", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
    ]);
    for (const item of definitions) expect(() => new ToolRegistry([item])).not.toThrow();
  });

  test("keeps list and every V2 mutation input strict", () => {
    expect(renderStyleListToolInputSchema.parse({})).toEqual({});
    expect(() => renderStyleListToolInputSchema.parse({ actor: "agent" })).toThrow();
    const { base_bundle: _baseBundle, ...renderStyleUpdate } = renderStyleCreate;
    for (const [id, validInput, invalidInput] of [
      ["render-style.create", renderStyleCreate, { ...renderStyleCreate, credential: "forged" }],
      ["render-style.update", { ...renderStyleUpdate, expected_revision: 0, render_style_id: renderStyleId }, { ...renderStyleUpdate, expected_revision: 0, render_style_id: renderStyleId, root_path: "/private" }],
      ["render-style.remove", { expected_revision: 0, render_style_id: renderStyleId }, { actor: "agent", expected_revision: 0, render_style_id: renderStyleId }],
    ] as const) {
      const tool = definition(id);
      expect(tool.inputSchema.parse(validInput)).toEqual(validInput);
      expect(() => tool.inputSchema.parse(invalidInput)).toThrow(/Unrecognized key/u);
    }
  });
});

describe("Agent render-style Tool execution", () => {
  test("delegates the V2 revision-aware lifecycle and returns semantic catalog data", async () => {
    const memory = new InMemoryConfigurationPort();
    const port = memory.asPort();
    const create = definition("render-style.create", port);
    const update = definition("render-style.update", port);
    const remove = definition("render-style.remove", port);
    const list = definition("render-style.list", port);

    await expect(create.execute(create.inputSchema.parse(renderStyleCreate), context()))
      .resolves.toMatchObject({
        intent: defaultRenderStyleIntent,
        render_style_id: renderStyleId,
        revision: 0,
        schema_version: 2,
        spec: defaultRenderStyleSpec,
      });
    const { base_bundle: _baseBundle, ...renderStyleUpdate } = renderStyleCreate;
    const updateInput = {
      ...renderStyleUpdate,
      expected_revision: 0,
      intent: { content_focus: "visual" as const, moods: ["warm" as const], use_cases: ["launch"] },
      render_style_id: renderStyleId,
    };
    await expect(update.execute(update.inputSchema.parse(updateInput), context()))
      .resolves.toMatchObject({ revision: 1 });
    await expect(update.execute(update.inputSchema.parse(updateInput), context()))
      .rejects.toThrow("REVISION_CONFLICT");
    await expect(list.execute({}, context())).resolves.toMatchObject({
      builtins: [expect.objectContaining({
        compatible_inputs: ["image"],
        display_name: "Test builtin",
        visual_traits: ["warm"],
      })],
      managed: [expect.objectContaining({ revision: 1 })],
    });
    await expect(remove.execute({
      expected_revision: 1,
      render_style_id: renderStyleId,
    }, context())).resolves.toEqual({ removed: true });
  });

  test.each([
    ["render-style.list", {}],
    ["render-style.create", renderStyleCreate],
    ["render-style.update", (() => {
      const { base_bundle: _baseBundle, ...input } = renderStyleCreate;
      return { ...input, expected_revision: 0, render_style_id: renderStyleId };
    })()],
    ["render-style.remove", { expected_revision: 0, render_style_id: renderStyleId }],
  ] as const)("does not delegate %s after cancellation", async (id, input) => {
    const entries: string[] = [];
    const tool = definition(id, cancellationPort(entries));
    const cancelled: ToolCancellationToken = {
      aborted: true,
      throwIfAborted() { throw new Error("ABORTED"); },
    };
    await expect(tool.execute(tool.inputSchema.parse(input), context(cancelled)))
      .rejects.toThrow("ABORTED");
    expect(entries).toEqual([]);
  });

  test("bounds both catalog arrays before validating later entries", async () => {
    const port = new InMemoryConfigurationPort();
    const validManaged = renderStyleRecord(renderStyleCreate);
    port.listRenderStyles = async () => ({
      builtins: [
        ...Array.from({ length: 500 }, () => builtin),
        { ...builtin, display_name: "" },
      ],
      managed: [
        ...Array.from({ length: 500 }, () => validManaged),
        { render_style_id: "invalid" } as never,
      ],
    });
    await expect(definition("render-style.list", port.asPort()).execute({}, context()))
      .resolves.toMatchObject({
        builtins: Array.from({ length: 500 }, () => expect.any(Object)),
        managed: Array.from({ length: 500 }, () => expect.any(Object)),
      });
  });

  test("rejects extra, inherited, and accessor-based port authority", () => {
    const memory = new InMemoryConfigurationPort();
    const port = memory.asPort();
    const accessorPort = { ...port };
    Object.defineProperty(accessorPort, "listRenderStyles", {
      get() { return port.listRenderStyles; },
    });
    expect(() => createConfigurationToolDefinitions({
      ...port,
      extra: async () => undefined,
    } as never)).toThrow("Invalid Agent configuration port");
    expect(() => createConfigurationToolDefinitions(memory as never))
      .toThrow("Invalid Agent configuration port");
    expect(() => createConfigurationToolDefinitions(accessorPort))
      .toThrow("Invalid Agent configuration port");
  });

  test("captures callables once and validates outputs before returning them", async () => {
    const memory = new InMemoryConfigurationPort();
    const port = { ...memory.asPort() };
    const definitions = createConfigurationToolDefinitions(port);
    port.createRenderStyle = async () => { throw new Error("replaced"); };
    await expect(definitions[1].execute(renderStyleCreate, context()))
      .resolves.toMatchObject({ render_style_id: renderStyleId });

    const invalidPort = new InMemoryConfigurationPort();
    invalidPort.createRenderStyle = async () => ({ render_style_id: renderStyleId } as never);
    await expect(definition("render-style.create", invalidPort.asPort())
      .execute(renderStyleCreate, context())).rejects.toThrow();
  });

  test("emits only a bounded mutation identity summary", async () => {
    const emit = vi.fn(async () => undefined);
    const create = definition("render-style.create");
    await create.execute(renderStyleCreate, context(undefined, emit));
    expect(emit).toHaveBeenCalledWith({
      record_id: renderStyleId,
      revision: 0,
      tool_operation: "render-style.create",
    });
    expect(JSON.stringify(emit.mock.calls)).not.toContain("A restrained style");
  });
});

function cancellationPort(entries: string[]): AgentConfigurationManagementPort {
  const style = renderStyleRecord(renderStyleCreate);
  return Object.freeze({
    async createRenderStyle() {
      entries.push("createRenderStyle");
      return style;
    },
    async listRenderStyles() {
      entries.push("listRenderStyles");
      return { builtins: [], managed: [] };
    },
    async removeRenderStyle() {
      entries.push("removeRenderStyle");
      return { removed: true } as const;
    },
    async updateRenderStyle() {
      entries.push("updateRenderStyle");
      return style;
    },
  });
}
