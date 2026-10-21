import {creationStageSchema} from "./creation-policy.js";
import { z } from "zod";

import { artifactRefSchema, sha256Schema } from "./media-ref.js";
import { onePixErrorRecordSchema } from "./errors.js";
import {
  historyJsonObjectSchema,
  historyJsonValueSchema,
  historyTextSchema,
} from "./history.js";
import { contractVersionSchema, isoDateTimeSchema, taskIdSchema } from "./ids.js";

export const pipelineStages = [
  "setup_environment",
  "generate_content",
  "determine_title",
  "plan_visuals",
  "initialize_storyboard",
  "prepare_production",
  "produce_assets",
  "post_production",
  "finalize",
] as const;

export const seriesProductionPipelineStages=["setup_environment","resolve_series","prepare_scripts","prepare_shared_assets","materialize_episodes","seal_episode_inputs","produce_episodes","assess_series","finalize"] as const;

export const shortDramaPipelineStages=["setup_environment","resolve_screenplay","prepare_assets","synthesize_dialogue","plan_storyboards","prepare_production","produce_assets","post_production","finalize"] as const;

export const assetPreparationPipelineStages=["setup_environment","normalize_sources","prepare_assets","finalize"] as const;

export const assetAnalysisPipelineStages=["setup_environment","analyze_assets","finalize"] as const;

export const creationCompositionPipelineStages = ["setup_environment", "post_production", "finalize"] as const;

export const digitalHumanPipelineStages = [
  "setup_environment",
  "resolve_script",
  "compose_presenter",
  "synthesize_speech",
  "generate_talking_video",
  "finalize",
] as const;

export const imageToVideoPipelineStages = [
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
] as const;

export const actionTransferPipelineStages = [
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
] as const;

export const audioTranscriptionPipelineStages = [
  "setup_environment",
  "resolve_capability",
  "transcribe_audio",
  "finalize",
] as const;

export const pipelineStageSchema = z.enum([
  ...new Set([
    ...pipelineStages,
    ...digitalHumanPipelineStages,
    ...imageToVideoPipelineStages,
    ...actionTransferPipelineStages,
    ...audioTranscriptionPipelineStages,
    ...assetAnalysisPipelineStages,
    ...assetPreparationPipelineStages,
    ...shortDramaPipelineStages,
    ...seriesProductionPipelineStages,
  ]),
]);

const pipelineIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const referenceIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);

export const pipelineReferenceSchema = z
  .object({ id: pipelineIdSchema, version: contractVersionSchema })
  .strict();
export const stepReferenceSchema = z
  .object({ id: pipelineStageSchema, version: contractVersionSchema })
  .strict();
export const toolReferenceSchema = z
  .object({ id: referenceIdSchema, version: contractVersionSchema })
  .strict();
export const skillReferenceSchema = z
  .object({ id: referenceIdSchema, version: contractVersionSchema })
  .strict();

export const pipelineRequestSchema = z
  .object({
    input: z.record(z.string(), z.json()),
    pipeline_id: pipelineIdSchema,
    pipeline_version: contractVersionSchema,
    schema_version: z.literal(1),
  })
  .strict();

export const pipelineReviewSchema = z.object({
  schema_version: z.literal(1),
  phase_id: z.string().min(1).max(128),
  stage: creationStageSchema,
  work: z.object({ id: z.string().min(1).max(128), revision: z.number().int().safe().min(0) }).strict(),
  request_digest: sha256Schema,
  checkpoint_digest: sha256Schema,
  artifacts: z.array(artifactRefSchema).max(256),
}).strict();
export type PipelineReviewV1 = z.infer<typeof pipelineReviewSchema>;

const pipelineEventBase = {
  schema_version: z.literal(1),
  sequence: z.number().int().min(0),
  timestamp: isoDateTimeSchema,
};

export const pipelineEventSchema = z.discriminatedUnion("type", [
  z.object({ ...pipelineEventBase, type: z.literal("pipeline.awaiting_review"), review: pipelineReviewSchema }).strict(),
  z
    .object({
      ...pipelineEventBase,
      pipeline_id: pipelineIdSchema,
      pipeline_version: contractVersionSchema,
      type: z.literal("pipeline.started"),
    })
    .strict(),
  z
    .object({
      ...pipelineEventBase,
      pipeline_id: pipelineIdSchema,
      pipeline_version: contractVersionSchema,
      type: z.literal("pipeline.resumed"),
    })
    .strict(),
  z.object({ ...pipelineEventBase, stage: pipelineStageSchema, type: z.literal("stage.started") }).strict(),
  z.object({ ...pipelineEventBase, stage: pipelineStageSchema, type: z.literal("stage.completed") }).strict(),
  z
    .object({
      ...pipelineEventBase,
      detail: historyTextSchema.pipe(z.string().max(1_024)).optional(),
      progress: z.number().min(0).max(1),
      stage: pipelineStageSchema,
      type: z.literal("stage.progress"),
    })
    .strict(),
  z
    .object({
      ...pipelineEventBase,
      output: historyJsonValueSchema,
      type: z.literal("pipeline.completed"),
    })
    .strict(),
  z
    .object({ ...pipelineEventBase, error: onePixErrorRecordSchema, type: z.literal("pipeline.failed") })
    .strict(),
  z
    .object({ ...pipelineEventBase, error: onePixErrorRecordSchema, type: z.literal("pipeline.cancelled") })
    .strict(),
]);

export const traceEventSchema = z
  .object({
    attributes: historyJsonObjectSchema,
    name: historyTextSchema.pipe(z.string().min(1).max(256)),
    schema_version: z.literal(1),
    sequence: z.number().int().min(0),
    timestamp: isoDateTimeSchema,
  })
  .strict();

export const taskEventPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ event: pipelineEventSchema, kind: z.literal("pipeline") }).strict(),
  z.object({ event: traceEventSchema, kind: z.literal("trace") }).strict(),
]);

const taskEventRecordFields = {
  journal_sequence: z.number().int().min(0),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
};

export const taskEventRecordSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...taskEventRecordFields,
      event: pipelineEventSchema,
      kind: z.literal("pipeline"),
    })
    .strict(),
  z
    .object({
      ...taskEventRecordFields,
      event: traceEventSchema,
      kind: z.literal("trace"),
    })
    .strict(),
]);

export type PipelineStage = z.infer<typeof pipelineStageSchema>;
export type PipelineRequestV1 = z.infer<typeof pipelineRequestSchema>;
export type PipelineEventV1 = z.infer<typeof pipelineEventSchema>;
export type TraceEventV1 = z.infer<typeof traceEventSchema>;
export type TaskEventPayloadV1 = z.infer<typeof taskEventPayloadSchema>;
export type TaskEventRecordV1 = z.infer<typeof taskEventRecordSchema>;
