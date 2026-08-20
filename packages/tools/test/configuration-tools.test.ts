import { describe, expect, test } from "vitest";

import {
  createConfigurationToolDefinitions,
  renderStyleListToolInputSchema,
  taskTemplateListToolInputSchema,
  ToolRegistry,
  type AgentConfigurationManagementPort,
  type AgentRenderStyleCatalogV1,
  type ToolCancellationToken,
  type ToolContext,
} from "@onepix/tools";
import type {
  RenderStyleCreateInputV1,
  RenderStyleRecordV1,
  RenderStyleRemoveInputV1,
  RenderStyleUpdateInputV1,
  TaskTemplateCreateInputV1,
  TaskTemplateRecordV1,
  TaskTemplateRemoveInputV1,
  TaskTemplateUpdateInputV1,
} from "@onepix/domain";
import { templateBundleRefSchema } from "@onepix/domain";

const projectId = `project_${"a".repeat(26)}`;
const taskTemplateId = `task_template_${"b".repeat(26)}`;
const renderStyleId = `render_style_${"c".repeat(26)}`;
const timestamp = "2026-08-20T00:00:00.000Z";
const bundle = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.320x180.test",
  version: "1.0.0",
});

const taskTemplateCreate = {
  description: "A concise task template.",
  display_name: "Concise template",
  draft: { kind: "motion", prompt: "A quiet river at dusk." },
  project_id: projectId,
  task_display_title: "River at dusk",
} as const satisfies TaskTemplateCreateInputV1;

const renderStyleCreate = {
  base_bundle: bundle,
  description: "A restrained style.",
  display_name: "Restrained",
  tokens: {
    accent: "#AA5500",
    ink: "#112233",
    muted: "#667788",
    surface: "#FFFFFF",
    title_size_px: 48,
  },
} as const satisfies RenderStyleCreateInputV1;

function taskTemplateRecord(
  input: TaskTemplateCreateInputV1,
  revision = 0,
): TaskTemplateRecordV1 {
  return {
    ...input,
    created_at: timestamp,
    revision,
    schema_version: 1,
    task_template_id: taskTemplateId,
    updated_at: timestamp,
  };
}

function renderStyleRecord(
  input: RenderStyleCreateInputV1,
  revision = 0,
): RenderStyleRecordV1 {
  return {
    ...input,
    bundle,
    created_at: timestamp,
    render_style_id: renderStyleId,
    revision,
    schema_version: 1,
    updated_at: timestamp,
  };
}

function context(cancellation: ToolCancellationToken = {
  aborted: false,
  throwIfAborted() {},
}): ToolContext {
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
    trace: { async emit() {} },
    useCases: {},
  };
}

class InMemoryConfigurationPort implements AgentConfigurationManagementPort {
  readonly taskTemplates = new Map<string, TaskTemplateRecordV1>();
  readonly renderStyles = new Map<string, RenderStyleRecordV1>();

  async listTaskTemplates(project: string | undefined, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    return [...this.taskTemplates.values()].filter((record) => project === undefined || record.project_id === project);
  }

  async createTaskTemplate(input: TaskTemplateCreateInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const record = taskTemplateRecord(input);
    this.taskTemplates.set(record.task_template_id, record);
    return record;
  }

  async updateTaskTemplate(input: TaskTemplateUpdateInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const current = this.taskTemplates.get(input.task_template_id);
    if (current === undefined || current.revision !== input.expected_revision) throw new Error("REVISION_CONFLICT");
    const { expected_revision: _expectedRevision, ...replacement } = input;
    const record = { ...current, ...replacement, revision: current.revision + 1, updated_at: timestamp };
    this.taskTemplates.set(record.task_template_id, record);
    return record;
  }

  async removeTaskTemplate(input: TaskTemplateRemoveInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const current = this.taskTemplates.get(input.task_template_id);
    if (current === undefined || current.revision !== input.expected_revision) throw new Error("REVISION_CONFLICT");
    this.taskTemplates.delete(input.task_template_id);
    return { removed: true } as const;
  }

