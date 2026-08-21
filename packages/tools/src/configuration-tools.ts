import {
  renderStyleCreateInputSchema,
  renderStyleRecordSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  isoDateTimeSchema,
  templateBundleRefSchema,
  type RenderStyleCreateInputV2,
  type RenderStyleRecordV2,
  type RenderStyleRemoveInputV2,
  type RenderStyleUpdateInputV2,
} from "@onepix/domain";
import { z } from "zod";

import type { ToolCancellationToken, ToolContext, ToolDefinition } from "./definition.js";

const maximumListItems = 500;
const revisionSchema = z.int().nonnegative();
const renderStyleIdSchema = z.string().regex(/^render_style_[a-z0-9]{26}$/u);
const safeNameSchema = z.string().min(1).max(128)
  .regex(/^[^\u0000-\u001f\u007f/\\]+$/u);
const safeDescriptionSchema = z.string().max(500)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
// JSON Schema does not carry JavaScript's Unicode-property regexp flag through
// the Tool-owned schema round-trip. Keep the portable boundary Unicode-safe;
// the domain service remains the final authority for exact letter/number rules.
const safeTagSchema = z.string().min(1).max(48)
  .regex(/^[A-Za-z0-9\u0080-\uFFFF][A-Za-z0-9\u0080-\uFFFF._ -]*$/u);
