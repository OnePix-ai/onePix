import {
  digitalHumanInputSchema,
  type DigitalHumanInputV1,
} from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  taskIdSchema,
} from "@onepix/domain";
import { intendedArtifactSchema, normalizedProbeSchema } from "@onepix/media";
import { z } from "zod";

import { standardProviderSnapshotTraceSchema } from "../standard/contracts.js";

const intendedIds = Object.freeze({
  narration: `art_${"0".repeat(24)}na`,
  presenter: `art_${"0".repeat(24)}pr`,
  video: `art_${"0".repeat(24)}vi`,
});

const intendedPaths = Object.freeze({
  narration: "audio/narration.wav",
  presenter: "images/presenter.png",
  video: "video/final.mp4",
});

export const digitalHumanIntendedPublicationSchema = z.object({
  artifact: intendedArtifactSchema,
  path: relativeArtifactPathSchema,
}).strict();

export const digitalHumanIntendedArtifactsSchema = z.object({
  narration: digitalHumanIntendedPublicationSchema,
  presenter: digitalHumanIntendedPublicationSchema,
  video: digitalHumanIntendedPublicationSchema,
}).strict();

const publishedArtifactSchema = z.object({
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  size: z.number().int().min(0),
}).strict();

export const digitalHumanPublishedImageSchema = publishedArtifactSchema
  .superRefine((value, context) => {
    if (value.artifact.kind !== "image") {
      context.addIssue({ code: "custom", message: "Expected an image artifact" });
    }
  });

export const digitalHumanMeasuredPublishedAudioSchema = publishedArtifactSchema
  .extend({ probe: normalizedProbeSchema }).strict()
  .superRefine((value, context) => {
    if (value.artifact.kind !== "audio") {
      context.addIssue({ code: "custom", message: "Expected an audio artifact" });
    }
  });

export const digitalHumanMeasuredPublishedVideoSchema = publishedArtifactSchema
  .extend({ probe: normalizedProbeSchema }).strict()
  .superRefine((value, context) => {
    if (value.artifact.kind !== "video") {
      context.addIssue({ code: "custom", message: "Expected a video artifact" });
    }
  });

export const digitalHumanWarningSchema = z.object({
  code: z.literal("PERSISTENCE_WARNING"),
  message: z.literal("Digital Human metadata could not be saved"),
  retryable: z.literal(false),
}).strict();

const warningsSchema = z.array(digitalHumanWarningSchema).max(1);
export const digitalHumanResolvedScriptSchema = z.string().max(20_000).superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected resolved narration" });
  }
});
const progressSchema = z.object({
  completed_work: z.number().int().min(0).max(100),
  total_work: z.literal(100),
}).strict();
const checkpoints = new Set([0, 10, 25, 50, 70, 95, 100]);

function matchesIntended(
  publication: z.output<typeof publishedArtifactSchema>,
  intended: z.output<typeof digitalHumanIntendedPublicationSchema>,
): boolean {
  return publication.artifact.id === intended.artifact.id &&
    publication.artifact.kind === intended.artifact.kind &&
    publication.artifact.task_id === intended.artifact.task_id &&
    publication.path === intended.path;
}

