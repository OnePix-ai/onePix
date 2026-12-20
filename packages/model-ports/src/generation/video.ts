import { bailianPartnerVideo, validPartnerPrompt, isDashScopeWan3Selection, isHappyWanSelection, videoSourceRolesForSelection, reportedModelIdSchema, videoGenerationSourceMediaSchema } from "@onepix/domain";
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
  videoResourceInput("middle_frame"),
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
  inputs: z.array(videoGenerationInputSchema).max(70),
  source_media: z.array(videoGenerationSourceMediaSchema).min(1).max(70).optional(),
  parameters: directMediaParametersSchema,
  prompt: z.string().max(50_000),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((request, context) => {
  const happyWan = isHappyWanSelection(request.selection);
  const partner = bailianPartnerVideo(request.selection);
  const wan3 = isDashScopeWan3Selection(request.selection);
  const inputs = request.source_media ?? request.inputs;
  const allowedRoles: readonly string[] = videoSourceRolesForSelection(request.selection);
  if (request.source_media && (!allowedRoles.length || request.inputs.length || request.source_media.some(item => !allowedRoles.includes(item.kind)))) {
    context.addIssue({ code: "custom", path: ["source_media"], message: "Unsupported or ambiguous video source list" });
  }
  if ((!happyWan && inputs.length > 50) ||
      (partner ? !validPartnerPrompt(partner, request.prompt, inputs.length) :
      (happyWan || wan3 ? Array.from(request.prompt).length : request.prompt.length) > (happyWan ? 25_000 : maxPromptCharacters) ||
      (!request.prompt.length && (!(happyWan || wan3) || !inputs.length)))) {
    context.addIssue({ code: "custom", message: "Invalid video prompt or media count" });
  }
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
  for (const [index, input] of inputs.entries()) {
    if ("resource" in input && input.resource.task_id !== request.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Video input resource must belong to the generation task",
        path: ["inputs", index, "resource", "task_id"],
      });
    }
    if (!happyWan && "resource" in input && resourceIds.has(input.resource.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Video input resources must be distinct",
        path: ["inputs", index, "resource", "id"],
      });
    }
    if ("resource" in input) resourceIds.add(input.resource.id);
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
  last_frame: generationArtifactRefSchema.optional(),
  diagnostics: z.array(generationDiagnosticSchema),
  duration_seconds: z.number().finite().positive(),
  height: dimensionSchema,
  mime_type: videoMimeTypeSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.last_frame && (value.last_frame.task_id !== value.task_id || value.last_frame.kind !== "image" || value.last_frame.id === value.artifact.id)) {
    context.addIssue({ code: "custom", path: ["last_frame"], message: "Expected a distinct task-owned last-frame image" });
  }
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