  async listRenderStyles(cancellation: ToolCancellationToken): Promise<AgentRenderStyleCatalogV1> {
    cancellation.throwIfAborted();
    return { builtins: [{ bundle, display_name: "Test builtin", summary: "A safe builtin." }], managed: [...this.renderStyles.values()] };
  }

  async createRenderStyle(input: RenderStyleCreateInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const record = renderStyleRecord(input);
    this.renderStyles.set(record.render_style_id, record);
    return record;
  }

  async updateRenderStyle(input: RenderStyleUpdateInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const current = this.renderStyles.get(input.render_style_id);
    if (current === undefined || current.revision !== input.expected_revision) throw new Error("REVISION_CONFLICT");
    const { expected_revision: _expectedRevision, ...replacement } = input;
    const record = { ...current, ...replacement, revision: current.revision + 1, updated_at: timestamp };
    this.renderStyles.set(record.render_style_id, record);
    return record;
  }

  async removeRenderStyle(input: RenderStyleRemoveInputV1, cancellation: ToolCancellationToken) {
    cancellation.throwIfAborted();
    const current = this.renderStyles.get(input.render_style_id);
    if (current === undefined || current.revision !== input.expected_revision) throw new Error("REVISION_CONFLICT");
    this.renderStyles.delete(input.render_style_id);
    return { removed: true } as const;
  }
}

function fixture(port: AgentConfigurationManagementPort = new InMemoryConfigurationPort()) {
  return { port, registry: new ToolRegistry(createConfigurationToolDefinitions(port)) };
}

function definition(id: string, port?: AgentConfigurationManagementPort) {
  const resolved = fixture(port).registry.resolve({ id, version: "1.0.0" });
  if (resolved === undefined) throw new Error(`Missing ${id}`);
  return resolved;
}

