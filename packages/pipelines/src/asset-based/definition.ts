import {resolvePipelineProduction,productionSourceServices} from "../production-plan.js";
import { preparePipelineProduction, reconcilePipelineProduction } from "../production-phase.js";
import {
  assetBasedInputSchema,
  standardSafeJsonRecordSchema,
  type JsonObject,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStep,
} from "@onepix/application";

import { defaultRetryPolicy } from "../retry.js";
import {
  projectV1InputCheckpointContext,
  recoverLegacyCheckpointContext,
  type LegacyInputRecovery,
} from "../checkpoint-compatibility.js";
import {
  assetBasedContextSchema,
  assetBasedOutputSchema,
  type AssetBasedContextV1,
  type AssetBasedInput,
  type AssetBasedOutputV1,
} from "./contracts.js";
import type { AssetBasedServices } from "./services.js";
import {
  determineAssetBasedTitle,
  finalizeAssetBased,
  generateAssetBasedContent,
  initializeAssetBasedStoryboard,
  planAssetBasedVisuals,
  postProduceAssetBased,
  produceAssetBasedAssets,
  setupAssetBasedEnvironment,
} from "./steps/index.js";
import {
  assetBasedFinalizationFailure,
  deepFreezeAssetBased,
  parseAssetBasedFinalizedContext,
} from "./steps/state.js";
import {
  standardProviderSnapshotTraceSchema,
  type StandardProviderSnapshotTrace,
} from "../standard/contracts.js";

type AssetBasedJsonContext = AssetBasedContextV1 & JsonObject;
type AssetBasedJsonOutput = AssetBasedOutputV1 & JsonObject;
type RunnerAssetBasedDefinition = PipelineDefinition<
  AssetBasedInput,
  AssetBasedJsonContext,
  AssetBasedJsonOutput,
  AssetBasedServices
>;

function jsonContext(value: unknown): AssetBasedJsonContext {
  return assetBasedContextSchema.parse(value);
}

function jsonOutput(value: unknown): AssetBasedJsonOutput {
  const output = assetBasedOutputSchema.parse(value);
  return Object.assign(standardSafeJsonRecordSchema.parse(output), output);
}

function createInitialContext(
  inputValue: AssetBasedInput,
  taskId: AssetBasedContextV1["task_id"],
  providerSnapshot: StandardProviderSnapshotTrace | null,
): AssetBasedJsonContext {
  const input = assetBasedInputSchema.parse(inputValue);
  return jsonContext(deepFreezeAssetBased(assetBasedContextSchema.parse({
    analyzed_assets: [],
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    progress: { completed_work: 0, total_work: input.assets.length + 7 },
    provider_snapshot: providerSnapshot,
    scenes: [],
    schema_version: 1,
    script: [],
    storyboard: null,
    tail_frame: null,
    task_id: taskId,
    template: null,
    title: null,
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  })));
}

function buildOutput(contextValue: unknown): AssetBasedOutputV1 {
  const parsed = assetBasedContextSchema.safeParse(contextValue);
  if (!parsed.success) throw assetBasedFinalizationFailure;
  const context = parseAssetBasedFinalizedContext(parsed.data, {
    taskId: parsed.data.task_id,
  });
  const finalItem = context.inventory.at(-1)!;
  return assetBasedOutputSchema.parse({
    duration_seconds: context.final_probe!.format.duration,
    final_video: context.final_video,
    frame_count: context.storyboard!.frames.length,
    inventory: context.inventory,
    media_summary: context.final_probe,
    pipeline: { id: "asset-based", version: "1.0.0" },
    schema_version: 1,
    size_bytes: finalItem.size_bytes,
    storyboard: context.storyboard,
    task_id: context.task_id,
    warnings: context.warnings,
  });
}

