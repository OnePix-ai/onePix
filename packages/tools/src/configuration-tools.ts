import {
  projectIdSchema,
  renderStyleCreateInputSchema,
  renderStyleRecordSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  taskTemplateCreateInputSchema,
  taskTemplateRecordSchema,
  taskTemplateRemoveInputSchema,
  taskTemplateUpdateInputSchema,
  templateBundleRefSchema,
  isoDateTimeSchema,
  type RenderStyleCreateInputV1,
  type RenderStyleRecordV1,
  type RenderStyleRemoveInputV1,
  type RenderStyleUpdateInputV1,
  type TaskTemplateCreateInputV1,
  type TaskTemplateRecordV1,
  type TaskTemplateRemoveInputV1,
  type TaskTemplateUpdateInputV1,
} from "@onepix/domain";
import { z } from "zod";

import type { ToolCancellationToken, ToolContext, ToolDefinition } from "./definition.js";

const maximumListItems = 500;

const taskTemplateIdSchema = z.string().regex(/^task_template_[a-z0-9]{26}$/u);
const renderStyleIdSchema = z.string().regex(/^render_style_[a-z0-9]{26}$/u);
const revisionSchema = z.int().nonnegative();
const boundedTextSchema = z.string().max(65_536);
const shortTextSchema = z.string().max(512);
const taskTemplateDraftSchema = z.strictObject({
  bgm_mode: z.enum(["loop", "truncate"]).optional(),
  bgm_volume: z.number().min(0).max(1).optional(),
  concurrency: z.int().min(1).max(8).optional(),
  fps: z.int().min(1).max(120).optional(),
  goal: boundedTextSchema.optional(),
  intent: boundedTextSchema.optional(),
  kind: z.enum(["agent", "script", "assets", "avatar", "motion", "transfer", "batch"]),
  max_prompt_words: z.int().min(0).max(10_000).optional(),
  min_prompt_words: z.int().min(0).max(10_000).optional(),
  mode: z.enum(["fixed", "generate", "custom", "product"]).optional(),
  n_scenes: z.int().min(1).max(100).optional(),
  narration_max_words: z.int().min(0).max(10_000).optional(),
  narration_min_words: z.int().min(0).max(10_000).optional(),
  product_name: shortTextSchema.optional(),
  prompt: boundedTextSchema.optional(),
  script: boundedTextSchema.optional(),
  speech_speed: z.number().min(0.5).max(2).optional(),
  split_mode: z.enum(["line", "paragraph", "sentence"]).optional(),
  target_duration_seconds: z.int().min(15).max(120).optional(),
  text: boundedTextSchema.optional(),
  title: shortTextSchema.optional(),
  title_prefix: shortTextSchema.optional(),
  topics: boundedTextSchema.optional(),
  user_direction: shortTextSchema.optional(),
  voice_id: shortTextSchema.optional(),
});
const taskTemplateInputFields = {
  description: z.string().max(500),
  display_name: z.string().min(1).max(128),
  draft: taskTemplateDraftSchema,
  task_display_title: z.string().min(1).max(256),
} as const;
const portableTaskTemplateCreateInputSchema = z.strictObject({ ...taskTemplateInputFields, project_id: projectIdSchema }) as z.ZodType<TaskTemplateCreateInputV1>;
const portableTaskTemplateUpdateInputSchema = z.strictObject({ ...taskTemplateInputFields, expected_revision: revisionSchema, task_template_id: taskTemplateIdSchema }) as z.ZodType<TaskTemplateUpdateInputV1>;
const portableTaskTemplateRemoveInputSchema = z.strictObject({ expected_revision: revisionSchema, task_template_id: taskTemplateIdSchema }) as z.ZodType<TaskTemplateRemoveInputV1>;
const portableTaskTemplateRecordSchema = z.strictObject({ ...taskTemplateInputFields, created_at: isoDateTimeSchema, project_id: projectIdSchema, revision: revisionSchema, schema_version: z.literal(1), task_template_id: taskTemplateIdSchema, updated_at: isoDateTimeSchema }) as z.ZodType<TaskTemplateRecordV1>;

