import {resolvePipelineProduction,productionSourceServices} from "../production-plan.js";
import { preparePipelineProduction, reconcilePipelineProduction } from "../production-phase.js";
import {
  standardInputSchema,
  standardSafeJsonRecordSchema,
  type JsonObject,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStep,
} from "@onepix/application";

import { defaultRetryPolicy } from "../retry.js";
import {
  standardContextSchema,
  standardOutputSchema,
  standardProviderSnapshotTraceSchema,
  type StandardContextV1,
  type StandardInput,
  type StandardOutputV1,
  type StandardProviderSnapshotTrace,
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
import { parseStandardFinalizedContext } from "./steps/state.js";

export type RunnerStandardDefinition = PipelineDefinition<
  StandardInput,
  StandardJsonContext,
  StandardJsonOutput,
  StandardServices
>;

type StandardJsonContext = StandardContextV1 & JsonObject;
type StandardJsonOutput = StandardOutputV1 & JsonObject;

const standardResultFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard finalized state is invalid",
  retryable: false,
});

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
  providerSnapshot: StandardProviderSnapshotTrace | null,
): StandardJsonContext {
  const input = standardInputSchema.parse(inputValue);
  return jsonContext(deepFreeze(standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    narrations: [],
    progress: { completed_work: 0, total_work: 1 },
    provider_snapshot: providerSnapshot,
    schema_version: 1,
    storyboard: null,
    task_id: taskId,
    template: null,
    template_category: null,
    title: null,
    visual_prompts: [],
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  })));
}

