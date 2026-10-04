import type {
  JsonObject,
  MediaProcessOptions,
  MediaUseCaseBudget,
  RenderUseCaseRequest,
  SpeechSynthesisOptions,
} from "@onepix/application";
import {
  artifactRefSchema,
  previewRefSchema,
  resourceRefSchema,
  taskIdSchema,
  templateBundleRefSchema,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

import type { ToolContext, ToolDefinition } from "./definition.js";

const MEBIBYTE = 1024 * 1024;
const MINUTE_MS = 60_000;

export const mediaToolLimits = Object.freeze({
  media: Object.freeze({
    max_bytes: 512 * MEBIBYTE,
    max_duration_ms: 2 * 60 * MINUTE_MS,
    timeout_ms: 15 * MINUTE_MS,
  }),
  render: Object.freeze({
    max_bytes: 24 * MEBIBYTE,
    max_duration_ms: 15_000,
    timeout_ms: 15_000,
  }),
  speech: Object.freeze({
    max_bytes: 128 * MEBIBYTE,
    max_duration_ms: 30 * MINUTE_MS,
    timeout_ms: 5 * MINUTE_MS,
  }),
} as const);

function budgetSchema(limits: MediaUseCaseBudget) {
  return z.strictObject({
    max_bytes: z.int().positive().max(limits.max_bytes),
    max_duration_ms: z.int().positive().max(limits.max_duration_ms),
    timeout_ms: z.int().positive().max(limits.timeout_ms),
  });
}

const canvasSchema = z.strictObject({
  height: z.int().positive().max(16_384),
  width: z.int().positive().max(16_384),
});
const stableParameterIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u);
const stableVoiceIdSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]{0,127}$/u);
const booleanParameterSchema = z.strictObject({ id: stableParameterIdSchema, value: z.boolean() });
const numberParameterSchema = z.strictObject({ id: stableParameterIdSchema, value: z.number().finite() });
const stringParameterSchema = z.strictObject({ id: stableParameterIdSchema, value: z.string().max(20_000) });

export const mediaProcessToolInputSchema = z.strictObject({
  budget: budgetSchema(mediaToolLimits.media),
  options: z.strictObject({
    format: z.enum(["mp3", "mp4", "png", "wav", "webm"]),
    operation: z.enum(["normalize", "thumbnail", "transcode"]),
  }),
  schema_version: z.literal(1),
  source: resourceRefSchema,
  task_id: taskIdSchema,
});

export const renderToolInputSchema = z.strictObject({
  budget: budgetSchema(mediaToolLimits.render),
  bundle: templateBundleRefSchema,
  expected_canvas: canvasSchema,
  parameters: z.strictObject({
    booleans: z.array(booleanParameterSchema).max(128),
    numbers: z.array(numberParameterSchema).max(128),
    strings: z.array(stringParameterSchema).max(128),
  }),
  purpose: z.enum(["frame", "preview"]),
  resource_grants: z.array(z.strictObject({
    id: stableParameterIdSchema,
    resource: resourceRefSchema,
  })).max(128),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
});