const renderStyleInputFields = {
  description: z.string().max(500),
  display_name: z.string().min(1).max(128),
  tokens: z.strictObject({ accent: z.string().regex(/^#[0-9A-F]{6}$/u), ink: z.string().regex(/^#[0-9A-F]{6}$/u), muted: z.string().regex(/^#[0-9A-F]{6}$/u), surface: z.string().regex(/^#[0-9A-F]{6}$/u), title_size_px: z.int().min(24).max(160) }),
} as const;
const portableRenderStyleCreateInputSchema = z.strictObject({ base_bundle: templateBundleRefSchema, ...renderStyleInputFields }) as z.ZodType<RenderStyleCreateInputV1>;
const portableRenderStyleUpdateInputSchema = z.strictObject({ ...renderStyleInputFields, expected_revision: revisionSchema, render_style_id: renderStyleIdSchema }) as z.ZodType<RenderStyleUpdateInputV1>;
const portableRenderStyleRemoveInputSchema = z.strictObject({ expected_revision: revisionSchema, render_style_id: renderStyleIdSchema }) as z.ZodType<RenderStyleRemoveInputV1>;
const portableRenderStyleRecordSchema = z.strictObject({ base_bundle: templateBundleRefSchema, bundle: templateBundleRefSchema, created_at: isoDateTimeSchema, ...renderStyleInputFields, render_style_id: renderStyleIdSchema, revision: revisionSchema, schema_version: z.literal(1), updated_at: isoDateTimeSchema }) as z.ZodType<RenderStyleRecordV1>;

export const taskTemplateListToolInputSchema = z.strictObject({
  project_id: projectIdSchema.optional(),
});

export const renderStyleListToolInputSchema = z.strictObject({});

const taskTemplateListToolOutputSchema = z.strictObject({
  templates: z.array(portableTaskTemplateRecordSchema).max(maximumListItems),
});

const renderStyleBuiltinSchema = z.strictObject({
  bundle: templateBundleRefSchema,
  display_name: z.string().min(1).max(256),
  summary: z.string().min(1).max(2_000),
});

const renderStyleListToolOutputSchema = z.strictObject({
  builtins: z.array(renderStyleBuiltinSchema).max(maximumListItems),
  managed: z.array(portableRenderStyleRecordSchema).max(maximumListItems),
});

const removedOutputSchema = z.strictObject({ removed: z.literal(true) });

type TaskTemplateListToolInput = z.infer<typeof taskTemplateListToolInputSchema>;
type RenderStyleListToolInput = z.infer<typeof renderStyleListToolInputSchema>;
type TaskTemplateListToolOutput = z.infer<typeof taskTemplateListToolOutputSchema>;
type RenderStyleListToolOutput = z.infer<typeof renderStyleListToolOutputSchema>;
type RemovedToolOutput = z.infer<typeof removedOutputSchema>;

export type AgentRenderStyleCatalogV1 = Readonly<{
  builtins: readonly Readonly<{
    bundle: z.infer<typeof templateBundleRefSchema>;
    display_name: string;
    summary: string;
  }>[];
  managed: readonly RenderStyleRecordV1[];
}>;

/**
 * Narrow configuration boundary shared by Tool definitions and the Utility
 * adapter. It deliberately uses the repository-owned cancellation token.
 */
export interface AgentConfigurationManagementPort {
  /**
   * The port returns deterministic authoritative order. The Tool projects only
   * the first 500 entries, without inspecting later entries.
   */
  listTaskTemplates(
    projectId: string | undefined,
    cancellation: ToolCancellationToken,
  ): Promise<readonly TaskTemplateRecordV1[]>;
  createTaskTemplate(
    input: TaskTemplateCreateInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<TaskTemplateRecordV1>;
  updateTaskTemplate(
    input: TaskTemplateUpdateInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<TaskTemplateRecordV1>;
  removeTaskTemplate(
    input: TaskTemplateRemoveInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<{ readonly removed: true }>;
  /**
   * Both catalog arrays use deterministic authoritative order. The Tool
   * projects only the first 500 entries of each array independently.
   */
  listRenderStyles(cancellation: ToolCancellationToken): Promise<AgentRenderStyleCatalogV1>;
  createRenderStyle(
    input: RenderStyleCreateInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<RenderStyleRecordV1>;
  updateRenderStyle(
    input: RenderStyleUpdateInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<RenderStyleRecordV1>;
  removeRenderStyle(
    input: RenderStyleRemoveInputV1,
    cancellation: ToolCancellationToken,
  ): Promise<{ readonly removed: true }>;
}

function configurationPort(port: AgentConfigurationManagementPort): AgentConfigurationManagementPort {
  if (port === null || typeof port !== "object" || Array.isArray(port)) {
    throw new Error("Invalid Agent configuration port");
  }
  const methods = [
    "listTaskTemplates",
    "createTaskTemplate",
    "updateTaskTemplate",
    "removeTaskTemplate",
    "listRenderStyles",
    "createRenderStyle",
    "updateRenderStyle",
    "removeRenderStyle",
  ] as const;
  const keys = Reflect.ownKeys(port);
  if (keys.length !== methods.length || keys.some((key) => typeof key !== "string" || !methods.includes(key as typeof methods[number]))) {
    throw new Error("Invalid Agent configuration port");
  }
  const captured = {} as Record<typeof methods[number], (...argumentsValue: readonly unknown[]) => unknown>;
  for (const method of methods) {
    const descriptor = Object.getOwnPropertyDescriptor(port, method);
    if (descriptor === undefined || !("value" in descriptor) || typeof descriptor.value !== "function") {
      throw new Error("Invalid Agent configuration port");
    }
    captured[method] = descriptor.value as (...argumentsValue: readonly unknown[]) => unknown;
  }

  return Object.freeze({
    async createRenderStyle(input: RenderStyleCreateInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.createRenderStyle, undefined, [input, cancellation]) as RenderStyleRecordV1;
    },
    async createTaskTemplate(input: TaskTemplateCreateInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.createTaskTemplate, undefined, [input, cancellation]) as TaskTemplateRecordV1;
    },
    async listRenderStyles(cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.listRenderStyles, undefined, [cancellation]) as AgentRenderStyleCatalogV1;
    },
    async listTaskTemplates(projectId: string | undefined, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.listTaskTemplates, undefined, [projectId, cancellation]) as readonly TaskTemplateRecordV1[];
    },
    async removeRenderStyle(input: RenderStyleRemoveInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.removeRenderStyle, undefined, [input, cancellation]) as { readonly removed: true };
    },
    async removeTaskTemplate(input: TaskTemplateRemoveInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.removeTaskTemplate, undefined, [input, cancellation]) as { readonly removed: true };
    },
    async updateRenderStyle(input: RenderStyleUpdateInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.updateRenderStyle, undefined, [input, cancellation]) as RenderStyleRecordV1;
    },
    async updateTaskTemplate(input: TaskTemplateUpdateInputV1, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.updateTaskTemplate, undefined, [input, cancellation]) as TaskTemplateRecordV1;
    },
  });
}

