import {
  imageToVideoInputSchema,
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
  standardProviderSnapshotTraceSchema,
  type StandardProviderSnapshotTrace,
} from "../standard/contracts.js";
import {
  imageToVideoContextSchema,
  imageToVideoOutputSchema,
  type ImageToVideoContextV1,
  type ImageToVideoInput,
  type ImageToVideoOutputV1,
} from "./contracts.js";
import type { ImageToVideoServices } from "./services.js";
import {
  finalizeImageToVideo,
  generateImageToVideo,
  resolveImageToVideoCapability,
  setupImageToVideoEnvironment,
  verifyAndPublishImageToVideo,
} from "./steps/index.js";
import {
  deepFreezeImageToVideo,
  imageToVideoFinalizationFailure,
  parseImageToVideoFinalizedContext,
} from "./steps/state.js";

type ImageToVideoJsonContext = ImageToVideoContextV1 & JsonObject;
type ImageToVideoJsonOutput = ImageToVideoOutputV1 & JsonObject;
type RunnerImageToVideoDefinition = PipelineDefinition<
  ImageToVideoInput,
  ImageToVideoJsonContext,
  ImageToVideoJsonOutput,
  ImageToVideoServices
>;

function jsonContext(value: unknown): ImageToVideoJsonContext {
  return deepFreezeImageToVideo(
    imageToVideoContextSchema.parse(value),
  ) as ImageToVideoJsonContext;
}

function jsonOutput(value: unknown): ImageToVideoJsonOutput {
  return deepFreezeImageToVideo(
    imageToVideoOutputSchema.parse(value),
  ) as ImageToVideoJsonOutput;
}

function createInitialContext(
  inputValue: ImageToVideoInput,
  taskId: ImageToVideoContextV1["task_id"],
  providerSnapshot: StandardProviderSnapshotTrace | null,
): ImageToVideoJsonContext {
  const input = imageToVideoInputSchema.parse(inputValue);
  return jsonContext(deepFreezeImageToVideo({
    candidate: null,
    final_video: null,
    input,
    intended: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: providerSnapshot,
    resolved_capability: null,
    schema_version: 1,
    task_id: taskId,
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  }));
}

function buildOutput(contextValue: unknown): ImageToVideoOutputV1 {
  const parsed = imageToVideoContextSchema.safeParse(contextValue);
  if (!parsed.success) throw imageToVideoFinalizationFailure;
  const context = parseImageToVideoFinalizedContext(parsed.data, {
    taskId: parsed.data.task_id,
  });
  return imageToVideoOutputSchema.parse({
    final_video: context.final_video,
    first_image: context.input.images[0],
    ignored_image_count: context.input.images.length - 1,
    pipeline: { id: "image-to-video", version: "1.0.0" },
    prompt: context.input.prompt,
    schema_version: 1,
    selected_image_count: context.input.images.length,
    selection: context.input.selection,
    task_id: context.task_id,
    warnings: context.warnings,
  });
}

function step(
  value: PipelineStep<ImageToVideoJsonContext, ImageToVideoServices>,
): PipelineStep<ImageToVideoJsonContext, ImageToVideoServices> {
  return Object.freeze(value);
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await setupImageToVideoEnvironment(
      context,
      services,
      signal,
      runtime,
    )),
  id: "setup_environment",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const resolveCapabilityStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await resolveImageToVideoCapability(
      context,
      services,
      signal,
      runtime,
    )),
  id: "resolve_capability",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateVideoStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await generateImageToVideo(
      context,
      services,
      signal,
      runtime,
    )),
  id: "generate_video",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const verifyAndPublishStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await verifyAndPublishImageToVideo(
      context,
      services,
      signal,
      runtime,
    )),
  id: "verify_and_publish",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalizeImageToVideo(
      context,
      services,
      signal,
      runtime,
    )),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

async function buildImageToVideoResult(
  context: ImageToVideoJsonContext,
): Promise<ImageToVideoJsonOutput>;
async function buildImageToVideoResult(
  context: ImageToVideoContextV1,
): Promise<ImageToVideoOutputV1>;
async function buildImageToVideoResult(
  context: ImageToVideoContextV1,
): Promise<ImageToVideoJsonOutput> {
  return jsonOutput(buildOutput(context));
}

export interface ImageToVideoDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
  readonly recover_legacy_input?: LegacyInputRecovery<ImageToVideoInput> | undefined;
}

export type ImageToVideoDefinition = Omit<
  RunnerImageToVideoDefinition,
  "buildResult" | "createContext"
> & {
  readonly buildResult: typeof buildImageToVideoResult;
  readonly createContext: (
    input: ImageToVideoInput,
    runtime: PipelineRuntime,
  ) => Promise<ImageToVideoJsonContext>;
};

export function createImageToVideoDefinition(
  options?: ImageToVideoDefinitionOptions,
): ImageToVideoDefinition {
  const providerSnapshot = options === undefined
    || options.provider_snapshot === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const recoverLegacyInput = options?.recover_legacy_input;
  if (recoverLegacyInput !== undefined && providerSnapshot === null) {
    throw new TypeError(
      "Image-to-Video V1 recovery requires a retained Provider snapshot",
    );
  }
  const contextSchema = Object.freeze({
    parse(value: unknown): ImageToVideoJsonContext {
      const context = jsonContext(recoverLegacyCheckpointContext(
        value,
        imageToVideoContextSchema,
        recoverLegacyInput,
      ));
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 === providerSnapshot.provider_snapshot_sha256;
      if (!matches) {
        throw new Error("Image-to-Video checkpoint Provider snapshot does not match definition");
      }
      return context;
    },
  });
  return Object.freeze({
    buildResult: buildImageToVideoResult,
    contextSchema,
    createContext: async (input, runtime) =>
      createInitialContext(input, runtime.taskId, providerSnapshot),
    id: "image-to-video",
    inputSchema: imageToVideoInputSchema,
    outputSchema: Object.freeze({ parse: jsonOutput }),
    projectCheckpointContext: projectV1InputCheckpointContext,
    steps: Object.freeze([
      setupEnvironmentStep,
      resolveCapabilityStep,
      generateVideoStep,
      verifyAndPublishStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  } satisfies RunnerImageToVideoDefinition);
}
