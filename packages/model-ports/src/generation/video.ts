import { reportedModelIdSchema } from "@onepix/domain";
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
const videoArtifactSchema = generationArtifactRefSchema.refine(
  (artifact) => artifact.kind === "video",
  "Expected a video artifact",
);
export const videoMimeTypeSchema = z.string()
  .max(128)
  .regex(/^video\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u);
export type VideoMimeType = z.infer<typeof videoMimeTypeSchema>;

const videoResourceInput = <Kind extends string>(kind: Kind) => z.object({
  kind: z.literal(kind),
  resource: generationResourceRefSchema,
}).strict();

export const videoGenerationInputSchema = z.discriminatedUnion("kind", [
  videoResourceInput("first_frame"),
  videoResourceInput("last_frame"),
  videoResourceInput("first_clip"),
  videoResourceInput("reference_image"),
  videoResourceInput("reference_video"),
  videoResourceInput("reference_audio"),
  videoResourceInput("driving_audio"),
  videoResourceInput("driving_audio_left"),
  videoResourceInput("driving_audio_right"),
]);
export type VideoGenerationInput = z.infer<typeof videoGenerationInputSchema>;

const singularInputKinds = new Set([
  "first_frame",
  "last_frame",
  "first_clip",
  "driving_audio",
  "driving_audio_left",
  "driving_audio_right",
]);

export const videoGenerationRequestSchema = z.object({
  // Minimum source needed to cover an authored cut, including its trim-in.
  minimum_duration_seconds: z.number().finite().positive().optional(),
  correlation_id: correlationIdSchema,
  height: dimensionSchema,
  inputs: z.array(videoGenerationInputSchema).max(50),
  parameters: directMediaParametersSchema,
  prompt: z.string().min(1).max(maxPromptCharacters),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((request, context) => {
  if (request.inputs.some(input => input.kind === "driving_audio") &&
      request.inputs.some(input => input.kind === "driving_audio_left" || input.kind === "driving_audio_right")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Single-speaker and named two-speaker driving inputs cannot be mixed",
      path: ["inputs"],
    });
  }
  const resourceIds = new Set<string>();
  const singularKinds = new Set<string>();
  for (const [index, input] of request.inputs.entries()) {
    if (input.resource.task_id !== request.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Video input resource must belong to the generation task",
        path: ["inputs", index, "resource", "task_id"],
      });
    }
    if (resourceIds.has(input.resource.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Video input resources must be distinct",
        path: ["inputs", index, "resource", "id"],
      });
    }
    resourceIds.add(input.resource.id);
    if (singularInputKinds.has(input.kind)) {
      if (singularKinds.has(input.kind)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Video input role may only appear once",
          path: ["inputs", index, "kind"],
        });
      }
      singularKinds.add(input.kind);
    }
  }
});
export type VideoGenerationRequest = z.infer<typeof videoGenerationRequestSchema>;

export const videoGenerationResultSchema = z.object({
  reported_model_id: reportedModelIdSchema,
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