function mutationTrace(toolOperation: string, recordId: string, revision?: number) {
  return revision === undefined
    ? Object.freeze({ record_id: recordId, tool_operation: toolOperation })
    : Object.freeze({ record_id: recordId, revision, tool_operation: toolOperation });
}

export function createConfigurationToolDefinitions(portValue: AgentConfigurationManagementPort): readonly [
  ToolDefinition<TaskTemplateListToolInput, TaskTemplateListToolOutput>,
  ToolDefinition<TaskTemplateCreateInputV1, TaskTemplateRecordV1>,
  ToolDefinition<TaskTemplateUpdateInputV1, TaskTemplateRecordV1>,
  ToolDefinition<TaskTemplateRemoveInputV1, RemovedToolOutput>,
  ToolDefinition<RenderStyleListToolInput, RenderStyleListToolOutput>,
  ToolDefinition<RenderStyleCreateInputV1, RenderStyleRecordV1>,
  ToolDefinition<RenderStyleUpdateInputV1, RenderStyleRecordV1>,
  ToolDefinition<RenderStyleRemoveInputV1, RemovedToolOutput>,
] {
  const port = configurationPort(portValue);
  const taskTemplateList = Object.freeze({
    approval: "never",
    async execute(input: TaskTemplateListToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const templates = (await port.listTaskTemplates(input.project_id, context.cancellation)).slice(0, maximumListItems);
      return taskTemplateListToolOutputSchema.parse({ templates: templates.map((record) => taskTemplateRecordSchema.parse(record)) });
    },
    id: "task-template.list",
    idempotency: "safe",
    inputSchema: taskTemplateListToolInputSchema,
    outputSchema: taskTemplateListToolOutputSchema,
    sideEffect: "none",
    trace: "input",
    version: "1.0.0",
  } satisfies ToolDefinition<TaskTemplateListToolInput, TaskTemplateListToolOutput>);
  const taskTemplateCreate = Object.freeze({
    approval: "conditional",
    async execute(input: TaskTemplateCreateInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = taskTemplateCreateInputSchema.parse(input);
      const output = taskTemplateRecordSchema.parse(await port.createTaskTemplate(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("task-template.create", output.task_template_id, output.revision));
      return output;
    },
    id: "task-template.create",
    idempotency: "keyed",
    inputSchema: portableTaskTemplateCreateInputSchema,
    outputSchema: portableTaskTemplateRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<TaskTemplateCreateInputV1, TaskTemplateRecordV1>);
  const taskTemplateUpdate = Object.freeze({
    approval: "conditional",
    async execute(input: TaskTemplateUpdateInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = taskTemplateUpdateInputSchema.parse(input);
      const output = taskTemplateRecordSchema.parse(await port.updateTaskTemplate(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("task-template.update", output.task_template_id, output.revision));
      return output;
    },
    id: "task-template.update",
    idempotency: "keyed",
    inputSchema: portableTaskTemplateUpdateInputSchema,
    outputSchema: portableTaskTemplateRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<TaskTemplateUpdateInputV1, TaskTemplateRecordV1>);
  const taskTemplateRemove = Object.freeze({
    approval: "conditional",
    async execute(input: TaskTemplateRemoveInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = taskTemplateRemoveInputSchema.parse(input);
      const output = removedOutputSchema.parse(await port.removeTaskTemplate(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("task-template.remove", input.task_template_id));
      return output;
    },
    id: "task-template.remove",
    idempotency: "keyed",
    inputSchema: portableTaskTemplateRemoveInputSchema,
    outputSchema: removedOutputSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<TaskTemplateRemoveInputV1, RemovedToolOutput>);
  const renderStyleList = Object.freeze({
    approval: "never",
    async execute(_input: RenderStyleListToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const catalog = await port.listRenderStyles(context.cancellation);
      const builtins = catalog.builtins.slice(0, maximumListItems);
      const managed = catalog.managed.slice(0, maximumListItems);
      return renderStyleListToolOutputSchema.parse({
        builtins,
        managed: managed.map((record) => renderStyleRecordSchema.parse(record)),
      });
    },
    id: "render-style.list",
    idempotency: "safe",
    inputSchema: renderStyleListToolInputSchema,
    outputSchema: renderStyleListToolOutputSchema,
    sideEffect: "none",
    trace: "input",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleListToolInput, RenderStyleListToolOutput>);
  const renderStyleCreate = Object.freeze({
    approval: "conditional",
    async execute(input: RenderStyleCreateInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleCreateInputSchema.parse(input);
      const output = renderStyleRecordSchema.parse(await port.createRenderStyle(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("render-style.create", output.render_style_id, output.revision));
      return output;
    },
    id: "render-style.create",
    idempotency: "keyed",
    inputSchema: portableRenderStyleCreateInputSchema,
    outputSchema: portableRenderStyleRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleCreateInputV1, RenderStyleRecordV1>);
  const renderStyleUpdate = Object.freeze({
    approval: "conditional",
    async execute(input: RenderStyleUpdateInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleUpdateInputSchema.parse(input);
      const output = renderStyleRecordSchema.parse(await port.updateRenderStyle(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("render-style.update", output.render_style_id, output.revision));
      return output;
    },
    id: "render-style.update",
    idempotency: "keyed",
    inputSchema: portableRenderStyleUpdateInputSchema,
    outputSchema: portableRenderStyleRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleUpdateInputV1, RenderStyleRecordV1>);
  const renderStyleRemove = Object.freeze({
    approval: "conditional",
    async execute(input: RenderStyleRemoveInputV1, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleRemoveInputSchema.parse(input);
      const output = removedOutputSchema.parse(await port.removeRenderStyle(ownedInput, context.cancellation));
      await context.trace.emit(mutationTrace("render-style.remove", input.render_style_id));
      return output;
    },
    id: "render-style.remove",
    idempotency: "keyed",
    inputSchema: portableRenderStyleRemoveInputSchema,
    outputSchema: removedOutputSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleRemoveInputV1, RemovedToolOutput>);

  return Object.freeze([
    taskTemplateList,
    taskTemplateCreate,
    taskTemplateUpdate,
    taskTemplateRemove,
    renderStyleList,
    renderStyleCreate,
    renderStyleUpdate,
    renderStyleRemove,
  ]);
}