export const speechSynthesizeToolInputSchema = z.strictObject({
  budget: budgetSchema(mediaToolLimits.speech),
  options: z.strictObject({
    format: z.enum(["mp3", "wav"]),
    speed: z.number().min(0.5).max(2),
    voice_id: stableVoiceIdSchema,
  }),
  reference_audio: resourceRefSchema.optional(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  text: z.string().min(1).max(20_000),
});

const mediaProcessToolOutputSchema = z.strictObject({
  artifact: artifactRefSchema,
  summary: z.strictObject({
    format: z.enum(["mp3", "mp4", "png", "wav", "webm"]),
    kind: z.enum(["audio", "image", "video"]),
    operation: z.enum(["normalize", "thumbnail", "transcode"]),
  }),
});

const renderToolOutputSchema = z.strictObject({
  preview: previewRefSchema,
  summary: z.strictObject({
    kind: z.literal("preview"),
    purpose: z.enum(["frame", "preview"]),
  }),
});

const speechSynthesizeToolOutputSchema = z.strictObject({
  artifact: artifactRefSchema,
  summary: z.strictObject({
    characters: z.int().nonnegative().max(20_000),
    format: z.enum(["mp3", "wav"]),
    kind: z.literal("audio"),
  }),
});

type MediaProcessToolInput = z.infer<typeof mediaProcessToolInputSchema>;
type RenderToolInput = z.infer<typeof renderToolInputSchema>;
type SpeechSynthesizeToolInput = z.infer<typeof speechSynthesizeToolInputSchema>;
type MediaProcessToolOutput = z.infer<typeof mediaProcessToolOutputSchema>;
type RenderToolOutput = z.infer<typeof renderToolOutputSchema>;
type SpeechSynthesizeToolOutput = z.infer<typeof speechSynthesizeToolOutputSchema>;

function toolFailure(message: string) {
  return Object.freeze({
    code: "WORKFLOW_FAILED" as const,
    message,
    retryable: false,
  });
}

function assertBudget(input: { readonly budget: MediaUseCaseBudget }, context: ToolContext): void {
  if (input.budget.timeout_ms > context.budgetConsumption.time_ms) {
    throw toolFailure("Tool requested budget exceeds the admitted budget");
  }
}

function assertTaskOwner(actual: TaskId, context: ToolContext, message: string): void {
  if (actual !== context.pipelineTaskId) {
    throw toolFailure(message);
  }
}

function assertInputOwnership(
  taskId: TaskId,
  references: readonly { readonly task_id: TaskId }[],
  context: ToolContext,
): void {
  assertTaskOwner(taskId, context, "Tool input is not owned by the pipeline task");
  for (const reference of references) {
    assertTaskOwner(reference.task_id, context, "Tool input is not owned by the pipeline task");
  }
}

function requireCapability<T>(capability: T | undefined): T {
  if (capability === undefined) {
    throw toolFailure("Tool capability is unavailable");
  }
  return capability;
}

function expectedMediaArtifactKind(
  options: MediaProcessToolInput["options"],
): "audio" | "image" | "video" {
  const audio = options.format === "mp3" || options.format === "wav";
  const video = options.format === "mp4" || options.format === "webm";
  if (options.operation === "thumbnail" && options.format === "png") {
    return "image";
  }
  if (options.operation === "normalize" && audio) {
    return "audio";
  }
  if (options.operation === "transcode" && (audio || video)) {
    return audio ? "audio" : "video";
  }
  throw toolFailure("Media Tool operation and format are incompatible");
}

function renderParameters(entries: RenderToolInput["parameters"]): JsonObject {
  const parameters: Record<string, boolean | number | string> = Object.create(null) as Record<
    string,
    boolean | number | string
  >;
  for (const entriesOfType of [entries.booleans, entries.numbers, entries.strings]) {
    for (const entry of entriesOfType) {
      if (Object.hasOwn(parameters, entry.id)) {
        throw toolFailure("Render Tool parameter identifiers must be unique");
      }
      parameters[entry.id] = entry.value;
    }
  }
  return Object.freeze(parameters);
}

function renderResourceGrants(
  entries: RenderToolInput["resource_grants"],
): Readonly<Record<string, z.infer<typeof resourceRefSchema>>> {
  const grants: Record<string, z.infer<typeof resourceRefSchema>> = Object.create(null) as Record<
    string,
    z.infer<typeof resourceRefSchema>
  >;
  for (const entry of entries) {
    if (Object.hasOwn(grants, entry.id)) {
      throw toolFailure("Render Tool resource identifiers must be unique");
    }
    grants[entry.id] = entry.resource;
  }
  return Object.freeze(grants);
}

const mediaProcessTool = Object.freeze({
  approval: "conditional",
  async execute(input, context) {
    assertBudget(input, context);
    assertInputOwnership(input.task_id, [input.source], context);
    const expectedKind = expectedMediaArtifactKind(input.options);
    const artifact = artifactRefSchema.parse(await requireCapability(context.useCases.media).process(
      {
        budget: input.budget,
        options: input.options as MediaProcessOptions,
        source: input.source,
        task_id: input.task_id,
      },
      context.cancellation,
    ));
    assertTaskOwner(artifact.task_id, context, "Tool output is not owned by the pipeline task");
    if (artifact.kind !== expectedKind) {
      throw toolFailure("Media Tool artifact kind does not match its format");
    }
    await context.trace.emit({
      artifact_id: artifact.id,
      operation: input.options.operation,
      tool_operation: "media.process",
    });
    return {
      artifact,
      summary: {
        format: input.options.format,
        kind: expectedKind,
        operation: input.options.operation,
      },
    };
  },
  id: "media.process",
  idempotency: "keyed",
  inputSchema: mediaProcessToolInputSchema,
  outputSchema: mediaProcessToolOutputSchema,
  sideEffect: "local-write",
  trace: "summary-only",
  version: "1.0.0",
} satisfies ToolDefinition<MediaProcessToolInput, MediaProcessToolOutput>);

const mediaRenderTool = Object.freeze({
  approval: "conditional",
  async execute(input, context) {
    assertBudget(input, context);
    assertInputOwnership(input.task_id, input.resource_grants.map((entry) => entry.resource), context);
    const parameters = renderParameters(input.parameters);
    const resourceGrants = renderResourceGrants(input.resource_grants);
    const request: RenderUseCaseRequest = {
      budget: input.budget,
      bundle: input.bundle,
      expected_canvas: input.expected_canvas,
      parameters,
      purpose: input.purpose,
      resource_grants: resourceGrants,
      task_id: input.task_id,
    };
    const preview = previewRefSchema.parse(await requireCapability(context.useCases.render).render(
      request,
      context.cancellation,
    ));
    assertTaskOwner(preview.task_id, context, "Tool output is not owned by the pipeline task");
    await context.trace.emit({
      preview_id: preview.id,
      purpose: input.purpose,
      tool_operation: "media.render",
    });
    return {
      preview,
      summary: { kind: "preview", purpose: input.purpose },
    };
  },
  id: "media.render",
  idempotency: "keyed",
  inputSchema: renderToolInputSchema,
  outputSchema: renderToolOutputSchema,
  sideEffect: "local-write",
  trace: "summary-only",
  version: "1.0.0",
} satisfies ToolDefinition<RenderToolInput, RenderToolOutput>);

const speechSynthesizeTool = Object.freeze({
  approval: "always",
  async execute(input, context) {
    assertBudget(input, context);
    assertInputOwnership(
      input.task_id,
      input.reference_audio === undefined ? [] : [input.reference_audio],
      context,
    );
    const artifact = artifactRefSchema.parse(await requireCapability(context.useCases.speech).synthesize(
      {
        budget: input.budget,
        options: input.options as SpeechSynthesisOptions,
        ...(input.reference_audio === undefined ? {} : { reference_audio: input.reference_audio }),
        task_id: input.task_id,
        text: input.text,
      },
      context.cancellation,
    ));
    assertTaskOwner(artifact.task_id, context, "Tool output is not owned by the pipeline task");
    if (artifact.kind !== "audio") {
      throw toolFailure("Speech Tool returned an invalid artifact kind");
    }
    await context.trace.emit({
      artifact_id: artifact.id,
      characters: input.text.length,
      format: input.options.format,
      tool_operation: "speech.synthesize",
    });
    return {
      artifact,
      summary: {
        characters: input.text.length,
        format: input.options.format,
        kind: "audio",
      },
    };
  },
  id: "speech.synthesize",
  idempotency: "unsafe",
  inputSchema: speechSynthesizeToolInputSchema,
  outputSchema: speechSynthesizeToolOutputSchema,
  sideEffect: "external-cost",
  trace: "summary-only",
  version: "1.0.0",
} satisfies ToolDefinition<SpeechSynthesizeToolInput, SpeechSynthesizeToolOutput>);

export function createMediaToolDefinitions(): readonly [
  typeof mediaProcessTool,
  typeof mediaRenderTool,
  typeof speechSynthesizeTool,
] {
  return Object.freeze([mediaProcessTool, mediaRenderTool, speechSynthesizeTool]);
}

export type {
  MediaProcessToolInput,
  MediaProcessToolOutput,
  RenderToolInput,
  RenderToolOutput,
  SpeechSynthesizeToolInput,
  SpeechSynthesizeToolOutput,
};