const colorSchema = z.string().regex(/^#[0-9A-F]{6}$/u);
const portableRenderStyleSpecSchema = z.strictObject({
  colors: z.strictObject({
    accent: colorSchema,
    ink: colorSchema,
    muted: colorSchema,
    surface: colorSchema,
  }),
  composition: z.strictObject({
    density: z.enum(["compact", "balanced", "spacious"]),
    text_align: z.enum(["left", "center", "right"]),
  }),
  media: z.strictObject({
    corner_radius_px: z.number().int().min(0).max(64),
    fit: z.enum(["cover", "contain"]),
    position: z.enum(["center", "top", "bottom"]),
  }),
  typography: z.strictObject({
    body_line_height: z.number().min(1.1).max(2),
    body_size_px: z.number().int().min(18).max(48),
    letter_spacing_em: z.number().min(-0.04).max(0.12),
    title_line_height: z.number().min(0.9).max(1.5),
    title_size_px: z.number().int().min(24).max(160),
    title_weight: z.number().int().min(300).max(900).multipleOf(50),
  }),
});
const portableRenderStyleIntentSchema = z.strictObject({
  content_focus: z.enum(["visual", "balanced", "text"]),
  moods: z.array(z.enum([
    "calm",
    "energetic",
    "editorial",
    "natural",
    "playful",
    "premium",
    "technical",
    "warm",
    "bold",
    "minimal",
  ])).max(4),
  use_cases: z.array(safeTagSchema).max(8),
});
const renderStyleInputFields = {
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  intent: portableRenderStyleIntentSchema,
  spec: portableRenderStyleSpecSchema,
} as const;
const portableRenderStyleCreateInputSchema = z.strictObject({
  base_bundle: templateBundleRefSchema,
  ...renderStyleInputFields,
}) as z.ZodType<RenderStyleCreateInputV2>;
const portableRenderStyleUpdateInputSchema = z.strictObject({
  ...renderStyleInputFields,
  expected_revision: revisionSchema,
  render_style_id: renderStyleIdSchema,
}) as z.ZodType<RenderStyleUpdateInputV2>;
const portableRenderStyleRemoveInputSchema = z.strictObject({
  expected_revision: revisionSchema,
  render_style_id: renderStyleIdSchema,
}) as z.ZodType<RenderStyleRemoveInputV2>;
const portableRenderStyleRecordSchema = z.strictObject({
  base_bundle: templateBundleRefSchema,
  bundle: templateBundleRefSchema,
  created_at: isoDateTimeSchema,
  ...renderStyleInputFields,
  render_style_id: renderStyleIdSchema,
  revision: revisionSchema,
  schema_version: z.literal(2),
  updated_at: isoDateTimeSchema,
}) as z.ZodType<RenderStyleRecordV2>;

export const renderStyleListToolInputSchema = z.strictObject({});

const renderStyleBuiltinSchema = z.strictObject({
  bundle: templateBundleRefSchema,
  canvas: z.strictObject({
    dpr: z.literal(1),
    height: z.number().int().positive().max(16_384),
    width: z.number().int().positive().max(16_384),
  }),
  category: z.enum(["static", "image", "video"]),
  compatible_inputs: z.array(z.enum(["image", "video"])).max(2),
  display_name: z.string().min(1).max(256),
  summary: z.string().min(1).max(2_000),
  tags: z.array(z.string().min(1).max(128)).max(16),
  visual_traits: z.array(z.string().min(1).max(128)).max(16),
});

const renderStyleListToolOutputSchema = z.strictObject({
  builtins: z.array(renderStyleBuiltinSchema).max(maximumListItems),
  managed: z.array(portableRenderStyleRecordSchema).max(maximumListItems),
});

const removedOutputSchema = z.strictObject({ removed: z.literal(true) });

type RenderStyleListToolInput = z.infer<typeof renderStyleListToolInputSchema>;
type RenderStyleListToolOutput = z.infer<typeof renderStyleListToolOutputSchema>;
type RemovedToolOutput = z.infer<typeof removedOutputSchema>;

export type AgentRenderStyleCatalogV2 = Readonly<{
  builtins: readonly z.infer<typeof renderStyleBuiltinSchema>[];
  managed: readonly RenderStyleRecordV2[];
}>;

/**
 * Narrow configuration boundary shared by Tool definitions and the Utility
 * adapter. It deliberately uses the repository-owned cancellation token.
 */
export interface AgentConfigurationManagementPort {
  /**
   * Both catalog arrays use deterministic authoritative order. The Tool
   * projects only the first 500 entries of each array independently.
   */
  listRenderStyles(cancellation: ToolCancellationToken): Promise<AgentRenderStyleCatalogV2>;
  createRenderStyle(
    input: RenderStyleCreateInputV2,
    cancellation: ToolCancellationToken,
  ): Promise<RenderStyleRecordV2>;
  updateRenderStyle(
    input: RenderStyleUpdateInputV2,
    cancellation: ToolCancellationToken,
  ): Promise<RenderStyleRecordV2>;
  removeRenderStyle(
    input: RenderStyleRemoveInputV2,
    cancellation: ToolCancellationToken,
  ): Promise<{ readonly removed: true }>;
}

function configurationPort(port: AgentConfigurationManagementPort): AgentConfigurationManagementPort {
  if (port === null || typeof port !== "object" || Array.isArray(port)) {
    throw new Error("Invalid Agent configuration port");
  }
  const methods = [
    "listRenderStyles",
    "createRenderStyle",
    "updateRenderStyle",
    "removeRenderStyle",
  ] as const;
  const keys = Reflect.ownKeys(port);
  if (
    keys.length !== methods.length ||
    keys.some((key) =>
      typeof key !== "string" || !methods.includes(key as typeof methods[number])
    )
  ) throw new Error("Invalid Agent configuration port");
  const captured = {} as Record<
    typeof methods[number],
    (...argumentsValue: readonly unknown[]) => unknown
  >;
  for (const method of methods) {
    const descriptor = Object.getOwnPropertyDescriptor(port, method);
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "function"
    ) throw new Error("Invalid Agent configuration port");
    captured[method] = descriptor.value as (...argumentsValue: readonly unknown[]) => unknown;
  }

  return Object.freeze({
    async createRenderStyle(input: RenderStyleCreateInputV2, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.createRenderStyle, undefined, [
        input,
        cancellation,
      ]) as RenderStyleRecordV2;
    },
    async listRenderStyles(cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.listRenderStyles, undefined, [
        cancellation,
      ]) as AgentRenderStyleCatalogV2;
    },
    async removeRenderStyle(input: RenderStyleRemoveInputV2, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.removeRenderStyle, undefined, [
        input,
        cancellation,
      ]) as { readonly removed: true };
    },
    async updateRenderStyle(input: RenderStyleUpdateInputV2, cancellation: ToolCancellationToken) {
      return await Reflect.apply(captured.updateRenderStyle, undefined, [
        input,
        cancellation,
      ]) as RenderStyleRecordV2;
    },
  });
}

