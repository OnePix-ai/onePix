import { reportedModelIdSchema } from "@onepix/domain";
import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  strictJsonValueSchema,
  type StrictJsonValue,
} from "./common.js";
import { textResponseFormatSchema, textTokenUsageSchema } from "./text.js";

const maxInputs = 16;
const maxPromptCharacters = 20_000;
const maxOutputTokens = 32_768;

const nonStringJsonValueSchema = strictJsonValueSchema.refine(
  (value): value is Exclude<StrictJsonValue, string> => typeof value !== "string",
  "Expected a non-string JSON response",
);

export const visionInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), resource: generationResourceRefSchema }).strict(),
  z.object({ kind: z.literal("video"), resource: generationResourceRefSchema }).strict(),
]);
export type VisionInput = z.infer<typeof visionInputSchema>;

export const visionAnalysisRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  inputs: z.array(visionInputSchema).min(1).max(maxInputs),
  max_output_tokens: z.number().int().positive().max(maxOutputTokens),
  prompt: z.string().min(1).max(maxPromptCharacters),
  response_format: textResponseFormatSchema,
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  temperature: z.number().finite().min(0).max(2),
}).strict().superRefine((request, context) => {
  for (const [index, input] of request.inputs.entries()) {
    if (input.resource.task_id !== request.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Vision input resource must belong to the analysis task",
        path: ["inputs", index, "resource", "task_id"],
      });
    }
  }
});
export type VisionAnalysisRequest = z.infer<typeof visionAnalysisRequestSchema>;

const visionAnalysisResultShape = {
  reported_model_id: reportedModelIdSchema,
  adapter: adapterIdentitySchema,
  diagnostics: z.array(generationDiagnosticSchema),
  usage: textTokenUsageSchema.optional(),
};

export const visionAnalysisResultSchema = z.discriminatedUnion("response_format", [
  z.object({
    ...visionAnalysisResultShape,
    response: z.string(),
    response_format: z.literal("text"),
  }).strict(),
  z.object({
    ...visionAnalysisResultShape,
    response: nonStringJsonValueSchema,
    response_format: z.literal("json"),
  }).strict(),
]);
export type VisionAnalysisResult = z.infer<typeof visionAnalysisResultSchema>;

export interface VisionAnalysisPort {
  analyze(
    request: VisionAnalysisRequest,
    signal: AbortSignal,
  ): Promise<VisionAnalysisResult>;
}