describe("Agent configuration Tool policy", () => {
  test("publishes exactly eight safe reads and conditional keyed local writes", () => {
    const definitions = createConfigurationToolDefinitions(new InMemoryConfigurationPort());

    expect(definitions.map(({ approval, id, idempotency, sideEffect, trace, version }) => ({ approval, id, idempotency, sideEffect, trace, version }))).toEqual([
      { approval: "never", id: "task-template.list", idempotency: "safe", sideEffect: "none", trace: "input", version: "1.0.0" },
      { approval: "conditional", id: "task-template.create", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "task-template.update", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "task-template.remove", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "never", id: "render-style.list", idempotency: "safe", sideEffect: "none", trace: "input", version: "1.0.0" },
      { approval: "conditional", id: "render-style.create", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "render-style.update", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
      { approval: "conditional", id: "render-style.remove", idempotency: "keyed", sideEffect: "local-write", trace: "summary-only", version: "1.0.0" },
    ]);
    for (const item of definitions) {
      try {
        new ToolRegistry([item]);
      } catch (error) {
        throw new Error(`Registry rejected ${item.id}`, { cause: error });
      }
    }
  });

  test("keeps list wrappers and all CRUD inputs strict", () => {
    expect(taskTemplateListToolInputSchema.parse({ project_id: projectId })).toEqual({ project_id: projectId });
    expect(renderStyleListToolInputSchema.parse({})).toEqual({});
    expect(() => taskTemplateListToolInputSchema.parse({ project_id: projectId, root_path: "/private" })).toThrow();
    expect(() => renderStyleListToolInputSchema.parse({ actor: "agent" })).toThrow();

    for (const [id, input] of [
      ["task-template.create", { ...taskTemplateCreate, approval_id: "forged" }],
      ["task-template.update", { ...taskTemplateCreate, expected_revision: 0, task_template_id: taskTemplateId, root_path: "/private" }],
      ["task-template.remove", { expected_revision: 0, task_template_id: taskTemplateId, actor: "agent" }],
      ["render-style.create", { ...renderStyleCreate, credential: "forged" }],
      ["render-style.update", { ...renderStyleCreate, expected_revision: 0, render_style_id: renderStyleId, root_path: "/private" }],
      ["render-style.remove", { expected_revision: 0, render_style_id: renderStyleId, actor: "agent" }],
    ] as const) {
      expect(() => definition(id).inputSchema.parse(input)).toThrow();
    }
  });
});

describe("Agent configuration Tool execution", () => {
  test("delegates task-template revision-aware lifecycle through the in-memory boundary", async () => {
    const memory = new InMemoryConfigurationPort();
    const create = definition("task-template.create", memory);
    const update = definition("task-template.update", memory);
    const remove = definition("task-template.remove", memory);
    const list = definition("task-template.list", memory);

    await expect(create.execute(create.inputSchema.parse(taskTemplateCreate), context())).resolves.toMatchObject({ task_template_id: taskTemplateId, revision: 0 });
    const { project_id: _projectId, ...taskTemplateUpdate } = taskTemplateCreate;
    const updateInput = { ...taskTemplateUpdate, expected_revision: 0, task_template_id: taskTemplateId };
    await expect(update.execute(update.inputSchema.parse(updateInput), context())).resolves.toMatchObject({ revision: 1 });
    await expect(update.execute(update.inputSchema.parse(updateInput), context())).rejects.toThrow("REVISION_CONFLICT");
    await expect(list.execute(list.inputSchema.parse({ project_id: projectId }), context())).resolves.toMatchObject({ templates: [expect.objectContaining({ revision: 1 })] });
    await expect(remove.execute(remove.inputSchema.parse({ expected_revision: 1, task_template_id: taskTemplateId }), context())).resolves.toEqual({ removed: true });
  });

  test("delegates render-style revision-aware lifecycle through the in-memory boundary", async () => {
    const memory = new InMemoryConfigurationPort();
    const create = definition("render-style.create", memory);
    const update = definition("render-style.update", memory);
    const remove = definition("render-style.remove", memory);
    const list = definition("render-style.list", memory);

    await expect(create.execute(create.inputSchema.parse(renderStyleCreate), context())).resolves.toMatchObject({ render_style_id: renderStyleId, revision: 0 });
    const { base_bundle: _baseBundle, ...renderStyleUpdate } = renderStyleCreate;
    const updateInput = { ...renderStyleUpdate, expected_revision: 0, render_style_id: renderStyleId };
    await expect(update.execute(update.inputSchema.parse(updateInput), context())).resolves.toMatchObject({ revision: 1 });
    await expect(update.execute(update.inputSchema.parse(updateInput), context())).rejects.toThrow("REVISION_CONFLICT");
    await expect(list.execute(list.inputSchema.parse({}), context())).resolves.toMatchObject({ builtins: [expect.objectContaining({ display_name: "Test builtin" })], managed: [expect.objectContaining({ revision: 1 })] });
    await expect(remove.execute(remove.inputSchema.parse({ expected_revision: 1, render_style_id: renderStyleId }), context())).resolves.toEqual({ removed: true });
  });

  test("checks cancellation before delegating an admitted mutation", async () => {
    const memory = new InMemoryConfigurationPort();
    const create = definition("task-template.create", memory);
    const cancelled: ToolCancellationToken = { aborted: true, throwIfAborted() { throw new Error("ABORTED"); } };

    await expect(create.execute(create.inputSchema.parse(taskTemplateCreate), context(cancelled))).rejects.toThrow("ABORTED");
    expect(memory.taskTemplates).toHaveLength(0);
  });

  test("rejects malformed port responses and caps list output at the public boundary", async () => {
    const invalidPort = new InMemoryConfigurationPort();
    invalidPort.listTaskTemplates = async () => Array.from({ length: 501 }, () => taskTemplateRecord(taskTemplateCreate));
    await expect(definition("task-template.list", invalidPort).execute({} as never, context())).rejects.toThrow();

    invalidPort.createRenderStyle = async () => ({ render_style_id: renderStyleId } as never);
    await expect(definition("render-style.create", invalidPort).execute(renderStyleCreate, context())).rejects.toThrow();
  });
});
