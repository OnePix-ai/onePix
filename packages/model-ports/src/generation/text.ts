import { reportedModelIdSchema } from "@onepix/domain";
import { z } from "zod";
import { MAX_TEXT_GENERATION_PROMPT_BYTES as maxPromptBytes, textReasoningRequestV1Schema, textReasoningEffectiveV1Schema } from "./reasoning.js";
import {textGenerationOutputDiagnosticV1Schema} from "./output-diagnostic.js";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  strictJsonRecordSchema,
  strictJsonValueSchema,
  type StrictJsonRecord,
  type StrictJsonValue,
} from "./common.js";
import {
  managedToolNameSchema,
  type ManagedToolName,
} from "../provider/managed-tool.js";

export { managedToolNameSchema, type ManagedToolName };

export const MAX_TEXT_GENERATION_STREAM_DELTA_BYTES = 64 * 1_024;
export const MAX_TEXT_GENERATION_IMAGES = 8;
export const MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES = 9 * 1_024 * 1_024;
const maxOutputTokens = 32_768;

export const textTokenUsageSchema = z.object({
  input_tokens: z.number().int().safe().nonnegative(),
  output_tokens: z.number().int().safe().nonnegative(),
  total_tokens: z.number().int().safe().nonnegative(),
}).strict().superRefine((usage, context) => {
  if (usage.total_tokens !== usage.input_tokens + usage.output_tokens) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Total tokens must equal input plus output tokens",
      path: ["total_tokens"],
    });
  }
});
export type TextTokenUsage = z.infer<typeof textTokenUsageSchema>;

export const textResponseFormatSchema = z.enum(["text", "json"]);
export type TextResponseFormat = z.infer<typeof textResponseFormatSchema>;

// Never load a schema by URL or compile model-provided code. This checks the
// transport envelope only. The caller validates the proposal against its own
// business schema and retains sole authority to approve a subsequent action.
function boundedFunctionParameters(value: unknown): value is StrictJsonRecord {
  const pending = [{ value, depth: 0 }];
  let nodes = 0;
  let characters = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++nodes > 65_536 || current.depth > 64) return false;
    const node = current.value;
    if (typeof node === "string") {
      if ((characters += node.length) > 262_144) return false;
    }
    if (node === null || typeof node !== "object") continue;
    const array = Array.isArray(node);
    const prototype = Object.getPrototypeOf(node);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    if (Object.getOwnPropertySymbols(node).length) return false;
    const keys = Object.getOwnPropertyNames(node);
    if (nodes + pending.length + keys.length > 65_536 || (array && node.length !== keys.length - 1)) return false;
    for (const key of keys) {
      if (array && key === "length") continue;
      const field = Object.getOwnPropertyDescriptor(node, key);
      if (!field?.enumerable || !("value" in field) || ["constructor", "__proto__", "prototype"].includes(key)) return false;
      if ((characters += key.length) > 262_144 || (array && !/^(?:0|[1-9]\d*)$/u.test(key))) return false;
      if (["$ref","$dynamicRef","$recursiveRef"].includes(key) &&
          (typeof field.value !== "string" || !/^#(?:\/.*)?$/u.test(field.value))) return false;
      pending.push({ value: field.value, depth: current.depth + 1 });
    }
  }
  const parsed = strictJsonRecordSchema.safeParse(value);
  if (!parsed.success || parsed.data.type !== "object") return false;
  const { properties, required } = parsed.data;
  return (properties === undefined || (!!properties && typeof properties === "object" && !Array.isArray(properties))) &&
    (required === undefined || (Array.isArray(required) && required.every(key => typeof key === "string"))) &&
    new TextEncoder().encode(JSON.stringify(value)).byteLength <= 262_144;
}

export const textFunctionProposalSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u)
    .refine(name => !["constructor", "__proto__", "prototype"].includes(name)),
  description: z.string().min(1).max(1024).optional(),
  parameters: z.custom<StrictJsonRecord>(boundedFunctionParameters),
}).strict();
export type TextFunctionProposal = z.infer<typeof textFunctionProposalSchema>;

export const textGenerationRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  function_proposal: textFunctionProposalSchema.optional(),
  max_output_tokens: z.number().int().positive().max(maxOutputTokens),
  prompt: z.string().min(1).max(maxPromptBytes).refine(
    value => value.length <= Math.floor(maxPromptBytes / 3) || new TextEncoder().encode(value).byteLength <= maxPromptBytes,
    "Text generation prompt exceeds the UTF-8 byte limit",
  ),
  response_format: textResponseFormatSchema,
  reasoning: textReasoningRequestV1Schema.optional(),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  temperature: z.number().finite().min(0).max(2),
}).strict();
export type TextGenerationRequest = z.infer<typeof textGenerationRequestSchema>;

export const textGenerationImageRequestSchema = textGenerationRequestSchema.omit({ function_proposal: true }).extend({
  images: z.array(generationResourceRefSchema).min(1).max(MAX_TEXT_GENERATION_IMAGES),
}).superRefine((request, context) => {
  for (const [index, image] of request.images.entries()) {
    if (image.task_id !== request.task_id || ("kind" in image && image.kind !== "image")) {
      context.addIssue({
        code: "custom",
        message: "Inline image resources must be images owned by the generation task",
        path: ["images", index],
      });
    }
  }
});
export type TextGenerationImageRequest = z.infer<typeof textGenerationImageRequestSchema>;

