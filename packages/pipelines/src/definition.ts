import type {
  JsonObject,
  JsonValue,
  PipelineDefinition,
  PipelineServices,
  PipelineStep,
} from "@onepix/application";
import {
  contractVersionSchema,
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

  if (definition.steps.length !== pipelineStages.length) {
    throw new Error(`Pipeline definition must contain exactly ${pipelineStages.length} steps`);
  }

  const steps = definition.steps.map((step, index) => {
    const expectedId = pipelineStages[index];
    if (step.id !== expectedId) {
      throw new Error(`Pipeline definition step ${index} must be ${expectedId}`);
    }

    validateStep(step);
    return Object.freeze({ ...step }) as PipelineStep<Context, Services>;
  });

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
