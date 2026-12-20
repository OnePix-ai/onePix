import { bailianPartnerVideo, videoGenerationSourceMediaSchema } from "@onepix/domain";
import { generationCapabilitySelectionSchema } from "@onepix/model-ports";
import { z } from "zod";

const unsafeDisplayNamePattern =
  /[\u0000-\u001f\u007f]|\b[a-z][a-z0-9+.-]*:\/\/|^(?:\/|[a-z]:[\\/]|\\\\)|\b(?:access[_-]?key|api[_-]?key|auth|authorization|bearer|credential|password|secret|token)\s*[:=]/iu;

const rendererSafeDisplayNameSchema = z.string().min(1).max(256)
  .superRefine((value, context) => {
    if (unsafeDisplayNamePattern.test(value)) {
      context.addIssue({
        code: "custom",
        message: "Image-to-Video display name is not renderer-safe",
      });
    }
  });

export const imageToVideoCapabilityEntrySchema = z.object({
  display_name: rendererSafeDisplayNameSchema,
  local_audio_upload: z.boolean().optional(),
  local_video_upload: z.boolean().optional(),
  local_video_max_bytes: z.number().int().positive().optional(),
  media_roles: z.array(videoGenerationSourceMediaSchema.options[1].shape.kind).optional(),
  parameter_options: z.object({
    duration: z.array(z.number().int()).max(90).optional(),
    ratio: z.array(z.string().max(24)).max(16).optional(),
    resolution: z.array(z.string().max(24)).max(16).optional(),
    generate_audio: z.array(z.boolean()).max(2).optional(),
    audio: z.array(z.boolean()).max(2).optional(),
    prompt_extend: z.array(z.boolean()).max(2).optional(),
    watermark: z.array(z.boolean()).max(2).optional(),
    audio_setting: z.array(z.string().max(24)).max(8).optional(),
  }).strict().optional(),
  selection: generationCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine((value, context) => {
  if (value.media_roles?.length === 0 && bailianPartnerVideo(value.selection)?.roles.length !== 0) {
    context.addIssue({code:"custom", path:["media_roles"], message:"Expected media roles for this route"});
  }
  const hasWorkflow = value.selection.workflow_id !== undefined;
  if ((value.source === "workflow") !== hasWorkflow) {
    context.addIssue({
      code: "custom",
      message: "Image-to-Video source must match its workflow identity",
      path: ["selection", "workflow_id"],
    });
  }
});

export type ImageToVideoCapabilityEntry = z.output<
  typeof imageToVideoCapabilityEntrySchema
>;