/** Inline image preparation failed locally before any provider request was sent. */
export class TextGenerationImagesUnavailableError extends Error {
  constructor() {
    super("Inline images are unavailable");
    this.name = "TextGenerationImagesUnavailableError";
  }
}

const textGenerationResultShape = {
  reported_model_id: reportedModelIdSchema,
  output_diagnostic:textGenerationOutputDiagnosticV1Schema.optional(),
  adapter: adapterIdentitySchema,
  diagnostics: z.array(generationDiagnosticSchema),
  usage: textTokenUsageSchema.optional(),
  reasoning_effective: textReasoningEffectiveV1Schema.optional(),
};
const nonStringJsonValueSchema = strictJsonValueSchema.refine(
  (value): value is Exclude<StrictJsonValue, string> => typeof value !== "string",
  "Expected a non-string JSON response",
);

export const textGenerationResultSchema = z.discriminatedUnion("response_format", [
  z.object({
    ...textGenerationResultShape,
    response: z.string(),
    response_format: z.literal("text"),
  }).strict(),
  z.object({
    ...textGenerationResultShape,
    response: nonStringJsonValueSchema,
    response_format: z.literal("json"),
  }).strict(),
]);
export type TextGenerationResult = z.infer<typeof textGenerationResultSchema>;

const textGenerationStreamDeltaSchema = z.object({
  sequence: z.number().int().safe().nonnegative(),
  text: z.string().min(1).refine(
    (value) => new TextEncoder().encode(value).byteLength <=
      MAX_TEXT_GENERATION_STREAM_DELTA_BYTES,
    "Text generation stream delta is too large",
  ),
  type: z.literal("text.delta"),
}).strict();

const textGenerationStreamCompletedSchema = z.object({
  result: textGenerationResultSchema,
  type: z.literal("response.completed"),
}).strict();

export const textGenerationStreamEventSchema = z.discriminatedUnion("type", [
  textGenerationStreamDeltaSchema,
  textGenerationStreamCompletedSchema,
]);
export type TextGenerationStreamEvent = z.infer<
  typeof textGenerationStreamEventSchema
>;

export interface TextGenerationPort {
  generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult>;
  readonly generateWithImages?: ((
    request: TextGenerationImageRequest,
    signal: AbortSignal,
  ) => Promise<TextGenerationResult>) | undefined;
  stream?(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TextGenerationStreamEvent>;
}

export const managedToolBudgetSchema = z.object({
  max_calls: z.number().int().min(1).max(8),
}).strict();
export type ManagedToolBudget = z.infer<typeof managedToolBudgetSchema>;

const managedCitationTitleSchema = z.string().min(1).max(256)
  .refine((value) => !/[\r\n\p{Cc}\p{Cf}]/u.test(value), {
    message: "Managed tool citation title must be single-line text",
  });
const managedCitationUrlSchema = z.string().min(1).max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.hostname !== "" &&
        url.hash === "";
    } catch {
      return false;
    }
  }, { message: "Managed tool citation URL must be a safe HTTPS URL" });

export const managedToolCitationSchema = z.object({
  title: managedCitationTitleSchema,
  url: managedCitationUrlSchema,
}).strict();
export type ManagedToolCitation = z.infer<typeof managedToolCitationSchema>;

export const managedToolTraceEntrySchema = z.object({
  citations: z.array(managedToolCitationSchema).max(32),
  elapsed_ms: z.number().int().safe().nonnegative().max(300_000),
  result_count: z.number().int().safe().nonnegative().max(100),
  status: z.enum(["completed", "failed"]),
  tool: managedToolNameSchema,
}).strict();
export type ManagedToolTraceEntry = z.infer<
  typeof managedToolTraceEntrySchema
>;

export const managedTextGenerationRequestSchema = textGenerationRequestSchema.omit({ function_proposal: true }).extend({
  managed_tool_budget: managedToolBudgetSchema,
  managed_tools: z.array(managedToolNameSchema).min(1).max(5),
}).strict().superRefine((request, context) => {
  if (new Set(request.managed_tools).size !== request.managed_tools.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Managed text tools must be unique",
      path: ["managed_tools"],
    });
  }
});
export type ManagedTextGenerationRequest = z.infer<
  typeof managedTextGenerationRequestSchema
>;

const managedTextGenerationResultShape = {
  ...textGenerationResultShape,
  managed_tool_trace: z.array(managedToolTraceEntrySchema).max(8),
};
export const managedTextGenerationResultSchema = z.discriminatedUnion(
  "response_format",
  [
    z.object({
      ...managedTextGenerationResultShape,
      response: z.string(),
      response_format: z.literal("text"),
    }).strict(),
    z.object({
      ...managedTextGenerationResultShape,
      response: nonStringJsonValueSchema,
      response_format: z.literal("json"),
    }).strict(),
  ],
);
export type ManagedTextGenerationResult = z.infer<
  typeof managedTextGenerationResultSchema
>;

export interface ManagedTextGenerationPort extends TextGenerationPort {
  generateManaged(
    request: ManagedTextGenerationRequest,
    signal: AbortSignal,
  ): Promise<ManagedTextGenerationResult>;
}
