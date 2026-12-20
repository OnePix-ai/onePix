import {
  capabilitySelectionSchema,
  isHappyWanSelection,
  motionMediaKind,
  imageToVideoInputSchema,
  type ImageToVideoInputV2,
} from "@onepix/application";
import {
  videoGenerationSourceMediaSchema,
  supportsOrderedVideoSources,
  videoSourceRolesForSelection,
  artifactRefSchema,
  relativeArtifactPathSchema,
  resourceRefSchema,
  taskIdSchema,
} from "@onepix/domain";
import { intendedArtifactSchema, providerOutputProbeSchema } from "@onepix/media";
import { z } from "zod";

import { standardProviderSnapshotTraceSchema } from "../standard/contracts.js";

const intendedVideoId = `art_${"0".repeat(24)}vi`;
const intendedVideoPath = "video/final.mp4";
const intendedMovPath = "video/final.mov";
const checkpoints = new Set([0, 10, 20, 85, 95, 100]);

export const imageToVideoResolvedCapabilitySchema = z.object({
  selection: capabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine((value, context) => {
  const hasWorkflow = value.selection.workflow_id !== undefined;
  if (hasWorkflow !== (value.source === "workflow")) {
    context.addIssue({
      code: "custom",
      message: "Capability source must match workflow identity",
      path: ["source"],
    });
  }
});

export const imageToVideoIntendedVideoSchema = z.object({
  artifact: intendedArtifactSchema,
  path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.kind !== "video") {
    context.addIssue({
      code: "custom",
      message: "Expected an intended video artifact",
      path: ["artifact", "kind"],
    });
  }
});

export const imageToVideoMeasuredPublishedVideoSchema = z.object({
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  probe: providerOutputProbeSchema,
  size: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (value.artifact.kind !== "video") {
    context.addIssue({
      code: "custom",
      message: "Expected a published video artifact",
      path: ["artifact", "kind"],
    });
  }
  if (
    value.probe.format.duration <= 0 ||
    !value.probe.streams.some((stream) => stream.codec_type === "video")
  ) {
    context.addIssue({
      code: "custom",
      message: "Expected positive video probe evidence",
      path: ["probe"],
    });
  }
});

export const imageToVideoWarningSchema = z.object({
  code: z.literal("PERSISTENCE_WARNING"),
  message: z.literal("Image-to-Video metadata could not be saved"),
  retryable: z.literal(false),
}).strict();

const warningsSchema = z.array(imageToVideoWarningSchema).max(1);
const progressSchema = z.object({
  completed_work: z.number().int().min(0).max(100),
  total_work: z.literal(100),
}).strict();
const outputPromptSchema = imageToVideoInputSchema.shape.prompt
  .superRefine((value, context) => {
    if (value.trim() !== value) {
      context.addIssue({ code: "custom", message: "Prompt must be normalized" });
    }
  });

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function sameSelection(
  left: z.output<typeof capabilitySelectionSchema>,
  right: z.output<typeof capabilitySelectionSchema>,
): boolean {
  return left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function matchesIntended(
  publication: z.output<typeof imageToVideoMeasuredPublishedVideoSchema>,
  intended: z.output<typeof imageToVideoIntendedVideoSchema>,
): boolean {
  return publication.artifact.id === intended.artifact.id &&
    publication.artifact.kind === intended.artifact.kind &&
    publication.artifact.task_id === intended.artifact.task_id &&
    publication.path === intended.path;
}

export function createImageToVideoIntendedVideo(
  taskIdValue: string,
  format: "mp4" | "mov" = "mp4",
): ImageToVideoIntendedVideo {
  const taskId = taskIdSchema.parse(taskIdValue);
  return deepFreeze(imageToVideoIntendedVideoSchema.parse({
    artifact: {
      id: intendedVideoId,
      kind: "video",
      schema_version: 1,
      task_id: taskId,
    },
    path: format === "mov" ? intendedMovPath : intendedVideoPath,
  }));
}

export function motionOutputFormat(input: ImageToVideoInputV2): "mp4" | "mov" {
  return isHappyWanSelection(input.selection) && input.parameters.output_format === "mov" ? "mov" : "mp4";
}

const lastFrameSchema = artifactRefSchema.refine(value => value.kind === "image", "Expected a last-frame image");

export function motionResultFacts(input: ImageToVideoInputV2) {
  if (input.media !== undefined) {
    const imageInputs = input.media.filter(item => motionMediaKind(item.kind) === "image");
    const first = imageInputs[0];
    return { first_image: first && "resource" in first ? first.resource : null,
      selected_image_count: imageInputs.length, ignored_image_count: 0,
      media_roles: input.media.map(item => item.kind) };
  }
  return { first_image: input.images[0]!, selected_image_count: input.images.length, ignored_image_count: input.images.length - 1 };
}

export const imageToVideoContextSchema = z.object({
  candidate: artifactRefSchema.nullable(),
  last_frame: lastFrameSchema.optional(),
  final_video: imageToVideoMeasuredPublishedVideoSchema.nullable(),
  input: imageToVideoInputSchema,
  intended: imageToVideoIntendedVideoSchema.nullable(),
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  resolved_capability: imageToVideoResolvedCapabilitySchema.nullable(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  warnings: warningsSchema,
  workspace_path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  const completed = value.progress.completed_work;
  if (!checkpoints.has(completed)) {
    context.addIssue({
      code: "custom",
      message: "Invalid Image-to-Video checkpoint",
      path: ["progress"],
    });
  }
  if (value.workspace_path !== `workspaces/${value.task_id}`) {
    context.addIssue({
      code: "custom",
      message: "Invalid task workspace path",
      path: ["workspace_path"],
    });
  }
  for (const [index, image] of value.input.images.entries()) {
    if (image.task_id !== value.task_id) {
      context.addIssue({
        code: "custom",
        message: "Input image must belong to the task",
        path: ["input", "images", index],
      });
    }
  }

  for (const [index, item] of (value.input.media ?? []).entries()) {
    if ("resource" in item && item.resource.task_id !== value.task_id) context.addIssue({
      code: "custom", message: "Input must belong to the task", path: ["input", "media", index],
    });
  }
  if ((value.last_frame !== undefined) !== (completed >= 85 && isHappyWanSelection(value.input.selection) && value.input.parameters.return_last_frame === true) ||
      value.last_frame && value.last_frame.task_id !== value.task_id) {
    context.addIssue({code:"custom", message:"Last frame does not match its generation request", path:["last_frame"]});
  }
  const expectedIntended = createImageToVideoIntendedVideo(value.task_id, motionOutputFormat(value.input));
  const validIntended = completed === 0
    ? value.intended === null
    : value.intended !== null &&
      JSON.stringify(value.intended) === JSON.stringify(expectedIntended);
  if (!validIntended) {
    context.addIssue({
      code: "custom",
      message: "Invalid intended video state",
      path: ["intended"],
    });
  }

  const requirements = [
    [20, "resolved_capability", value.resolved_capability],
    [85, "candidate", value.candidate],
    [95, "final_video", value.final_video],
  ] as const;
  for (const [minimum, field, fieldValue] of requirements) {
    if ((completed >= minimum) !== (fieldValue !== null)) {
      context.addIssue({
        code: "custom",
        message: "Invalid transition state",
        path: [field],
      });
    }
  }

  if (
    value.resolved_capability !== null &&
    !sameSelection(value.resolved_capability.selection, value.input.selection)
  ) {
    context.addIssue({
      code: "custom",
      message: "Resolved capability must match input selection",
      path: ["resolved_capability", "selection"],
    });
  }
  if (
    value.candidate !== null &&
    (
      value.candidate.kind !== "video" ||
      value.candidate.task_id !== value.task_id ||
      value.candidate.id === intendedVideoId
    )
  ) {
    context.addIssue({
      code: "custom",
      message: "Invalid generated video candidate",
      path: ["candidate"],
    });
  }
  if (
    value.final_video !== null &&
    (
      value.intended === null ||
      value.candidate === null ||
      !matchesIntended(value.final_video, value.intended) ||
      value.final_video.artifact.digest !== value.candidate.digest
    )
  ) {
    context.addIssue({
      code: "custom",
      message: "Final publication must match intended video",
      path: ["final_video"],
    });
  }
  if (completed !== 100 && value.warnings.length !== 0) {
    context.addIssue({
      code: "custom",
      message: "Warnings are finalization output",
      path: ["warnings"],
    });
  }
});

export const imageToVideoOutputSchema = z.object({
  final_video: imageToVideoMeasuredPublishedVideoSchema,
  first_image: resourceRefSchema.nullable(),
  media_roles: z.array(videoGenerationSourceMediaSchema.options[1].shape.kind).max(70).optional(),
  last_frame: lastFrameSchema.optional(),
  ignored_image_count: z.number().int().min(0).max(15),
  pipeline: z.object({
    id: z.literal("image-to-video"),
    version: z.literal("1.0.0"),
  }).strict(),
  prompt: outputPromptSchema,
  schema_version: z.literal(1),
  selected_image_count: z.number().int().min(0).max(50),
  selection: capabilitySelectionSchema,
  task_id: taskIdSchema,
  warnings: warningsSchema,
}).strict().superRefine((value, context) => {
  if ((value.media_roles === undefined || value.media_roles.length === 0) && !value.prompt.trim()) {
    context.addIssue({ code: "custom", message: "A prompt or source media is required", path: ["prompt"] });
  }
  if (value.first_image && value.first_image.task_id !== value.task_id || value.last_frame && value.last_frame.task_id !== value.task_id) {
    context.addIssue({
      code: "custom",
      message: "First image must belong to the task",
      path: ["first_image"],
    });
  }
  if (value.media_roles === undefined ? (!value.first_image || value.selected_image_count > 16 || value.ignored_image_count !== value.selected_image_count - 1) :
      ((!supportsOrderedVideoSources(value.selection) || value.media_roles.some(role => !videoSourceRolesForSelection(value.selection).includes(role))) || value.ignored_image_count !== 0 || value.selected_image_count !== value.media_roles.filter(role => motionMediaKind(role) === "image").length)) {
    context.addIssue({
      code: "custom",
      message: "Ignored image count must match selected image count",
      path: ["ignored_image_count"],
    });
  }
  if (
    value.final_video.artifact.id !== intendedVideoId ||
    value.final_video.artifact.task_id !== value.task_id ||
    (value.final_video.path !== intendedVideoPath && !(isHappyWanSelection(value.selection) && value.final_video.path === intendedMovPath))
  ) {
    context.addIssue({
      code: "custom",
      message: "Invalid final Image-to-Video publication",
      path: ["final_video"],
    });
  }
});

export type ImageToVideoContextV1 = z.output<typeof imageToVideoContextSchema>;
export type ImageToVideoInput = ImageToVideoInputV2;
export type ImageToVideoIntendedVideo = z.output<
  typeof imageToVideoIntendedVideoSchema
>;
export type ImageToVideoMeasuredPublishedVideo = z.output<
  typeof imageToVideoMeasuredPublishedVideoSchema
>;
export type ImageToVideoOutputV1 = z.output<typeof imageToVideoOutputSchema>;
export type ImageToVideoResolvedCapability = z.output<
  typeof imageToVideoResolvedCapabilitySchema
>;
export type ImageToVideoWarningV1 = z.output<typeof imageToVideoWarningSchema>;
