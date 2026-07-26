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
const videoArtifactSchema = generationArtifactRefSchema.refine(
  (artifact) => artifact.kind === "video",
  "Expected a video artifact",
);
export const videoMimeTypeSchema = z.string()
  .max(128)
  .regex(/^video\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u);
export type VideoMimeType = z.infer<typeof videoMimeTypeSchema>;

export const videoGenerationRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  height: dimensionSchema,
  parameters: strictJsonRecordSchema,
  prompt: z.string().min(1).max(maxPromptCharacters),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict();
export type VideoGenerationRequest = z.infer<typeof videoGenerationRequestSchema>;

export const videoGenerationResultSchema = z.object({
  adapter: adapterIdentitySchema,
  artifact: videoArtifactSchema,
  diagnostics: z.array(generationDiagnosticSchema),
  duration_seconds: z.number().finite().positive(),
  height: dimensionSchema,
  mime_type: videoMimeTypeSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.task_id !== value.task_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Video artifact must belong to the generation task",
      path: ["artifact", "task_id"],
    });
  }
});
export type VideoGenerationResult = z.infer<typeof videoGenerationResultSchema>;

export interface VideoGenerationPort {
  generate(
    request: VideoGenerationRequest,
    signal: AbortSignal,
  ): Promise<VideoGenerationResult>;
}
