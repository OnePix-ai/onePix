import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationArtifactRefSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationTaskIdSchema,
  strictJsonRecordSchema,
} from "./common.js";

const maxPromptCharacters = 20_000;
const maxDimension = 16_384;

const dimensionSchema = z.number().int().positive().max(maxDimension);
const imageArtifactSchema = generationArtifactRefSchema.refine(
  (artifact) => artifact.kind === "image",
  "Expected an image artifact",
);
export const imageMimeTypeSchema = z.string()
  .max(128)
  .regex(/^image\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u);
export type ImageMimeType = z.infer<typeof imageMimeTypeSchema>;

export const imageGenerationRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  height: dimensionSchema,
  parameters: strictJsonRecordSchema,
  prompt: z.string().min(1).max(maxPromptCharacters),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict();
export type ImageGenerationRequest = z.infer<typeof imageGenerationRequestSchema>;

export const imageGenerationResultSchema = z.object({
  adapter: adapterIdentitySchema,
  artifact: imageArtifactSchema,
  diagnostics: z.array(generationDiagnosticSchema),
  height: dimensionSchema,
  mime_type: imageMimeTypeSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.task_id !== value.task_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Image artifact must belong to the generation task",
      path: ["artifact", "task_id"],
    });
  }
});
export type ImageGenerationResult = z.infer<typeof imageGenerationResultSchema>;

export interface ImageGenerationPort {
  generate(
    request: ImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<ImageGenerationResult>;
}