function sameProbe(
  left: z.output<typeof normalizedProbeSchema>,
  right: z.output<typeof normalizedProbeSchema>,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function createDigitalHumanIntendedArtifacts(
  taskIdValue: string,
): DigitalHumanIntendedArtifacts {
  const taskId = taskIdSchema.parse(taskIdValue);
  return deepFreeze({
    narration: {
      artifact: {
        id: intendedIds.narration,
        kind: "audio",
        schema_version: 1,
        task_id: taskId,
      },
      path: intendedPaths.narration,
    },
    presenter: {
      artifact: {
        id: intendedIds.presenter,
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
      path: intendedPaths.presenter,
    },
    video: {
      artifact: {
        id: intendedIds.video,
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
      path: intendedPaths.video,
    },
  });
}

export const digitalHumanContextSchema = z.object({
  final_probe: normalizedProbeSchema.nullable(),
  input: digitalHumanInputSchema,
  intended: digitalHumanIntendedArtifactsSchema.nullable(),
  narration: digitalHumanMeasuredPublishedAudioSchema.nullable(),
  presenter: digitalHumanPublishedImageSchema.nullable(),
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  resolved_script: digitalHumanResolvedScriptSchema.nullable(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  video: digitalHumanMeasuredPublishedVideoSchema.nullable(),
  warnings: warningsSchema,
  workspace_path: relativeArtifactPathSchema,
}).strict().superRefine((value, context) => {
  const completed = value.progress.completed_work;
  if (!checkpoints.has(completed)) {
    context.addIssue({ code: "custom", message: "Invalid Digital Human checkpoint", path: ["progress"] });
  }
  if (value.workspace_path !== `workspaces/${value.task_id}`) {
    context.addIssue({ code: "custom", message: "Invalid task workspace path", path: ["workspace_path"] });
  }
  const inputReferences = [
    value.input.character,
    ...(value.input.mode === "product" ? [value.input.product] : []),
    value.input.speech.reference_audio,
  ].filter((reference) => reference !== null);
  for (const reference of inputReferences) {
    if (reference.task_id !== value.task_id) {
      context.addIssue({ code: "custom", message: "Input resource must belong to the task", path: ["input"] });
    }
  }

  const expectedIntended = createDigitalHumanIntendedArtifacts(value.task_id);
  if (completed === 0 ? value.intended !== null :
    JSON.stringify(value.intended) !== JSON.stringify(expectedIntended)) {
    context.addIssue({ code: "custom", message: "Invalid intended artifact state", path: ["intended"] });
  }
  const stateRequirements = [
    [25, "resolved_script", value.resolved_script],
    [50, "presenter", value.presenter],
    [70, "narration", value.narration],
    [95, "video", value.video],
    [100, "final_probe", value.final_probe],
  ] as const;
  for (const [minimum, field, fieldValue] of stateRequirements) {
    if ((completed >= minimum) !== (fieldValue !== null)) {
      context.addIssue({ code: "custom", message: "Invalid transition state", path: [field] });
    }
  }
  if (completed !== 100 && value.warnings.length !== 0) {
    context.addIssue({ code: "custom", message: "Warnings are finalization output", path: ["warnings"] });
  }
  if (value.intended !== null) {
    for (const field of ["presenter", "narration", "video"] as const) {
      const publication = value[field];
      if (publication !== null && !matchesIntended(publication, value.intended[field])) {
        context.addIssue({ code: "custom", message: "Publication does not match intended output", path: [field] });
      }
    }
  }
  if (
    value.final_probe !== null &&
    (value.video === null || !sameProbe(value.final_probe, value.video.probe))
  ) {
    context.addIssue({ code: "custom", message: "Final probe must match the video publication", path: ["final_probe"] });
  }
});

function validateOutputPublication(
  publication: z.output<typeof publishedArtifactSchema>,
  expectedId: string,
  expectedKind: "audio" | "image" | "video",
  expectedPath: string,
  taskId: string,
  context: z.RefinementCtx,
  path: PropertyKey[],
): void {
  if (
    publication.artifact.id !== expectedId ||
    publication.artifact.kind !== expectedKind ||
    publication.artifact.task_id !== taskId ||
    publication.path !== expectedPath
  ) {
    context.addIssue({ code: "custom", message: "Invalid Digital Human output publication", path });
  }
}

export const digitalHumanOutputSchema = z.object({
  final_video: digitalHumanMeasuredPublishedVideoSchema,
  mode: z.enum(["custom", "product"]),
  narration: digitalHumanMeasuredPublishedAudioSchema,
  pipeline: z.object({
    id: z.literal("digital-human"),
    version: z.literal("1.0.0"),
  }).strict(),
  presenter: digitalHumanPublishedImageSchema,
  resolved_script: digitalHumanResolvedScriptSchema,
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  warnings: warningsSchema,
}).strict().superRefine((value, context) => {
  validateOutputPublication(
    value.presenter,
    intendedIds.presenter,
    "image",
    intendedPaths.presenter,
    value.task_id,
    context,
    ["presenter"],
  );
  validateOutputPublication(
    value.narration,
    intendedIds.narration,
    "audio",
    intendedPaths.narration,
    value.task_id,
    context,
    ["narration"],
  );
  validateOutputPublication(
    value.final_video,
    intendedIds.video,
    "video",
    intendedPaths.video,
    value.task_id,
    context,
    ["final_video"],
  );
  if (value.final_video.probe.format.duration <= 0) {
    context.addIssue({ code: "custom", message: "Final video must have positive duration", path: ["final_video", "probe"] });
  }
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export type DigitalHumanContextV1 = z.output<typeof digitalHumanContextSchema>;
export type DigitalHumanInput = DigitalHumanInputV1;
export type DigitalHumanIntendedArtifact = z.output<
  typeof digitalHumanIntendedPublicationSchema
>;
export type DigitalHumanIntendedArtifacts = z.output<
  typeof digitalHumanIntendedArtifactsSchema
>;
export type DigitalHumanOutputV1 = z.output<typeof digitalHumanOutputSchema>;
export type DigitalHumanPublishedImage = z.output<
  typeof digitalHumanPublishedImageSchema
>;
export type DigitalHumanMeasuredPublishedAudio = z.output<
  typeof digitalHumanMeasuredPublishedAudioSchema
>;
export type DigitalHumanMeasuredPublishedVideo = z.output<
  typeof digitalHumanMeasuredPublishedVideoSchema
>;
export type DigitalHumanWarningV1 = z.output<typeof digitalHumanWarningSchema>;