function mutationTrace(toolOperation: string, recordId: string, revision?: number) {
  return revision === undefined
    ? Object.freeze({ record_id: recordId, tool_operation: toolOperation })
    : Object.freeze({ record_id: recordId, revision, tool_operation: toolOperation });
}

export function createConfigurationToolDefinitions(
  portValue: AgentConfigurationManagementPort,
): readonly [
  ToolDefinition<RenderStyleListToolInput, RenderStyleListToolOutput>,
  ToolDefinition<RenderStyleCreateInputV2, RenderStyleRecordV2>,
  ToolDefinition<RenderStyleUpdateInputV2, RenderStyleRecordV2>,
  ToolDefinition<RenderStyleRemoveInputV2, RemovedToolOutput>,
] {
  const port = configurationPort(portValue);
  const renderStyleList = Object.freeze({
    approval: "never",
    async execute(_input: RenderStyleListToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const catalog = await port.listRenderStyles(context.cancellation);
      return renderStyleListToolOutputSchema.parse({
        builtins: catalog.builtins.slice(0, maximumListItems),
        managed: catalog.managed
          .slice(0, maximumListItems)
          .map((record) => renderStyleRecordSchema.parse(record)),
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
    async execute(input: RenderStyleCreateInputV2, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleCreateInputSchema.parse(input);
      const output = renderStyleRecordSchema.parse(
        await port.createRenderStyle(ownedInput, context.cancellation),
      );
      await context.trace.emit(mutationTrace(
        "render-style.create",
        output.render_style_id,
        output.revision,
      ));
      return output;
    },
    id: "render-style.create",
    idempotency: "keyed",
    inputSchema: portableRenderStyleCreateInputSchema,
    outputSchema: portableRenderStyleRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleCreateInputV2, RenderStyleRecordV2>);
  const renderStyleUpdate = Object.freeze({
    approval: "conditional",
    async execute(input: RenderStyleUpdateInputV2, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleUpdateInputSchema.parse(input);
      const output = renderStyleRecordSchema.parse(
        await port.updateRenderStyle(ownedInput, context.cancellation),
      );
      await context.trace.emit(mutationTrace(
        "render-style.update",
        output.render_style_id,
        output.revision,
      ));
      return output;
    },
    id: "render-style.update",
    idempotency: "keyed",
    inputSchema: portableRenderStyleUpdateInputSchema,
    outputSchema: portableRenderStyleRecordSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleUpdateInputV2, RenderStyleRecordV2>);
  const renderStyleRemove = Object.freeze({
    approval: "conditional",
    async execute(input: RenderStyleRemoveInputV2, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const ownedInput = renderStyleRemoveInputSchema.parse(input);
      const output = removedOutputSchema.parse(
        await port.removeRenderStyle(ownedInput, context.cancellation),
      );
      await context.trace.emit(mutationTrace(
        "render-style.remove",
        input.render_style_id,
      ));
      return output;
    },
    id: "render-style.remove",
    idempotency: "keyed",
    inputSchema: portableRenderStyleRemoveInputSchema,
    outputSchema: removedOutputSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<RenderStyleRemoveInputV2, RemovedToolOutput>);

  return Object.freeze([
    renderStyleList,
    renderStyleCreate,
    renderStyleUpdate,
    renderStyleRemove,
  ]);
}
