import { reportedModelIdSchema } from "@onepix/domain";
import {imageGenerationConstraintsSchema} from "./image-configuration.js";
import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  directMediaParametersSchema,
  generationArtifactRefSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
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

export const imageGenerationInputSchema = z.object({
  kind: z.literal("reference_image"),
  resource: generationResourceRefSchema,
}).strict();
export type ImageGenerationInput = z.infer<typeof imageGenerationInputSchema>;

export const imageGenerationRequestSchema = z.object({
  dimension_constraints:imageGenerationConstraintsSchema.optional(),
  correlation_id: correlationIdSchema,
  height: dimensionSchema,
  inputs: z.array(imageGenerationInputSchema).max(16),
  parameters: directMediaParametersSchema,
  prompt: z.string().min(1).max(maxPromptCharacters),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((request, context) => {
  const resourceIds = new Set<string>();
  for (const [index, input] of request.inputs.entries()) {
    if (input.resource.task_id !== request.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Image input resource must belong to the generation task",
        path: ["inputs", index, "resource", "task_id"],
      });
    }
    if (resourceIds.has(input.resource.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Image input resources must be distinct",
        path: ["inputs", index, "resource", "id"],
      });
    }
    resourceIds.add(input.resource.id);
  }
});
export type ImageGenerationRequest = z.infer<typeof imageGenerationRequestSchema>;

export const imageGenerationResultSchema = z.object({
  reported_model_id: reportedModelIdSchema,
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
