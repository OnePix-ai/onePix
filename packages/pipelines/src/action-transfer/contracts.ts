import {
  actionTransferInputSchema,
  type ActionTransferInputV1,
} from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  resourceRefSchema,
  taskIdSchema,
} from "@onepix/domain";
import { intendedArtifactSchema, normalizedProbeSchema } from "@onepix/media";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { standardProviderSnapshotTraceSchema } from "../standard/contracts.js";

const intendedVideoId = `art_${"0".repeat(24)}vi`;
const intendedVideoPath = "video/final.mp4";
const checkpoints = new Set([0, 10, 20, 85, 95, 100]);

function sourceMatchesSelection(value: {
  readonly selection: z.output<typeof legacyCapabilitySelectionSchema>;
  readonly source: "direct" | "workflow";
}): boolean {
  return (value.selection.workflow_id !== undefined) === (value.source === "workflow");
}

export const actionTransferResolvedCapabilitySchema = z.object({
  provider_duration_seconds: z.number().int().safe().positive(),
  selection: legacyCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine((value, context) => {
  if (!sourceMatchesSelection(value)) {
    context.addIssue({
      code: "custom",
      message: "Capability source must match workflow identity",
      path: ["source"],
    });
  }
});

export const actionTransferIntendedVideoSchema = z.object({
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

export const actionTransferMeasuredPublishedVideoSchema = z.object({
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  probe: normalizedProbeSchema,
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

export const actionTransferMediaInspectionSchema = z.object({
  reference_window_seconds: z.number().int().safe().min(1).max(30),
}).strict();

export const actionTransferWarningSchema = z.object({
  code: z.literal("PERSISTENCE_WARNING"),
  message: z.literal("Action Transfer metadata could not be saved"),
  retryable: z.literal(false),
}).strict();

const warningsSchema = z.array(actionTransferWarningSchema).max(1);
const progressSchema = z.object({
  completed_work: z.number().int().min(0).max(100),
  total_work: z.literal(100),
}).strict();
const normalizedPromptSchema = actionTransferInputSchema.shape.prompt.superRefine(
  (value, context) => {
    if (value.trim() !== value) {
      context.addIssue({ code: "custom", message: "Prompt must be normalized" });
    }
  },
);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function sameSelection(
  left: z.output<typeof legacyCapabilitySelectionSchema>,
  right: z.output<typeof legacyCapabilitySelectionSchema>,
): boolean {
  return left.model_id === right.model_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function matchesIntended(
  publication: z.output<typeof actionTransferMeasuredPublishedVideoSchema>,
  intended: z.output<typeof actionTransferIntendedVideoSchema>,
): boolean {
  return publication.artifact.id === intended.artifact.id &&
    publication.artifact.kind === intended.artifact.kind &&
    publication.artifact.task_id === intended.artifact.task_id &&
    publication.path === intended.path;
}

export function createActionTransferIntendedVideo(
  taskIdValue: string,
): ActionTransferIntendedVideo {
  const taskId = taskIdSchema.parse(taskIdValue);
  return deepFreeze(actionTransferIntendedVideoSchema.parse({
    artifact: {
      id: intendedVideoId,
      kind: "video",
      schema_version: 1,
      task_id: taskId,
    },
    path: intendedVideoPath,
  }));
}

export const actionTransferContextSchema = z.object({
  candidate: artifactRefSchema.nullable(),
  final_video: actionTransferMeasuredPublishedVideoSchema.nullable(),
  input: actionTransferInputSchema,
  intended: actionTransferIntendedVideoSchema.nullable(),
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  reference_window_seconds: z.number().int().safe().min(1).max(30).nullable(),
  resolved_capability: actionTransferResolvedCapabilitySchema.nullable(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  warnings: warningsSchema,
  workspace_path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  const completed = value.progress.completed_work;
  if (!checkpoints.has(completed)) {
    context.addIssue({
      code: "custom",
      message: "Invalid Action Transfer checkpoint",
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
  for (const field of ["character_image", "reference_video"] as const) {
    if (value.input[field].task_id !== value.task_id) {
      context.addIssue({
        code: "custom",
        message: "Input resource must belong to the task",
        path: ["input", field],
      });
    }
  }

  const expectedIntended = createActionTransferIntendedVideo(value.task_id);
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
  if ((completed >= 10) !== (value.reference_window_seconds !== null)) {
    context.addIssue({
      code: "custom",
      message: "Invalid reference window state",
      path: ["reference_window_seconds"],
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

export const actionTransferOutputSchema = z.object({
  character_image: resourceRefSchema,
  final_video: actionTransferMeasuredPublishedVideoSchema,
  pipeline: z.object({
    id: z.literal("action-transfer"),
    version: z.literal("1.0.0"),
  }).strict(),
  prompt: normalizedPromptSchema,
  provider_duration_seconds: z.number().int().safe().positive(),
  reference_video: resourceRefSchema,
  reference_window_seconds: z.number().int().safe().min(1).max(30),
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
  task_id: taskIdSchema,
  warnings: warningsSchema,
}).strict().superRefine((value, context) => {
  for (const field of ["character_image", "reference_video"] as const) {
    if (value[field].task_id !== value.task_id) {
      context.addIssue({
        code: "custom",
        message: "Output resource must belong to the task",
        path: [field],
      });
    }
  }
  if (value.character_image.id === value.reference_video.id) {
    context.addIssue({
      code: "custom",
      message: "Output resources must be distinct",
      path: ["reference_video", "id"],
    });
  }
  if (!sourceMatchesSelection(value)) {
    context.addIssue({
      code: "custom",
      message: "Capability source must match workflow identity",
      path: ["source"],
    });
  }
  if (
    value.final_video.artifact.id !== intendedVideoId ||
    value.final_video.artifact.task_id !== value.task_id ||
    value.final_video.path !== intendedVideoPath
  ) {
    context.addIssue({
      code: "custom",
      message: "Invalid final Action Transfer publication",
      path: ["final_video"],
    });
  }
});

export type ActionTransferContextV1 = z.output<typeof actionTransferContextSchema>;
export type ActionTransferInput = ActionTransferInputV1;
export type ActionTransferIntendedVideo = z.output<
  typeof actionTransferIntendedVideoSchema
>;
export type ActionTransferMeasuredPublishedVideo = z.output<
  typeof actionTransferMeasuredPublishedVideoSchema
>;
export type ActionTransferMediaInspection = z.output<
  typeof actionTransferMediaInspectionSchema
>;
export type ActionTransferOutputV1 = z.output<typeof actionTransferOutputSchema>;
export type ActionTransferResolvedCapability = z.output<
  typeof actionTransferResolvedCapabilitySchema
>;
export type ActionTransferWarningV1 = z.output<typeof actionTransferWarningSchema>;