function buildOutput(contextValue: unknown): StandardOutputV1 {
  const parsed = standardContextSchema.safeParse(contextValue);
  if (!parsed.success) throw standardResultFailure;
  const context = parseStandardFinalizedContext(
    parsed.data,
    { taskId: parsed.data.task_id },
    standardResultFailure,
  );
  const storyboard = context.storyboard;
  const finalItem = context.inventory.at(-1)!;
  return standardOutputSchema.parse({
    duration_seconds: context.final_probe.format.duration,
    final_video: context.final_video,
    frame_count: storyboard.frames.length,
    inventory: context.inventory,
    media_summary: context.final_probe,
    pipeline: { id: "standard", version: "1.0.0" },
    schema_version: 1,
    size_bytes: finalItem.size_bytes,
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

function parseContext(value: unknown): StandardContextV1 {
  return standardContextSchema.parse(value);
}

function jsonContext(value: unknown): StandardJsonContext {
  const context = parseContext(value);
  return Object.assign(
    standardSafeJsonRecordSchema.parse(context),
    context,
  );
}

function jsonOutput(value: unknown): StandardJsonOutput {
  const output = standardOutputSchema.parse(value);
  return Object.assign(
    standardSafeJsonRecordSchema.parse(output),
    output,
  );
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) => {
    const parsed = parseContext(context);
    const setup = await setupEnvironment(
      parsed.input,
      services,
      signal,
      {
        clock: services.clock,
        taskId: runtime.taskId,
      },
    );
    return jsonContext({
      ...setup,
      provider_snapshot: parsed.provider_snapshot,
    });
  },
  id: "setup_environment",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateContentStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await generateContent(parseContext(context), services, signal)),
  id: "generate_content",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const determineTitleStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await determineTitle(parseContext(context), services, signal)),
  id: "determine_title",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const planVisualsStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await planVisuals(parseContext(context), services, signal)),
  id: "plan_visuals",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const initializeStoryboardStep = step({
  execute: async (context, services, _signal, runtime) =>
    jsonContext(await initializeStoryboard(parseContext(context), {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "initialize_storyboard",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const prepareProductionStep = step({
  id: "prepare_production", version: "1.0.0", retryPolicy: defaultRetryPolicy,
  execute: async (context, services, signal) => jsonContext({ ...context,
    production_preparation: await preparePipelineProduction("standard", context, services.productionPhase, signal),
  }),
});

const produceAssetsStep = step({
  execute: async (context, services, signal, runtime) => {
    const original=parseContext(context),effective=await resolvePipelineProduction("standard",original,services.productionPhase,signal);
    return jsonContext(await produceAssets(effective,productionSourceServices(services,original,effective.production_plan!),signal,runtime));
  },
  id: "produce_assets",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const postProductionStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(
      await postProduction(parseContext(context), services, signal, runtime),
    ),
  id: "post_production",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalize(parseContext(context), services, signal, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

async function buildStandardResult(
  context: StandardJsonContext,
): Promise<StandardJsonOutput>;
async function buildStandardResult(
  context: StandardContextV1,
): Promise<StandardOutputV1>;
async function buildStandardResult(
  context: StandardContextV1,
): Promise<StandardJsonOutput> {
  return jsonOutput(buildOutput(context));
}

const standardOutputJsonSchema = Object.freeze({
  parse: jsonOutput,
});

export type StandardDefinition = Omit<
  RunnerStandardDefinition,
  "buildResult" | "createContext"
> & {
  readonly buildResult: typeof buildStandardResult;
  readonly createContext: (
    input: StandardInput,
    runtime: PipelineRuntime,
  ) => Promise<StandardJsonContext>;
};

export interface StandardDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
  readonly recover_legacy_input?: ((
    value: unknown,
    context: unknown,
  ) => StandardInput) | undefined;
}

export function createStandardDefinition(
  options?: StandardDefinitionOptions,
): StandardDefinition {
  const providerSnapshot = options === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const recoverLegacyInput = options?.recover_legacy_input;
  if (recoverLegacyInput !== undefined && providerSnapshot === null) {
    throw new TypeError("Standard V1 recovery requires a retained Provider snapshot");
  }
  const contextSchema = Object.freeze({
    parse(value: unknown): StandardJsonContext {
      const context = jsonContext(recoverLegacyContext(value, recoverLegacyInput));
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 ===
            providerSnapshot.provider_snapshot_sha256;
      if (!matches) {
        throw new Error(
          "Standard checkpoint Provider snapshot does not match definition",
        );
      }
      return context;
    },
  });
  const createInitialContext = async (
    input: StandardInput,
    runtime: PipelineRuntime,
  ): Promise<StandardJsonContext> =>
    createStandardContext(
      standardInputSchema.parse(input),
      runtime.taskId,
      providerSnapshot,
    );
  const definition = {
    buildResult: buildStandardResult,
    afterCheckpoint: (checkpoint, services, signal) => reconcilePipelineProduction(checkpoint, services.productionPhase, signal),
    contextSchema,
    createContext: createInitialContext,
    id: "standard",
    inputSchema: standardInputSchema,
    outputSchema: standardOutputJsonSchema,
    projectCheckpointContext: projectStandardCheckpointContext,
    steps: Object.freeze([
      setupEnvironmentStep,
      generateContentStep,
      determineTitleStep,
      planVisualsStep,
      initializeStoryboardStep,
      prepareProductionStep,
      produceAssetsStep,
      postProductionStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  } satisfies RunnerStandardDefinition;
  return Object.freeze(definition);
}

function projectStandardCheckpointContext(
  context: JsonObject,
  sourceContext: JsonObject | undefined,
): JsonObject {
  const sourceInput = sourceContext?.input;
  if (
    sourceInput === null ||
    typeof sourceInput !== "object" ||
    Array.isArray(sourceInput) ||
    sourceInput.schema_version !== 1
  ) {
    return context;
  }
  return standardSafeJsonRecordSchema.parse({
    ...context,
    input: sourceInput,
  });
}

function recoverLegacyContext(
  value: unknown,
  recover: ((input: unknown, context: unknown) => StandardInput) | undefined,
): unknown {
  if (standardContextSchema.safeParse(value).success || recover === undefined) {
    return value;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("input" in value)
  ) {
    return value;
  }
  return {
    ...value,
    input: recover(value.input, value),
  };
}
