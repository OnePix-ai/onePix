import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationTaskIdSchema,
  strictJsonValueSchema,
  type StrictJsonValue,
} from "./common.js";

const maxPromptCharacters = 20_000;
const maxOutputTokens = 32_768;

export const textResponseFormatSchema = z.enum(["text", "json"]);
export type TextResponseFormat = z.infer<typeof textResponseFormatSchema>;

export const textGenerationRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  max_output_tokens: z.number().int().positive().max(maxOutputTokens),
  prompt: z.string().min(1).max(maxPromptCharacters),
  response_format: textResponseFormatSchema,
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  temperature: z.number().finite().min(0).max(2),
}).strict();
export type TextGenerationRequest = z.infer<typeof textGenerationRequestSchema>;

const textGenerationResultShape = {
  adapter: adapterIdentitySchema,
  diagnostics: z.array(generationDiagnosticSchema),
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

export interface TextGenerationPort {
  generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult>;
}
