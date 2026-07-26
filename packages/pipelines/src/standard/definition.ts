import {
  standardInputSchema,
  type JsonObject,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStep,
} from "@onepix/application";

import { defaultRetryPolicy } from "../retry.js";
import {
  standardContextSchema,
  standardOutputSchema,
  type StandardContextV1,
  type StandardInput,
  type StandardOutputV1,
} from "./contracts.js";
import type { StandardServices } from "./services.js";
import {
  determineTitle,
  finalize,
  generateContent,
  initializeStoryboard,
  planVisuals,
  postProduction,
  produceAssets,
  setupEnvironment,
} from "./steps/index.js";

type RunnerStandardDefinition = PipelineDefinition<
  StandardInput,
  StandardJsonContext,
  StandardJsonOutput,
  StandardServices
>;

type StandardJsonContext = StandardContextV1 & JsonObject;
type StandardJsonOutput = StandardOutputV1 & JsonObject;

export type StandardDefinition = RunnerStandardDefinition & {
  buildResult(context: StandardContextV1): Promise<StandardOutputV1>;
  createContext(
    input: StandardInput,
    runtime: PipelineRuntime,
  ): Promise<StandardContextV1>;
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function createStandardContext(
  inputValue: StandardInput,
  taskId: StandardContextV1["task_id"],
): StandardJsonContext {
  const input = standardInputSchema.parse(inputValue);
  return deepFreeze(standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    narrations: [],
    progress: { completed_work: 0, total_work: 1 },
    schema_version: 1,
    storyboard: null,
    task_id: taskId,
    template: null,
    template_category: null,
    title: null,
    visual_prompts: [],
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  })) as StandardJsonContext;
}

function buildOutput(contextValue: StandardContextV1): StandardOutputV1 {
  const parsed = standardContextSchema.safeParse(contextValue);
  if (!parsed.success) {
    return standardOutputSchema.parse(contextValue);
  }
  const context = parsed.data;
  const storyboard = context.storyboard;
  const finalItems = context.inventory.filter((item) =>
    item.operation === "final"
  );
  if (
    context.final_video === null ||
    context.final_probe === null ||
    storyboard === null ||
    storyboard.completed_at === null ||
    storyboard.content_metadata === null ||
    storyboard.final_video_path === null ||
    finalItems.length !== 1 ||
    finalItems[0]!.artifact.id !== context.final_video.id ||
    finalItems[0]!.path !== storyboard.final_video_path ||
    storyboard.total_duration !== context.final_probe.format.duration
  ) {
    return standardOutputSchema.parse(contextValue);
  }
  return standardOutputSchema.parse({
    duration_seconds: context.final_probe.format.duration,
    final_video: context.final_video,
    frame_count: storyboard.frames.length,
    inventory: context.inventory,
    media_summary: context.final_probe,
    pipeline: { id: "standard", version: "1.0.0" },
    schema_version: 1,
    size_bytes: finalItems[0]!.size_bytes,
    storyboard,
    task_id: context.task_id,
    warnings: context.warnings,
  });
}

function step(
  value: PipelineStep<StandardJsonContext, StandardServices>,
): PipelineStep<StandardJsonContext, StandardServices> {
  return Object.freeze(value);
}

function jsonContext(value: StandardContextV1): StandardJsonContext {
  return standardContextSchema.parse(value) as StandardJsonContext;
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await setupEnvironment(context.input, services, signal, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "setup_environment",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateContentStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await generateContent(context, services, signal)),
  id: "generate_content",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const determineTitleStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await determineTitle(context, services, signal)),
  id: "determine_title",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const planVisualsStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await planVisuals(context, services, signal)),
  id: "plan_visuals",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const initializeStoryboardStep = step({
  execute: async (context, services, _signal, runtime) =>
    jsonContext(await initializeStoryboard(context, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "initialize_storyboard",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const produceAssetsStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await produceAssets(context, services, signal, runtime)),
  id: "produce_assets",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const postProductionStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await postProduction(context, services, signal, runtime)),
  id: "post_production",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalize(context, services, signal, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

export function createStandardDefinition(): StandardDefinition {
  const definition = {
    buildResult: async (
      context: StandardContextV1,
    ): Promise<StandardJsonOutput> =>
      standardOutputSchema.parse(buildOutput(context)) as StandardJsonOutput,
    contextSchema: standardContextSchema,
    createContext: async (
      input: StandardInput,
      runtime: PipelineRuntime,
    ): Promise<StandardJsonContext> =>
      createStandardContext(standardInputSchema.parse(input), runtime.taskId),
    id: "standard",
    inputSchema: standardInputSchema,
    outputSchema: standardOutputSchema,
    steps: Object.freeze([
      setupEnvironmentStep,
      generateContentStep,
      determineTitleStep,
      planVisualsStep,
      initializeStoryboardStep,
      produceAssetsStep,
      postProductionStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  };
  return Object.freeze(definition) as unknown as StandardDefinition;
}
