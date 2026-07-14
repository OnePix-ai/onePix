import type {
  Clock,
  JsonObject,
  JsonValue,
  PipelineDefinition,
  PipelineEventSink,
  PipelineRuntime,
  PipelineServices,
  TraceSink,
} from "@onepix/application";
import { z } from "zod";
import {
  pipelineEventSchema,
  pipelineRequestSchema,
  pipelineStages,
  taskIdSchema,
  type PipelineEventV1,
  type PipelineRequestV1,
  type PipelineStage,
  type TaskId,
} from "@onepix/domain";

import { validatePipelineDefinition } from "./definition.js";

export interface PipelineRunnerDependencies {
  readonly clock: Clock;
  readonly pipelineEventSink: PipelineEventSink;
  readonly traceSink: TraceSink;
}

export interface PipelineRunRequest<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly definition: PipelineDefinition<Input, Context, Output, Services>;
  readonly input: unknown;
  readonly services: Services;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export interface PipelineRunResult<Output extends JsonValue> {
  readonly completed_stages: readonly PipelineStage[];
  readonly output: Output;
  readonly schema_version: 1;
  readonly status: "completed";
  readonly task_id: TaskId;
}

export const pipelineRunResultSchema = z
  .object({
    completed_stages: z.tuple([
      z.literal(pipelineStages[0]),
      z.literal(pipelineStages[1]),
      z.literal(pipelineStages[2]),
      z.literal(pipelineStages[3]),
      z.literal(pipelineStages[4]),
      z.literal(pipelineStages[5]),
      z.literal(pipelineStages[6]),
      z.literal(pipelineStages[7]),
    ]),
    output: z.json(),
    schema_version: z.literal(1),
    status: z.literal("completed"),
    task_id: taskIdSchema,
  })
  .strict();

type UnsequencedPipelineEvent = PipelineEventV1 extends infer Event
  ? Event extends unknown
    ? Omit<Event, "schema_version" | "sequence" | "timestamp">
    : never
  : never;

export class PipelineRunner {
  readonly #clock: Clock;
  readonly #pipelineEventSink: PipelineEventSink;
  readonly #traceSink: TraceSink;

  constructor({ clock, pipelineEventSink, traceSink }: PipelineRunnerDependencies) {
    this.#clock = clock;
    this.#pipelineEventSink = pipelineEventSink;
    this.#traceSink = traceSink;
  }

  async run<
    Input,
    Context extends JsonObject,
    Output extends JsonValue,
    Services extends PipelineServices,
  >({
    definition,
    input,
    services,
    signal,
    taskId,
  }: PipelineRunRequest<Input, Context, Output, Services>): Promise<PipelineRunResult<Output>> {
    const validatedDefinition = validatePipelineDefinition(definition);
    const parsedTaskId = taskIdSchema.parse(taskId);
    const request: PipelineRequestV1 = pipelineRequestSchema.parse({
      input,
      pipeline_id: validatedDefinition.id,
      pipeline_version: validatedDefinition.version,
      schema_version: 1,
    });
    const parsedInput = validatedDefinition.inputSchema.parse(request.input);
    let activeStage: PipelineStage | undefined;
    let sequence = 0;

    const emit = async (event: UnsequencedPipelineEvent) => {
      const parsedEvent = pipelineEventSchema.parse({
        ...event,
        schema_version: 1,
        sequence,
        timestamp: this.#clock.now().toISOString(),
      });
      sequence += 1;
      await this.#pipelineEventSink.emit(parsedEvent);
    };

    const runtime: PipelineRuntime = {
      emitProgress: async (progress, detail) => {
        if (activeStage === undefined) {
          throw new Error("Pipeline progress requires an active stage");
        }

        await emit({
          ...(detail === undefined ? {} : { detail }),
          progress,
          stage: activeStage,
          type: "stage.progress",
        });
      },
      taskId: parsedTaskId,
    };

    let context = validatedDefinition.contextSchema.parse(
      await validatedDefinition.createContext(parsedInput, runtime),
    );
    const completedStages: PipelineStage[] = [];

    await emit({
      pipeline_id: validatedDefinition.id,
      pipeline_version: validatedDefinition.version,
      type: "pipeline.started",
    });

    for (const step of validatedDefinition.steps) {
      activeStage = step.id;
      await emit({ stage: step.id, type: "stage.started" });
      context = validatedDefinition.contextSchema.parse(
        await step.execute(context, services, signal),
      );
      completedStages.push(step.id);
      await emit({ stage: step.id, type: "stage.completed" });
    }

    const output = validatedDefinition.outputSchema.parse(
      await validatedDefinition.buildResult(context),
    );
    const result: PipelineRunResult<Output> = {
      completed_stages: completedStages,
      output,
      schema_version: 1,
      status: "completed",
      task_id: parsedTaskId,
    };
    pipelineRunResultSchema.parse(result);
    await emit({ output: result.output, type: "pipeline.completed" });

    void this.#traceSink;
    return result;
  }
}