function step(
  value: PipelineStep<AssetBasedJsonContext, AssetBasedServices>,
): PipelineStep<AssetBasedJsonContext, AssetBasedServices> {
  return Object.freeze(value);
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) => {
    const parsed = assetBasedContextSchema.parse(context);
    const setup = await setupAssetBasedEnvironment(
      parsed.input,
      services,
      signal,
      { clock: services.clock, taskId: runtime.taskId },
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

const determineTitleStep = step({
  execute: async (context) => jsonContext(await determineAssetBasedTitle(context)),
  id: "determine_title",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateContentStep = step({
  execute: async (context, services, signal) =>
    jsonContext(await generateAssetBasedContent(context, services, signal)),
  id: "generate_content",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const planVisualsStep = step({
  execute: async (context) => jsonContext(await planAssetBasedVisuals(context)),
  id: "plan_visuals",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const initializeStoryboardStep = step({
  execute: async (context, services, _signal, runtime) =>
    jsonContext(await initializeAssetBasedStoryboard(context, {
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
    production_preparation: await preparePipelineProduction("asset-based", context, services.productionPhase, signal),
  }),
});

const produceAssetsStep = step({
  execute: async (context, services, signal, runtime) => {
    const effective=await resolvePipelineProduction("asset-based",context,services.productionPhase,signal);
    return jsonContext(await produceAssetBasedAssets(effective,productionSourceServices(services,context,effective.production_plan!),signal,runtime));
  },
  id: "produce_assets",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const postProductionStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await postProduceAssetBased(context, services, signal, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "post_production",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalizeAssetBased(context, services, signal, {
      clock: services.clock,
      taskId: runtime.taskId,
    })),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

async function buildAssetBasedResult(
  context: AssetBasedJsonContext,
): Promise<AssetBasedJsonOutput>;
async function buildAssetBasedResult(
  context: AssetBasedContextV1,
): Promise<AssetBasedOutputV1>;
async function buildAssetBasedResult(
  context: AssetBasedContextV1,
): Promise<AssetBasedJsonOutput> {
  return jsonOutput(buildOutput(context));
}

export interface AssetBasedDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
  readonly recover_legacy_input?: LegacyInputRecovery<AssetBasedInput> | undefined;
}

export type AssetBasedDefinition = Omit<
  RunnerAssetBasedDefinition,
  "buildResult" | "createContext"
> & {
  readonly buildResult: typeof buildAssetBasedResult;
  readonly createContext: (
    input: AssetBasedInput,
    runtime: PipelineRuntime,
  ) => Promise<AssetBasedJsonContext>;
};

export function createAssetBasedDefinition(
  options?: AssetBasedDefinitionOptions,
): AssetBasedDefinition {
  const providerSnapshot = options === undefined
    || options.provider_snapshot === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const recoverLegacyInput = options?.recover_legacy_input;
  if (recoverLegacyInput !== undefined && providerSnapshot === null) {
    throw new TypeError(
      "AssetBased V1 recovery requires a retained Provider snapshot",
    );
  }
  const contextSchema = Object.freeze({
    parse(value: unknown): AssetBasedJsonContext {
      const context = jsonContext(recoverLegacyCheckpointContext(
        value,
        assetBasedContextSchema,
        recoverLegacyInput,
      ));
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 === providerSnapshot.provider_snapshot_sha256;
      if (!matches) {
        throw new Error("AssetBased checkpoint Provider snapshot does not match definition");
      }
      return context;
    },
  });
  return Object.freeze({
    buildResult: buildAssetBasedResult,
    afterCheckpoint: (checkpoint, services, signal) => reconcilePipelineProduction(checkpoint, services.productionPhase, signal),
    contextSchema,
    createContext: async (input, runtime) =>
      createInitialContext(input, runtime.taskId, providerSnapshot),
    id: "asset-based",
    inputSchema: assetBasedInputSchema,
    outputSchema: Object.freeze({ parse: jsonOutput }),
    projectCheckpointContext: projectV1InputCheckpointContext,
    steps: Object.freeze([
      setupEnvironmentStep,
      determineTitleStep,
      generateContentStep,
      planVisualsStep,
      initializeStoryboardStep,
      prepareProductionStep,
      produceAssetsStep,
      postProductionStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  } satisfies RunnerAssetBasedDefinition);
}
