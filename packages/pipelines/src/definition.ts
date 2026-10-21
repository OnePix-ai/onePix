import type {
  JsonObject,
  JsonValue,
  PipelineDefinition,
  PipelineServices,
  PipelineStep,
} from "@onepix/application";
import {
  seriesProductionPipelineStages,shortDramaPipelineStages,actionTransferPipelineStages, assetAnalysisPipelineStages, assetPreparationPipelineStages,
  creationCompositionPipelineStages,
  audioTranscriptionPipelineStages,
  contractVersionSchema,
  digitalHumanPipelineStages,
  imageToVideoPipelineStages,
  pipelineReferenceSchema,
  pipelineStages,
  stepReferenceSchema,
} from "@onepix/domain";

export function validatePipelineDefinition<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
>(
  definition: PipelineDefinition<Input, Context, Output, Services>,
): PipelineDefinition<Input, Context, Output, Services> {
  pipelineReferenceSchema.parse({ id: definition.id, version: definition.version });
  const expectedStages = definition.id === "series-production"?seriesProductionPipelineStages:definition.id === "short-drama"?shortDramaPipelineStages:definition.id === "asset-preparation"?assetPreparationPipelineStages:definition.id === "asset.analysis"?assetAnalysisPipelineStages:definition.id === "creation.compose"
    ? creationCompositionPipelineStages
    : definition.id === "action-transfer"
    ? actionTransferPipelineStages
    : definition.id === "audio-transcription"
    ? audioTranscriptionPipelineStages
    : definition.id === "digital-human"
    ? digitalHumanPipelineStages
    : definition.id === "image-to-video"
      ? imageToVideoPipelineStages
      : pipelineStages;

  if (definition.steps.length !== expectedStages.length) {
    throw new Error(`Pipeline definition must contain exactly ${expectedStages.length} steps`);
  }

  const steps = definition.steps.map((step) => {
    validateStep(step);
    return Object.freeze({ ...step }) as PipelineStep<Context, Services>;
  });
  const actualIds = new Set(steps.map(({ id }) => id));
  if (
    actualIds.size !== expectedStages.length ||
    expectedStages.some((id) => !actualIds.has(id))
  ) {
    throw new Error("Pipeline definition must contain each pipeline stage exactly once");
  }

  return Object.freeze({
    ...definition,
    steps: Object.freeze(steps),
  }) as PipelineDefinition<Input, Context, Output, Services>;
}

function validateStep<Context extends JsonObject, Services extends PipelineServices>(
  step: PipelineStep<Context, Services>,
): void {
  stepReferenceSchema.parse({ id: step.id, version: step.version });
  contractVersionSchema.parse(step.version);

  if (typeof step.retryPolicy?.decide !== "function") {
    throw new Error(`Pipeline step ${step.id} must define a retry policy`);
  }
}
