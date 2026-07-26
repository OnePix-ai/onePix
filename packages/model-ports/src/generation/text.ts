import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationTaskIdSchema,
  strictJsonValueSchema,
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

export const textGenerationResultSchema = z.object({
  adapter: adapterIdentitySchema,
  diagnostics: z.array(generationDiagnosticSchema),
  response: z.union([z.string(), strictJsonValueSchema]),
  response_format: textResponseFormatSchema,
}).strict();
export type TextGenerationResult = z.infer<typeof textGenerationResultSchema>;

export interface TextGenerationPort {
  generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult>;
}
