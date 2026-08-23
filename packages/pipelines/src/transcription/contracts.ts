import {
  audioTranscriptionInputSchema,
  capabilitySelectionSchema,
} from "@onepix/application";
import {
  pipelineReferenceSchema,
  resourceRefSchema,
  taskIdSchema,
} from "@onepix/domain";
import { z } from "zod";

import { standardProviderSnapshotTraceSchema } from "../standard/contracts.js";

const progressSchema = z.object({
  completed_work: z.union([
    z.literal(0),
    z.literal(10),
    z.literal(20),
    z.literal(90),
    z.literal(100),
  ]),
  total_work: z.literal(100),
}).strict();

export const audioTranscriptionResolvedCapabilitySchema = z.object({
  selection: capabilitySelectionSchema,
}).strict();

export const audioTranscriptionResultSchema = z.object({
  transcript: z.string().min(1).max(100_000),
}).strict();

export const audioTranscriptionContextSchema = z.object({
  input: audioTranscriptionInputSchema,
  progress: progressSchema,
  provider_snapshot: standardProviderSnapshotTraceSchema.nullable(),
  resolved_capability: audioTranscriptionResolvedCapabilitySchema.nullable(),
  result: audioTranscriptionResultSchema.nullable(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  workspace_path: z.string().min(1).max(256),
}).strict().superRefine((value, context) => {
  if (
    value.input.audio.task_id !== value.task_id ||
    value.workspace_path !== `workspaces/${value.task_id}`
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription task ownership is invalid",
      path: ["input", "audio", "task_id"],
    });
  }
  const progress = value.progress.completed_work;
  if ((progress >= 20) !== (value.resolved_capability !== null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription capability state is invalid",
      path: ["resolved_capability"],
    });
  }
  if ((progress >= 90) !== (value.result !== null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription result state is invalid",
      path: ["result"],
    });
  }
});

export const audioTranscriptionOutputSchema = z.object({
  audio: resourceRefSchema,
  pipeline: pipelineReferenceSchema,
  schema_version: z.literal(1),
  selection: capabilitySelectionSchema,
  task_id: taskIdSchema,
  transcript: z.string().min(1).max(100_000),
}).strict().superRefine((value, context) => {
  if (value.audio.task_id !== value.task_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription output task ownership is invalid",
      path: ["audio", "task_id"],
    });
  }
});

export type AudioTranscriptionContextV1 = z.output<
  typeof audioTranscriptionContextSchema
>;
export type AudioTranscriptionOutputV1 = z.output<
  typeof audioTranscriptionOutputSchema
>;
export type AudioTranscriptionResolvedCapability = z.output<
  typeof audioTranscriptionResolvedCapabilitySchema
>;
